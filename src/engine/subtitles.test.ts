import { describe, expect, it } from 'vitest';
import type { MkvTrack, SubtitleCue } from './mkv.js';
import {
  cuesToAss,
  cuesToAssFromSrt,
  formatAssTime,
  pickEnglishSubtitle,
  pickHindiAudioOrdinal,
} from './subtitles.js';

function track(partial: Partial<MkvTrack>): MkvTrack {
  return {
    number: 1,
    uid: 1,
    type: 2,
    kind: 'audio',
    codecId: 'A_OPUS',
    name: null,
    language: 'und',
    default: false,
    enabled: true,
    forced: false,
    ...partial,
  } as MkvTrack;
}

const cue = (partial: Partial<SubtitleCue>): SubtitleCue => ({
  start: 0,
  end: 0,
  text: '',
  duration: null,
  ...partial,
});

describe('formatAssTime', () => {
  it('formats h:mm:ss.cc and clamps negatives', () => {
    expect(formatAssTime(0)).toBe('0:00:00.00');
    expect(formatAssTime(24.71)).toBe('0:00:24.71');
    expect(formatAssTime(3661.5)).toBe('1:01:01.50');
    expect(formatAssTime(-3)).toBe('0:00:00.00');
  });
});

describe('cuesToAss', () => {
  const header = '[Script Info]\nTitle: Test\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname\nStyle: Default,Arial';
  const assTrack = track({
    kind: 'subtitle',
    type: 17,
    codecId: 'S_TEXT/ASS',
    language: 'eng',
    codecPrivate: new TextEncoder().encode(header),
  });

  it('rebuilds the script: header + Events + Dialogue, ReadOrder dropped', () => {
    const out = cuesToAss(
      [cue({ start: 24.71, end: 26.75, text: '7,0,Default,NTP,0000,0000,0000,,This is awful.' })],
      assTrack,
    );
    expect(out).toContain('Title: Test');
    expect(out).toContain('[Events]');
    expect(out).toContain('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
    expect(out).toContain(
      'Dialogue: 0,0:00:24.71,0:00:26.75,Default,NTP,0000,0000,0000,,This is awful.',
    );
  });

  it('fills a missing end from BlockDuration', () => {
    const out = cuesToAss(
      [cue({ start: 10, end: 10, duration: 2.5, text: '0,0,Default,,0,0,0,,Hi' })],
      assTrack,
    );
    expect(out).toContain('Dialogue: 0,0:00:10.00,0:00:12.50,Default,,0,0,0,,Hi');
  });

  it('skips malformed blocks without a ReadOrder field', () => {
    const out = cuesToAss([cue({ start: 1, end: 2, text: 'no commas here' })], assTrack);
    expect(out).not.toContain('Dialogue:');
  });

  it('falls back to a default header without CodecPrivate', () => {
    const out = cuesToAss([cue({ start: 1, end: 2, text: '0,0,Default,,0,0,0,,Hi' })], track({ codecId: 'S_TEXT/ASS' }));
    expect(out).toContain('[V4+ Styles]');
    expect(out).toContain('Dialogue:');
  });
});

describe('cuesToAssFromSrt', () => {
  const srtTrack = track({ kind: 'subtitle', type: 17, codecId: 'S_TEXT/UTF8', language: 'en' });

  it('converts tags and newlines to ASS overrides', () => {
    const out = cuesToAssFromSrt(
      [cue({ start: 43.06, end: 45.0, text: '<i>Hello</i>\n<font color="#fff">World</font>' })],
      srtTrack,
    );
    expect(out).toContain('[V4+ Styles]');
    expect(out).toContain('Dialogue: 0,0:00:43.06,0:00:45.00,Default,,0,0,0,,{\\i1}Hello{\\i0}\\NWorld');
  });

  it('skips cues that are empty after stripping tags', () => {
    const out = cuesToAssFromSrt([cue({ start: 1, end: 2, text: '<font></font>  ' })], srtTrack);
    expect(out).not.toContain('Dialogue:');
  });
});

describe('track selection', () => {
  it('prefers an ASS English subtitle over SRT', () => {
    const tracks = [
      track({ number: 3, kind: 'subtitle', type: 17, codecId: 'S_TEXT/ASS', language: 'en' }),
      track({ number: 4, kind: 'subtitle', type: 17, codecId: 'S_TEXT/UTF8', language: 'en' }),
    ];
    expect(pickEnglishSubtitle(tracks)?.number).toBe(3);
  });

  it('returns null when no English subtitle exists', () => {
    const tracks = [track({ number: 9, kind: 'subtitle', type: 17, codecId: 'S_TEXT/ASS', language: 'hin' })];
    expect(pickEnglishSubtitle(tracks)).toBeNull();
  });

  it('picks the Hindi audio ordinal (S3E02-like layout)', () => {
    const tracks = [
      track({ number: 2, kind: 'audio', language: 'hin', codecId: 'A_OPUS' }),
      track({ number: 3, kind: 'audio', language: 'tam', codecId: 'A_OPUS' }),
      track({ number: 4, kind: 'audio', language: 'tel', codecId: 'A_OPUS' }),
      track({ number: 5, kind: 'audio', language: 'eng', codecId: 'A_OPUS' }),
      track({ number: 6, kind: 'audio', language: 'jpn', codecId: 'A_OPUS' }),
    ];
    expect(pickHindiAudioOrdinal(tracks)).toBe(0);
  });
});
