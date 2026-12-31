/**
 * Minimal, allocation-conscious EBML / Matroska element reader.
 * All positions are absolute byte offsets into the virtual (Range-backed) file.
 *
 * Element IDs verified against the Matroska specification (and Mediabunny's
 * EBMLId table). Note: FlagEnabled (0xB9) vs PixelWidth (0xB0) live in
 * different contexts; this flat table keeps them distinct.
 */

export const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Duration: 0x4489,
  MuxingApp: 0x4d80,
  WritingApp: 0x5741,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackUID: 0x73c5,
  TrackType: 0x83,
  FlagEnabled: 0xb9,
  FlagDefault: 0x88,
  FlagForced: 0x55aa,
  FlagLacing: 0x9c,
  Name: 0x536e,
  Language: 0x22b59c,
  LanguageIETF: 0x22b59d,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  DefaultDuration: 0x23e383,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  OutputSamplingFrequency: 0x78b5,
  Channels: 0x9f,
  BitDepth: 0x6264,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0,
  CueDuration: 0xb2,
  CueSize: 0x37b2,
  Attachments: 0x1941a469,
  AttachedFile: 0x61a7,
  FileName: 0x466e,
  FileDescription: 0x467e,
  FileMimeType: 0x4660,
  FileData: 0x465c,
  Tags: 0x1254c367,
  Cluster: 0x1f43b675,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  BlockDuration: 0x9b,
  Void: 0xec,
  CRC32: 0xbf,
} as const;

export interface Vint {
  value: number;
  length: number;
  unknown: boolean;
}

/**
 * Read an EBML VINT. `isId` keeps the marker bits (element IDs are full VINTs).
 * Unknown-size detection: for a data VINT of width n, every data bit is 1
 * (first byte's low (8-n) bits set, all following bytes 0xFF).
 */
export function readVint(buf: Uint8Array, pos: number, isId = false): Vint {
  if (pos >= buf.length) throw new RangeError(`VINT past end at ${pos}`);
  const first = buf[pos];
  if (first === 0) throw new Error(`Invalid VINT (zero width marker) at ${pos}`);
  let n = 1;
  let mask = 0x80;
  while ((first & mask) === 0) {
    n++;
    mask >>= 1;
    if (n > 8) throw new Error(`Invalid VINT width at ${pos}`);
  }
  if (pos + n > buf.length) throw new RangeError(`Truncated VINT at ${pos}`);
  if (isId) {
    let value = 0;
    for (let i = 0; i < n; i++) value = value * 256 + buf[pos + i];
    return { value, length: n, unknown: false };
  }
  let value = first & (mask - 1);
  for (let i = 1; i < n; i++) value = value * 256 + buf[pos + i];
  let unknown = true;
  if ((first & (mask - 1)) !== mask - 1) unknown = false;
  else {
    for (let i = 1; i < n; i++) {
      if (buf[pos + i] !== 0xff) {
        unknown = false;
        break;
      }
    }
  }
  return { value, length: n, unknown };
}

export function readUint(buf: Uint8Array, pos: number, length: number): number {
  let v = 0;
  for (let i = pos; i < pos + length; i++) v = v * 256 + buf[i];
  return v;
}

/** Signed big-endian integer of `length` bytes (1..8). */
export function readSignedInt(buf: Uint8Array, pos: number, length: number): number {
  let v = 0n;
  for (let i = pos; i < pos + length; i++) v = (v << 8n) | BigInt(buf[i]);
  const bits = BigInt(length * 8);
  const signBit = 1n << (bits - 1n);
  if (v & signBit) v -= 1n << bits;
  return Number(v);
}

