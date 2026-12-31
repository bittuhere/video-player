/**
 * Range-backed Matroska metadata reader + subtitle extraction.
 *
 * Playback (audio/video packets) is handled by Mediabunny, which already
 * implements a hardened EBML demuxer. This module covers what Mediabunny
 * does not expose: the full track list (including ASS/SRT subtitle tracks
 * and their CodecPrivate headers) and browser-side subtitle extraction by
 * sequentially streaming cluster windows — the file is never downloaded
 * whole or stored, only scanned once, and extraction is abortable.
 */
import {
  ID,
  iterateElements,
  parseBlock,
  readElement,
  readFloat,
  readSignedInt,
  readString,
  readUint,
  type EbmlElement,
} from './ebml.js';

export type TrackKind = 'video' | 'audio' | 'subtitle' | 'other';

export interface MkvTrack {
  /** Matroska TrackNumber (matches block headers). */
  number: number;
  uid: number;
  /** 1=video, 2=audio, 3=complex, 17=subtitle. */
  type: number;
  kind: TrackKind;
  codecId: string;
  name: string | null;
  language: string;
  default: boolean;
  enabled: boolean;
  forced: boolean;
  width?: number;
  height?: number;
  sampleRate?: number;
  channels?: number;
  defaultDurationNs?: number;
  /** Retained for subtitle (ASS header) and HEVC (hvcC) tracks only. */
  codecPrivate?: Uint8Array;
}

export interface MkvInfo {
  /** Nanoseconds per timestamp tick (usually 1_000_000). */
  timestampScale: number;
  durationSeconds: number | null;
  tracks: MkvTrack[];
  /** Absolute offset of Segment payload start (SeekHead positions are relative to this). */
  segmentDataStart: number;
  size: number;
}

export interface RangeFetcher {
  (start: number, endExclusive: number, signal?: AbortSignal): Promise<Uint8Array>;
}

/** Build a fetcher that issues HTTP Range requests against our stream proxy. */
export function makeRangeFetcher(url: string, knownSize?: number): RangeFetcher {
  return async (start, endExclusive, signal) => {
    const end = knownSize !== undefined ? Math.min(endExclusive, knownSize) : endExclusive;
    if (start >= end) return new Uint8Array(0);
    let lastErr: unknown;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        const res = await fetch(url, {
          headers: { Range: `bytes=${start}-${end - 1}` },
          signal,
          cache: 'no-store',
        });
        if (res.status === 206 || res.status === 200) {
          const buf = new Uint8Array(await res.arrayBuffer());
          if (res.status === 200 && buf.length > end - start) {
            return buf.subarray(start, end);
          }
          return buf;
        }
        if (res.status === 416) {
          if (knownSize !== undefined && start >= knownSize) return new Uint8Array(0);
          lastErr = new Error('Range request failed: HTTP 416');
          continue;
        }
        lastErr = new Error(`Range request failed: HTTP ${res.status}`);
        if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
      } catch (err) {
        lastErr = err;
        if (signal?.aborted) throw err;
      }
      await new Promise((r) => setTimeout(r, Math.min(300 * 2 ** attempt, 3000)));
    }
    throw lastErr instanceof Error ? lastErr : new Error('Range fetch failed');
  };
}

/** Determine total size via a 1-byte range request (Content-Range). */
export async function probeSize(url: string, signal?: AbortSignal): Promise<number> {
  const res = await fetch(url, { headers: { Range: 'bytes=0-0' }, signal, cache: 'no-store' });
  const cr = res.headers.get('content-range');
  // Drain a tiny body without keeping it.
  await res.body?.cancel().catch(() => undefined);
  if (cr) {
    const m = /\/(\d+)$/.exec(cr);
    if (m) return Number(m[1]);
  }
  const cl = res.headers.get('content-length');
  if (res.status === 200 && cl) return Number(cl);
  throw new Error('Server did not return a byte range. The stream proxy must support HTTP Range.');
}

