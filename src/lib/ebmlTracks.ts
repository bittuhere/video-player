/**
 * Minimal Matroska/WebM track-list reader.
 *
 * Mediabunny's demuxers don't expose subtitle tracks for reading, so to at
 * least *list* embedded subtitle tracks (number / language / codec) we parse
 * the EBML header structure ourselves. This only fetches element headers and
 * the small Tracks payload via HTTP Range — typically a few KB total, never
 * the media data.
 */

export interface EbmlTrackMeta {
  /** Matroska TrackNumber (global within the file). */
  number: number;
  /** Matroska TrackType: 1=video, 2=audio, 17=subtitle. */
  type: number;
  codecId: string;
  language: string | null;
  name: string | null;
}

const ID_EBML = 0x1a45dfa3;
const ID_SEGMENT = 0x18538067;
const ID_TRACKS = 0x1654ae6b;
const ID_CLUSTER = 0x1f43b675;
const ID_TRACK_ENTRY = 0xae;
const ID_TRACK_NUMBER = 0xd7;
const ID_TRACK_TYPE = 0x83;
const ID_CODEC_ID = 0x86;
const ID_LANGUAGE = 0x22b59c;
const ID_NAME = 0x536e;

interface EbmlHeader {
  id: number;
  /** -1 = unknown size */
  size: number;
  headerLen: number;
}

function parseHeader(buf: Uint8Array, offset: number): EbmlHeader | null {
  if (offset + 2 > buf.length) return null;
  let leading = 0;
  let mask = 0x80;
  const first = buf[offset];
  while (leading < 8 && !(first & mask)) { leading++; mask >>= 1; }
  if (leading >= 8) return null;
  const idLen = leading + 1;
  if (idLen > 4 || offset + idLen + 1 > buf.length) return null;
  let id = 0;
  for (let i = 0; i < idLen; i++) id = id * 256 + buf[offset + i];

  const sizePos = offset + idLen;
  let sLead = 0;
  let sMask = 0x80;
  const sFirst = buf[sizePos];
  while (sLead < 8 && !(sFirst & sMask)) { sLead++; sMask >>= 1; }
  if (sLead >= 8) return null;
  const sizeLen = sLead + 1;
  if (sizePos + sizeLen > buf.length) return null;
  const valueMask = 0xff >> sizeLen;
  let size = sFirst & valueMask;
  let allOnes = size === valueMask;
  for (let i = 1; i < sizeLen; i++) {
    const byte = buf[sizePos + i];
    size = size * 256 + byte;
    allOnes = allOnes && byte === 0xff;
  }
  return { id, size: allOnes ? -1 : size, headerLen: idLen + sizeLen };
}

class RangeReader {
  private cache = new Map<string, Uint8Array>();
  private url: string;
  constructor(url: string) { this.url = url; }

  async read(start: number, end: number): Promise<Uint8Array> {
    const key = `${start}-${end}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const res = await fetch(this.url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (res.status !== 206 && res.status !== 200) throw new Error(`Range request failed (${res.status})`);
    const buf = new Uint8Array(await res.arrayBuffer());
    // A server that ignored Range returned the whole body — slice it.
    const data = res.status === 200 ? buf.slice(start, end) : buf;
    if (this.cache.size < 96) this.cache.set(key, data);
    return data;
  }

  async headerAt(offset: number): Promise<EbmlHeader | null> {
    const buf = await this.read(offset, offset + 24);
    return parseHeader(buf, 0);
  }
}

function parseUint(buf: Uint8Array): number {
  let v = 0;
  for (const b of buf) v = v * 256 + b;
  return v;
}

const utf8 = new TextDecoder('utf-8');

function parseTracks(buf: Uint8Array): EbmlTrackMeta[] {
  const tracks: EbmlTrackMeta[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const entryHeader = parseHeader(buf, pos);
    if (!entryHeader) break;
    const entryStart = pos + entryHeader.headerLen;
    const entryEnd = entryHeader.size >= 0 ? Math.min(buf.length, entryStart + entryHeader.size) : buf.length;
    if (entryHeader.id === ID_TRACK_ENTRY) {
      const meta: EbmlTrackMeta = { number: 0, type: 0, codecId: '', language: null, name: null };
      let p = entryStart;
      while (p < entryEnd) {
        const h = parseHeader(buf, p);
        if (!h) break;
        const dataStart = p + h.headerLen;
        const dataEnd = h.size >= 0 ? Math.min(entryEnd, dataStart + h.size) : entryEnd;
        const slice = buf.subarray(dataStart, dataEnd);
        switch (h.id) {
          case ID_TRACK_NUMBER: meta.number = parseUint(slice); break;
          case ID_TRACK_TYPE: meta.type = parseUint(slice); break;
          case ID_CODEC_ID: meta.codecId = utf8.decode(slice).trim(); break;
          case ID_LANGUAGE: meta.language = utf8.decode(slice).trim() || null; break;
          case ID_NAME: meta.name = utf8.decode(slice).trim() || null; break;
          default: break;
        }
        if (h.size < 0) break;
        p = dataStart + h.size;
      }
      if (meta.number > 0) tracks.push(meta);
    }
    if (entryHeader.size < 0) break;
    pos = entryStart + entryHeader.size;
  }
  return tracks;
}

/** List all Matroska tracks (especially subtitle tracks) using only Range header reads. */
export async function fetchEbmlTracks(url: string): Promise<EbmlTrackMeta[]> {
  const reader = new RangeReader(url);

  // Find the Segment element.
  let pos = 0;
  let segStart = -1;
  let segEnd = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 64; i++) {
    const h = await reader.headerAt(pos);
    if (!h) break;
    if (h.id === ID_SEGMENT) {
      segStart = pos + h.headerLen;
      segEnd = h.size >= 0 ? segStart + h.size : Number.POSITIVE_INFINITY;
      break;
    }
    if (h.id === ID_EBML && h.size < 0) break;
    if (h.size < 0) break;
    pos = pos + h.headerLen + h.size;
  }
  if (segStart < 0) return [];

  // Walk segment children until Tracks (normally before the first Cluster).
  pos = segStart;
  for (let i = 0; i < 512; i++) {
    if (pos >= segEnd) break;
    const h = await reader.headerAt(pos);
    if (!h) break;
    const dataStart = pos + h.headerLen;
    if (h.id === ID_TRACKS) {
      if (h.size < 0 || h.size > 4_000_000) return [];
      const buf = await reader.read(dataStart, dataStart + h.size);
      return parseTracks(buf);
    }
    if (h.id === ID_CLUSTER) break;
    if (h.size < 0) break;
    pos = dataStart + h.size;
  }
  return [];
}