export function readFloat(buf: Uint8Array, pos: number, length: number): number {
  if (length === 4) return new DataView(buf.buffer, buf.byteOffset + pos, 4).getFloat32(0, false);
  if (length === 8) return new DataView(buf.buffer, buf.byteOffset + pos, 8).getFloat64(0, false);
  return readUint(buf, pos, length);
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function readString(buf: Uint8Array, pos: number, length: number): string {
  let actualEnd = pos + length;
  while (actualEnd > pos && buf[actualEnd - 1] === 0) actualEnd--;
  return utf8Decoder.decode(buf.subarray(pos, actualEnd));
}

export interface EbmlElement {
  id: number;
  /** Absolute offset of the element ID byte. */
  start: number;
  /** Absolute offset of the first payload byte. */
  dataStart: number;
  /** Absolute offset of the first byte after the payload. */
  dataEnd: number;
  size: number;
  unknownSize: boolean;
}

/** Read the element header at buffer-local `pos`. `baseOffset` = absolute offset of buf[0]. */
export function readElement(
  buf: Uint8Array,
  pos: number,
  baseOffset = 0,
  limit = buf.length,
): EbmlElement | null {
  if (pos >= limit || pos >= buf.length) return null;
  if (buf[pos] === 0) return null;
  const id = readVint(buf, pos, true);
  const size = readVint(buf, pos + id.length, false);
  const dataStart = baseOffset + pos + id.length + size.length;
  // NOTE: dataEnd is the element's TRUE end — deliberately NOT clamped to
  // the buffer limit. Streaming readers parse headers from partial windows
  // where the element legitimately extends beyond the buffer; clamping
  // would silently truncate cluster walks (this was the root cause of
  // subtitle scans stopping mid-file). Callers parsing complete buffers
  // are unaffected: there the true end never exceeds the limit.
  const dataEnd = size.unknown ? baseOffset + limit : dataStart + size.value;
  return {
    id: id.value,
    start: baseOffset + pos,
    dataStart,
    dataEnd,
    size: size.value,
    unknownSize: size.unknown,
  };
}

/** Iterate complete elements in a buffer slice. Skips zero padding bytes. */
export function* iterateElements(
  buf: Uint8Array,
  start = 0,
  end = buf.length,
  baseOffset = 0,
): Generator<EbmlElement> {
  let pos = start;
  while (pos < end) {
    if (pos >= buf.length) break;
    if (buf[pos] === 0) {
      pos++;
      continue;
    }
    let el: EbmlElement;
    try {
      const parsed = readElement(buf, pos, baseOffset, end);
      if (!parsed) break;
      el = parsed;
    } catch {
      break;
    }
    // NOTE: elements extending beyond `end` are still yielded with their
    // true dataEnd (callers parsing complete payloads check bounds
    // themselves; container elements like Segment legitimately overrun
    // partial windows). Iteration stops after such an element because the
    // next position lands at/past the buffer end.
    yield el;
    if (el.unknownSize) break;
    const next = el.dataEnd - baseOffset;
    if (next <= pos) break;
    pos = next;
  }
}

/**
 * Parse a Block / SimpleBlock payload.
 * Header: track number (VINT, marker stripped), int16 timecode (ticks,
 * relative to cluster timestamp), flags byte. Then optional lacing header
 * and frame data.
 */
export interface ParsedBlock {
  trackNumber: number;
  timecode: number;
  flags: number;
  keyframe: boolean;
  /** Frame payloads with lacing already split. */
  frames: Uint8Array[];
}

export function parseBlock(payload: Uint8Array): ParsedBlock {
  const track = readVint(payload, 0, false);
  const pos = track.length;
  if (pos + 3 > payload.length) throw new Error('Block payload too short');
  const timecode = readSignedInt(payload, pos, 2);
  const flags = payload[pos + 2];
  const keyframe = (flags & 0x01) !== 0;
  const lacing = (flags >> 1) & 0x03;
  let dataPos = pos + 3;
  const body = payload.subarray(dataPos);

  if (lacing === 0) {
    return { trackNumber: track.value, timecode, flags, keyframe, frames: [body] };
  }

  const frameCount = body[0] + 1;
  dataPos += 1;
  const frames: Uint8Array[] = [];
  if (lacing === 1) {
    // Xiph lacing: sizes of frames 1..n-1 encoded as 255-terminated runs.
    let remaining = body.length - 1;
    const headerBytes = (() => {
      let p = dataPos;
      const sizes: number[] = [];
      for (let f = 0; f < frameCount - 1; f++) {
        let size = 0;
        while (p < payload.length && payload[p] === 0xff) {
          size += 255;
          p++;
        }
        if (p >= payload.length) throw new Error('Truncated Xiph lacing');
        size += payload[p++];
        sizes.push(size);
      }
      return { sizes, headerEnd: p };
    })();
    let offset = headerBytes.headerEnd;
    let usedNames = 0;
    void remaining;
    void usedNames;
    for (const size of headerBytes.sizes) {
      frames.push(payload.subarray(offset, offset + size));
      offset += size;
    }
    frames.push(payload.subarray(offset));
    return { trackNumber: track.value, timecode, flags, keyframe, frames };
  }
  if (lacing === 2) {
    // Fixed-size lacing: all frames equal size.
    const dataStart = dataPos;
    const total = payload.length - dataStart;
    const each = Math.floor(total / frameCount);
    for (let f = 0; f < frameCount; f++) {
      const s = dataStart + f * each;
      frames.push(payload.subarray(s, f === frameCount - 1 ? payload.length : s + each));
    }
    return { trackNumber: track.value, timecode, flags, keyframe, frames };
  }
  // EBML lacing: first size unsigned VINT, subsequent signed-VINT deltas.
  const first = readVint(payload, dataPos, false);
  dataPos += first.length;
  const sizes = [first.value];
  let prev = first.value;
  for (let f = 1; f < frameCount - 1; f++) {
    const delta = readVint(payload, dataPos, false);
    dataPos += delta.length;
    const bias = bytesToSignedBias(delta.length);
    prev = prev + (delta.value - bias);
    sizes.push(prev);
  }
  let offset = dataPos;
  for (const size of sizes) {
    frames.push(payload.subarray(offset, offset + size));
    offset += size;
  }
  frames.push(payload.subarray(offset));
  return { trackNumber: track.value, timecode, flags, keyframe, frames };
}

/** EBML signed VINT bias: values are stored unsigned with a bias of 2^(7n-1)-1. */
function bytesToSignedBias(nBytes: number): number {
  return Math.pow(2, 7 * nBytes - 1) - 1;
}