function local(_buf: Uint8Array, el: EbmlElement, baseOffset: number): { start: number; end: number } {
  return { start: el.dataStart - baseOffset, end: el.dataEnd - baseOffset };
}

interface SeekEntry {
  id: number;
  position: number; // relative to segment data start
}

function parseSeekHead(buf: Uint8Array, el: EbmlElement, baseOffset: number): SeekEntry[] {
  const out: SeekEntry[] = [];
  const { start, end } = local(buf, el, baseOffset);
  for (const seek of iterateElements(buf, start, end, baseOffset)) {
    if (seek.id !== ID.Seek) continue;
    const s = local(buf, seek, baseOffset);
    let seekId: number | null = null;
    let pos = 0;
    for (const child of iterateElements(buf, s.start, s.end, baseOffset)) {
      const c = local(buf, child, baseOffset);
      if (child.id === ID.SeekID) {
        seekId = readUint(buf, c.start, c.end - c.start);
      } else if (child.id === ID.SeekPosition) {
        pos = readUint(buf, c.start, c.end - c.start);
      }
    }
    if (seekId !== null) out.push({ id: seekId, position: pos });
  }
  return out;
}

function parseInfo(buf: Uint8Array, el: EbmlElement, baseOffset: number): { scale: number; durationTicks: number | null } {
  let scale = 1_000_000;
  let durationTicks: number | null = null;
  const { start, end } = local(buf, el, baseOffset);
  for (const child of iterateElements(buf, start, end, baseOffset)) {
    const c = local(buf, child, baseOffset);
    if (child.id === ID.TimestampScale) scale = readUint(buf, c.start, c.end - c.start);
    else if (child.id === ID.Duration) {
      durationTicks = readFloat(buf, c.start, c.end - c.start);
    }
  }
  return { scale, durationTicks };
}

function parseTracks(buf: Uint8Array, el: EbmlElement, baseOffset: number): MkvTrack[] {
  const tracks: MkvTrack[] = [];
  const { start, end } = local(buf, el, baseOffset);
  for (const entry of iterateElements(buf, start, end, baseOffset)) {
    if (entry.id !== ID.TrackEntry) continue;
    const e = local(buf, entry, baseOffset);
    const track: MkvTrack = {
      number: 0,
      uid: 0,
      type: 0,
      kind: 'other',
      codecId: '',
      name: null,
      language: 'und',
      default: false,
      enabled: true,
      forced: false,
    };
    let width: number | undefined;
    let height: number | undefined;
    let sampleRate: number | undefined;
    let channels: number | undefined;
    for (const child of iterateElements(buf, e.start, e.end, baseOffset)) {
      const c = local(buf, child, baseOffset);
      const len = c.end - c.start;
      switch (child.id) {
        case ID.TrackNumber:
          track.number = readUint(buf, c.start, len);
          break;
        case ID.TrackUID:
          track.uid = readUint(buf, c.start, len);
          break;
        case ID.TrackType:
          track.type = readUint(buf, c.start, len);
          break;
        case ID.FlagEnabled:
          track.enabled = readUint(buf, c.start, len) !== 0;
          break;
        case ID.FlagDefault:
          track.default = readUint(buf, c.start, len) !== 0;
          break;
        case ID.FlagForced:
          track.forced = readUint(buf, c.start, len) !== 0;
          break;
        case ID.Name:
          track.name = readString(buf, c.start, len) || null;
          break;
        case ID.Language:
        case ID.LanguageIETF:
          track.language = readString(buf, c.start, len) || track.language;
          break;
        case ID.CodecID:
          track.codecId = readString(buf, c.start, len);
          break;
        case ID.CodecPrivate: {
          const prevType = track.type;
          const isSub = prevType === 17 || track.codecId.startsWith('S_TEXT');
          const isHevc = track.codecId.includes('HEVC');
          if (isSub || isHevc) track.codecPrivate = buf.slice(c.start, c.end);
          break;
        }
        case ID.DefaultDuration:
          track.defaultDurationNs = readUint(buf, c.start, len);
          break;
        case ID.Video:
          for (const v of iterateElements(buf, c.start, c.end, baseOffset)) {
            const vc = local(buf, v, baseOffset);
            if (v.id === ID.PixelWidth) width = readUint(buf, vc.start, vc.end - vc.start);
            else if (v.id === ID.PixelHeight) height = readUint(buf, vc.start, vc.end - vc.start);
          }
          break;
        case ID.Audio:
          for (const a of iterateElements(buf, c.start, c.end, baseOffset)) {
            const ac = local(buf, a, baseOffset);
            if (a.id === ID.SamplingFrequency || a.id === ID.OutputSamplingFrequency) {
              sampleRate = readFloat(buf, ac.start, ac.end - ac.start);
            } else if (a.id === ID.Channels) {
              channels = readUint(buf, ac.start, ac.end - ac.start);
            }
          }
          break;
        default:
          break;
      }
    }
    track.kind = track.type === 1 ? 'video' : track.type === 2 ? 'audio' : track.type === 17 ? 'subtitle' : track.codecId.startsWith('S_') ? 'subtitle' : 'other';
    if (width !== undefined) track.width = width;
    if (height !== undefined) track.height = height;
    if (sampleRate !== undefined) track.sampleRate = sampleRate;
    if (channels !== undefined) track.channels = channels;
    tracks.push(track);
  }
  return tracks;
}

