import { describe, expect, it } from 'vitest';
import { ID, iterateElements, parseBlock, readElement, readVint } from './ebml.js';

const dec = new TextDecoder();
const bytes = (...xs: number[]) => Uint8Array.from(xs);

describe('readVint', () => {
  it('reads 1-byte values and detects unknown size', () => {
    expect(readVint(bytes(0x80), 0)).toEqual({ value: 0, length: 1, unknown: false });
    expect(readVint(bytes(0xfe), 0)).toEqual({ value: 126, length: 1, unknown: false });
    // All data bits set in a 1-byte size VINT means "unknown size".
    expect(readVint(bytes(0xff), 0)).toEqual({ value: 127, length: 1, unknown: true });
  });

  it('reads multi-byte values', () => {
    // 0x41 0x2c -> width 2, value 0x012c = 300
    expect(readVint(bytes(0x41, 0x2c), 0)).toEqual({ value: 300, length: 2, unknown: false });
    // 0x20 0x00 0x64 -> width 3, value 100
    expect(readVint(bytes(0x20, 0x00, 0x64), 0)).toEqual({ value: 100, length: 3, unknown: false });
  });

  it('keeps marker bits for element IDs', () => {
    const el = bytes(0x1f, 0x43, 0xb6, 0x75);
    expect(readVint(el, 0, true).value).toBe(ID.Cluster);
  });
});

describe('readElement', () => {
  it('reports the TRUE end even when it extends beyond the buffer', () => {
    // Cluster ID + size vint for 300, but only 6 bytes buffered.
    const buf = bytes(0x1f, 0x43, 0xb6, 0x75, 0x41, 0x2c);
    const el = readElement(buf, 0, 0, buf.length);
    expect(el?.id).toBe(ID.Cluster);
    expect(el?.size).toBe(300);
    expect(el?.dataStart).toBe(6);
    expect(el?.dataEnd).toBe(306); // not clamped to buf.length (6)
    expect(el?.unknownSize).toBe(false);
  });

  it('flags unknown-size elements', () => {
    const buf = bytes(0x1f, 0x43, 0xb6, 0x75, 0xff);
    const el = readElement(buf, 0, 0, buf.length);
    expect(el?.unknownSize).toBe(true);
  });

  it('iterateElements yields an overrunning element with its true end, then stops', () => {
    const buf = bytes(
      0xec, 0x83, 0xaa, 0xbb, 0xcc, // Void, size 3
      0x1f, 0x43, 0xb6, 0x75, 0x41, 0x2c, // Cluster claiming 300 bytes (overruns buffer)
    );
    const els = [...iterateElements(buf, 0, buf.length, 0)];
    expect(els.map((e) => e.id)).toEqual([ID.Void, ID.Cluster]);
    expect(els[1].dataEnd).toBe(5 + 6 + 300);
  });
});

describe('parseBlock', () => {
  it('parses an unlaced block', () => {
    const payload = Uint8Array.from([0x81, 0x00, 0x05, 0x00, ...new TextEncoder().encode('hi')]);
    const b = parseBlock(payload);
    expect(b.trackNumber).toBe(1);
    expect(b.timecode).toBe(5);
    expect(b.keyframe).toBe(false);
    expect(b.frames.map((f) => dec.decode(f))).toEqual(['hi']);
  });

  it('parses Xiph lacing with a negative timecode', () => {
    // track 2, timecode -3 (0xFFFD), flags lacing=01 -> 0x02, 2 frames,
    // xiph size 3, data "abc"+"de"
    const payload = Uint8Array.from([
      0x82, 0xff, 0xfd, 0x02, 0x01, 0x03, ...new TextEncoder().encode('abcde'),
    ]);
    const b = parseBlock(payload);
    expect(b.trackNumber).toBe(2);
    expect(b.timecode).toBe(-3);
    expect(b.frames.map((f) => dec.decode(f))).toEqual(['abc', 'de']);
  });

  it('parses EBML lacing', () => {
    // track 1, timecode 0, flags lacing=11 -> 0x06, 2 frames, first size vint 0x83 (=3)
    const payload = Uint8Array.from([
      0x81, 0x00, 0x00, 0x06, 0x01, 0x83, ...new TextEncoder().encode('abcdef'),
    ]);
    const b = parseBlock(payload);
    expect(b.frames.map((f) => dec.decode(f))).toEqual(['abc', 'def']);
  });
});
