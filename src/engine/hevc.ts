/**
 * HEVC helpers for the software-decode path:
 *  - parse the hvcC CodecPrivate (parameter sets + NAL length size),
 *  - convert length-prefixed access units to Annex B for @hevcjs/core,
 *  - convert decoded planes (8/10-bit Uint16) to packed I420 8-bit frames
 *    for the WebCodecs H.264 encoder (via Mediabunny VideoSampleSource).
 */
import type { HEVCFrame } from '@hevcjs/core';

export interface HvcCInfo {
  lengthSize: number;
  /** Annex B bytes for all parameter sets (VPS/SPS/PPS), ready to feed first. */
  annexBParameterSets: Uint8Array;
}

const ANNEXB = new Uint8Array([0, 0, 0, 1]);

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length + 4, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(ANNEXB, off);
    off += 4;
    out.set(p, off);
    off += p.length;
  }
  return out.subarray(0, off);
}

export function parseHvcC(codecPrivate: Uint8Array | undefined): HvcCInfo {
  if (!codecPrivate || codecPrivate.length < 23) {
    return { lengthSize: 4, annexBParameterSets: new Uint8Array(0) };
  }
  const lengthSize = (codecPrivate[21] & 0x03) + 1;
  const numArrays = codecPrivate[22];
  const paramSets: Uint8Array[] = [];
  let pos = 23;
  for (let i = 0; i < numArrays && pos + 3 <= codecPrivate.length; i++) {
    const numNalus = (codecPrivate[pos + 1] << 8) | codecPrivate[pos + 2];
    pos += 3;
    for (let n = 0; n < numNalus && pos + 2 <= codecPrivate.length; n++) {
      const len = (codecPrivate[pos] << 8) | codecPrivate[pos + 1];
      pos += 2;
      if (pos + len > codecPrivate.length) break;
      paramSets.push(codecPrivate.subarray(pos, pos + len));
      pos += len;
    }
  }
  return {
    lengthSize: Math.min(4, Math.max(1, lengthSize)),
    annexBParameterSets: paramSets.length ? concat(paramSets) : new Uint8Array(0),
  };
}

/** Convert a length-prefixed access unit to Annex B. */
export function lengthPrefixedToAnnexB(data: Uint8Array, lengthSize: number): Uint8Array {
  const nals: Uint8Array[] = [];
  let pos = 0;
  while (pos + lengthSize <= data.length) {
    let len = 0;
    for (let i = 0; i < lengthSize; i++) len = len * 256 + data[pos + i];
    pos += lengthSize;
    if (len === 0) continue;
    if (pos + len > data.length) {
      // Trailing garbage / corrupt tail: take what remains.
      nals.push(data.subarray(pos));
      break;
    }
    nals.push(data.subarray(pos, pos + len));
    pos += len;
  }
  if (nals.length === 0) return new Uint8Array(0);
  return concat(nals);
}

/**
 * Pack HEVCFrame planes (Uint16, values at native bit depth) into a packed
 * I420 buffer at 8 bits/pixel. Planes are stride-free ("packed") per the
 * @hevcjs/core frame contract.
 */
export function frameToI420(frame: HEVCFrame): Uint8Array {
  const w = frame.width;
  const h = frame.height;
  const cw = frame.chromaWidth;
  const ch = frame.chromaHeight;
  const out = new Uint8Array(w * h + cw * ch * 2);
  const shift = Math.max(0, frame.bitDepth - 8);
  const round = shift > 0 ? 1 << (shift - 1) : 0;
  const down = (v: number) => Math.min(255, (v + round) >> shift);
  let o = 0;
  const y = frame.y;
  const yCount = Math.min(y.length, w * h);
  for (let i = 0; i < yCount; i++) out[o++] = down(y[i]);
  const cbCount = Math.min(frame.cb.length, cw * ch);
  for (let i = 0; i < cbCount; i++) out[o++] = down(frame.cb[i]);
  const crCount = Math.min(frame.cr.length, cw * ch);
  for (let i = 0; i < crCount; i++) out[o++] = down(frame.cr[i]);
  return out;
}