/** Read an element header at an absolute position using small range reads. */
async function readHeaderAt(
  fetchRange: RangeFetcher,
  pos: number,
  size: number,
  signal?: AbortSignal,
): Promise<{ el: EbmlElement | null; raw: Uint8Array }> {
  const raw = await fetchRange(pos, Math.min(pos + 24, size), signal);
  if (raw.length === 0) return { el: null, raw };
  try {
    const el = readElement(raw, 0, pos, raw.length);
    return { el, raw };
  } catch {
    return { el: null, raw };
  }
}

/**
 * Probe an MKV file: EBML header, Segment start, SeekHead → Info + Tracks.
 * Only the first window plus the (small) metadata elements are fetched.
 */
export async function probeMkv(
  url: string,
  size: number,
  signal?: AbortSignal,
): Promise<MkvInfo> {
  const fetchRange = makeRangeFetcher(url, size);
  const headLen = Math.min(size, 256 * 1024);
  const head = await fetchRange(0, headLen, signal);

  // Walk top-level elements in the head window.
  let segmentDataStart: number | null = null;
  let seekHeadEl: EbmlElement | null = null;
  let inlineInfo: EbmlElement | null = null;
  let inlineTracks: EbmlElement | null = null;

  const topLevel = [...iterateElements(head, 0, head.length, 0)];
  for (const el of topLevel) {
    if (el.id === ID.Segment) {
      segmentDataStart = el.dataStart;
      const sLocal = el.dataStart;
      const sEnd = el.unknownSize ? head.length : Math.min(el.dataEnd, head.length);
      for (const child of iterateElements(head, sLocal, sEnd, 0)) {
        if (child.id === ID.SeekHead && !seekHeadEl) seekHeadEl = child;
        else if (child.id === ID.Info && !inlineInfo && !child.unknownSize && child.dataEnd <= head.length) inlineInfo = child;
        else if (child.id === ID.Tracks && !inlineTracks && !child.unknownSize && child.dataEnd <= head.length) inlineTracks = child;
        // Stop once the first Cluster begins; metadata precedes media data.
        if (child.id === ID.Cluster) break;
      }
      break;
    }
  }
  if (segmentDataStart === null) {
    throw new Error('Not a Matroska file: Segment element not found.');
  }

  let info: { scale: number; durationTicks: number | null } | null = inlineInfo
    ? parseInfo(head, inlineInfo, 0)
    : null;
  let tracks: MkvTrack[] | null = inlineTracks ? parseTracks(head, inlineTracks, 0) : null;

  const needsSeek = !info || !tracks;
  if (needsSeek && seekHeadEl) {
    const entries = parseSeekHead(head, seekHeadEl, 0);
    for (const entry of entries) {
      const absPos = segmentDataStart + entry.position;
      if (absPos >= size || absPos < 0) continue;
      if (entry.id === ID.Info && !info) {
        const { el, raw } = await readHeaderAt(fetchRange, absPos, size, signal);
        if (el && !el.unknownSize) {
          void raw;
          const payload = await fetchRange(el.dataStart, Math.min(el.dataEnd, size), signal);
          info = parseInfoAt(payload);
        }
      } else if (entry.id === ID.Tracks && !tracks) {
        const { el } = await readHeaderAt(fetchRange, absPos, size, signal);
        if (el && !el.unknownSize) {
          const payload = await fetchRange(el.dataStart, Math.min(el.dataEnd, size), signal);
          tracks = parseTracksAt(payload);
        }
      }
      if (info && tracks) break;
    }
  }

  // Fallback: sequential scan of the head window segment children with
  // header-hopping reads (handles files without a usable SeekHead).
  if (!tracks || !info) {
    let pos = segmentDataStart;
    let guard = 0;
    while (pos < size && guard++ < 64) {
      const { el } = await readHeaderAt(fetchRange, pos, size, signal);
      if (!el) break;
      if (el.id === ID.Cluster) break;
      if (el.unknownSize) break;
      if (el.id === ID.Info && !info) {
        const payload = await fetchRange(el.dataStart, Math.min(el.dataEnd, size), signal);
        info = parseInfoAt(payload);
      } else if (el.id === ID.Tracks && !tracks) {
        const payload = await fetchRange(el.dataStart, Math.min(el.dataEnd, size), signal);
        tracks = parseTracksAt(payload);
      }
      if (info && tracks) break;
      pos = el.dataEnd;
    }
  }

  if (!tracks) throw new Error('Matroska Tracks element could not be read.');
  const scale = info?.scale ?? 1_000_000;
  return {
    timestampScale: scale,
    durationSeconds: info?.durationTicks != null ? (info.durationTicks * scale) / 1e9 : null,
    tracks,
    segmentDataStart,
    size,
  };
}

/** Parse an Info payload buffer (dataStart=0). */
function parseInfoAt(payload: Uint8Array): { scale: number; durationTicks: number | null } {
  const fake: EbmlElement = { id: ID.Info, start: 0, dataStart: 0, dataEnd: payload.length, size: payload.length, unknownSize: false };
  return parseInfo(payload, fake, 0);
}

function parseTracksAt(payload: Uint8Array): MkvTrack[] {
  const fake: EbmlElement = { id: ID.Tracks, start: 0, dataStart: 0, dataEnd: payload.length, size: payload.length, unknownSize: false };
  return parseTracks(payload, fake, 0);
}

// ---------------------------------------------------------------------------
// Subtitle extraction: sequential windowed scan of clusters.
// ---------------------------------------------------------------------------

export interface SubtitleCue {
  start: number; // seconds
  end: number; // seconds
  text: string; // raw Matroska ASS block text or SRT text
  /** BlockDuration if present, else estimated by caller. */
  duration: number | null;
}

class WindowedReader {
  private buf = new Uint8Array(0);
  private base: number;
  private fetchPos: number;
  constructor(
    private fetchRange: RangeFetcher,
    private size: number,
    start: number,
    private signal?: AbortSignal,
    private windowSize = 16 * 1024 * 1024,
  ) {
    this.base = start;
    this.fetchPos = start;
  }

  private async fillUntil(endExclusive: number): Promise<boolean> {
    while (this.base + this.buf.length < endExclusive && this.fetchPos < this.size) {
      const chunkEnd = Math.min(this.fetchPos + this.windowSize, this.size);
      let chunk = await this.fetchRange(this.fetchPos, chunkEnd, this.signal);
      // A successful-but-empty read mid-file is transient upstream noise;
      // retry the same window a few times before giving up.
      for (let retry = 0; chunk.length === 0 && retry < 5 && this.fetchPos < this.size; retry++) {
        await new Promise((r) => setTimeout(r, 300 * (retry + 1)));
        chunk = await this.fetchRange(this.fetchPos, chunkEnd, this.signal);
      }
      if (chunk.length === 0) break;
      const merged = new Uint8Array(this.buf.length + chunk.length);
      merged.set(this.buf, 0);
      merged.set(chunk, this.buf.length);
      this.buf = merged;
      this.fetchPos += chunk.length;
      // A short chunk (server sent less than requested) is not fatal: the
      // loop continues and fetches the remainder from the new fetchPos.
      // Only a zero-length read (after retries) or EOF ends the fill.
    }
    return this.base + this.buf.length >= endExclusive;
  }

  /** Ensure [pos, pos+len) is buffered; drops data before pos to bound memory. */
  async ensure(pos: number, len: number): Promise<boolean> {
    if (pos < this.base) return false; // already passed
    // Fill FIRST, then drop consumed bytes. Dropping first breaks the
    // invariant fetchPos === base + buf.length whenever pos lies beyond
    // the buffered window (e.g. after header-hopping over a large skipped
    // element); the next fetch would append bytes starting at fetchPos
    // into a buffer claiming to start at pos, desyncing every later read.
    await this.fillUntil(pos + len);
    const localPos = pos - this.base;
    if (localPos > this.buf.length) {
      // Beyond everything fetched (only possible in a short EOF tail):
      // align the base and report failure honestly.
      this.buf = new Uint8Array(0);
      this.base = pos;
      return false;
    }
    if (localPos > 0) {
      this.buf = this.buf.subarray(localPos);
      this.base = pos;
    }
    return this.buf.length >= len || this.base + this.buf.length >= this.size;
  }

  /** Absolute offset of the first buffered byte. */
  get currentBase(): number {
    return this.base;
  }

  async headerAt(pos: number): Promise<EbmlElement | null> {
    // Skip zero padding bytes (legal in EBML containers) between elements.
    for (let i = 0; i < 4096; i++) {
      if (pos < this.base) return null; // already passed this position
      if (!(await this.ensure(pos, 24))) {
        if (!(await this.ensure(pos, 4))) return null;
        if (this.buf.length === 0) return null;
      }
      if (this.buf.length === 0) return null;
      if (this.buf[0] !== 0) break;
      this.buf = this.buf.subarray(1);
      this.base++;
      pos = this.base;
      if (i === 4095) return null;
    }
    try {
      return readElement(this.buf, 0, pos, this.buf.length);
    } catch {
      return null;
    }
  }

  /** Copy out [pos, pos+len). */
  async slice(pos: number, len: number): Promise<Uint8Array> {
    const ok = await this.ensure(pos, len);
    const localPos = pos - this.base;
    const end = ok ? localPos + len : this.buf.length;
    return this.buf.slice(localPos, Math.max(localPos, end));
  }
}

export interface ExtractionProgress {
  bytesScanned: number;
  total: number;
  cuesFound: number;
}

/**
 * Extract all cues of one subtitle track by streaming the file sequentially.
 * Downloads are in fixed windows and never retained. Abortable via signal.
 */
export async function extractSubtitleTrack(
  url: string,
  info: MkvInfo,
  trackNumber: number,
  opts: {
    signal?: AbortSignal;
    onProgress?: (p: ExtractionProgress) => void;
  } = {},
): Promise<SubtitleCue[]> {
  const fetchRange = makeRangeFetcher(url, info.size);
  const reader = new WindowedReader(fetchRange, info.size, info.segmentDataStart, opts.signal);
  const scaleToSec = info.timestampScale / 1e9;
  const cues: SubtitleCue[] = [];

  let pos = info.segmentDataStart;
  let guard = 0;
  const maxElements = 2_000_000;
  while (pos < info.size && guard++ < maxElements) {
    if (opts.signal?.aborted) throw new DOMException('Extraction aborted', 'AbortError');
    const el = await reader.headerAt(pos);
    if (!el) {
      const nb = reader.currentBase;
      if (nb > pos) {
        pos = nb;
        continue;
      }
      break;
    }
    const elEnd = el.unknownSize ? info.size : el.dataEnd;

    if (el.id === ID.Cluster) {
      let clusterTime = 0;
      let cpos = el.dataStart;
      let cguard = 0;
      const clusterEnd = elEnd;
      while (cpos < clusterEnd && cguard++ < 100_000) {
        if (opts.signal?.aborted) throw new DOMException('Extraction aborted', 'AbortError');
        const child = await reader.headerAt(cpos);
        if (!child) {
          const nb = reader.currentBase;
          if (nb > cpos && nb < clusterEnd) {
            cpos = nb;
            continue;
          }
          break;
        }
        const childEnd = child.unknownSize ? clusterEnd : child.dataEnd;
        if (child.id === ID.Timestamp) {
          const raw = await reader.slice(child.dataStart, Math.min(child.size, 8));
          clusterTime = readUint(raw, 0, raw.length);
        } else if (child.id === ID.SimpleBlock) {
          const payload = await reader.slice(child.dataStart, Math.min(child.size, 4 * 1024 * 1024));
          handleBlock(payload, clusterTime, scaleToSec, trackNumber, cues, null);
        } else if (child.id === ID.BlockGroup) {
          let blockPayload: Uint8Array | null = null;
          let blockDuration: number | null = null;
          let bpos = child.dataStart;
          let bguard = 0;
          while (bpos < childEnd && bguard++ < 64) {
            const sub = await reader.headerAt(bpos);
            if (!sub) {
              const nb = reader.currentBase;
              if (nb > bpos && nb < childEnd) {
                bpos = nb;
                continue;
              }
              break;
            }
            const subEnd = sub.unknownSize ? childEnd : sub.dataEnd;
            if (sub.id === ID.Block) {
              blockPayload = await reader.slice(sub.dataStart, Math.min(sub.size, 4 * 1024 * 1024));
            } else if (sub.id === ID.BlockDuration) {
              const raw = await reader.slice(sub.dataStart, Math.min(sub.size, 8));
              blockDuration = readUint(raw, 0, raw.length) * scaleToSec;
            }
            if (sub.unknownSize) break;
            bpos = subEnd;
          }
          if (blockPayload) handleBlock(blockPayload, clusterTime, scaleToSec, trackNumber, cues, blockDuration);
        }
        if (child.unknownSize) break;
        cpos = childEnd;
      }
      opts.onProgress?.({ bytesScanned: Math.min(elEnd, info.size), total: info.size, cuesFound: cues.length });
    }
    if (el.unknownSize) {
      // Unknown-size top-level element (e.g. a live Segment fragment):
      // descend into it. Clusters with unknown size were walked to EOF
      // above, so stop there instead of looping.
      if (el.id === ID.Cluster) {
        pos = elEnd;
        break;
      }
      pos = el.dataStart;
      continue;
    }
    pos = elEnd;
  }
  // Never silently return a partial scan — truncated subtitles are worse
  // than an error the user can retry. A tiny unreadable tail (trailing
  // padding shorter than one element header) is tolerated.
  if (info.size - pos > 4096) {
    throw new Error(
      `Subtitle scan stopped early at ${Math.round((pos / info.size) * 100)}% of the file — the stream was interrupted.`,
    );
  }
  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return cues;
}

function handleBlock(
  payload: Uint8Array,
  clusterTime: number,
  scaleToSec: number,
  trackNumber: number,
  cues: SubtitleCue[],
  blockDurationSec: number | null,
): void {
  if (payload.length < 4) return;
  let parsed: ReturnType<typeof parseBlock>;
  try {
    parsed = parseBlock(payload);
  } catch {
    return;
  }
  if (parsed.trackNumber !== trackNumber) return;
  const start = (clusterTime + parsed.timecode) * scaleToSec;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (const frame of parsed.frames) {
    const text = decoder.decode(frame).replace(/\0+$/, '').trim();
    if (!text) continue;
    cues.push({ start, end: start + (blockDurationSec ?? 0), text, duration: blockDurationSec });
  }
}

export { readSignedInt };
