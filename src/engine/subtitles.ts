/**
 * Subtitle track selection + Matroska cue -> ASS conversion for JASSUB.
 *
 * Matroska ASS blocks store: ReadOrder, Layer, Style, Name, MarginL,
 * MarginR, MarginV, Effect, Text — with start time in the block header and
 * duration in BlockDuration. The ASS script header (Script Info + styles)
 * lives in CodecPrivate. We rebuild a complete .ass document.
 * SRT (S_TEXT/UTF8) blocks store only cue text; we wrap them in a minimal
 * ASS script with a Default style.
 */
import type { MkvTrack, SubtitleCue } from './mkv.js';

export function isHindiAudio(track: MkvTrack): boolean {
  const lang = (track.language ?? '').toLowerCase();
  const name = (track.name ?? '').toLowerCase();
  return (
    lang === 'hin' ||
    lang === 'hi' ||
    lang.startsWith('hin-') ||
    lang.startsWith('hi-') ||
    name.includes('hindi') ||
    name.includes(' hin') ||
    name.trim() === 'hin'
  );
}

export function isEnglishSubtitle(track: MkvTrack): boolean {
  const lang = (track.language ?? '').toLowerCase();
  const name = (track.name ?? '').toLowerCase();
  return (
    lang === 'eng' ||
    lang === 'en' ||
    lang.startsWith('eng-') ||
    lang.startsWith('en-') ||
    name.includes('english') ||
    name.includes(' en-us') ||
    name.trim() === 'en' ||
    name.trim() === 'eng'
  );
}

/** 0-based index among audio tracks of the best Hindi track, or -1. */
export function pickHindiAudioOrdinal(tracks: MkvTrack[]): number {
  const audios = tracks.filter((t) => t.kind === 'audio');
  let best = -1;
  let bestScore = -1;
  audios.forEach((t, i) => {
    let score = 0;
    if (isHindiAudio(t)) score += 100;
    if (t.default) score += 10;
    if (t.enabled) score += 1;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/** Best English subtitle track (ASS preferred over SRT), or null. */
export function pickEnglishSubtitle(tracks: MkvTrack[]): MkvTrack | null {
  const subs = tracks.filter((t) => t.kind === 'subtitle');
  let best: MkvTrack | null = null;
  let bestScore = -Infinity;
  for (const t of subs) {
    if (!t.enabled) continue;
    let score = 0;
    if (isEnglishSubtitle(t)) score += 100;
    if (t.codecId === 'S_TEXT/ASS' || t.codecId === 'S_TEXT/SSA') score += 20;
    if (t.default) score += 5;
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  // Only auto-select when a genuinely English track exists.
  return best && isEnglishSubtitle(best) ? best : null;
}

export function formatAssTime(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const cs = Math.floor((clamped % 1) * 100);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h}:${pad(m)}:${pad(s)}.${pad(cs)}`;
}

const DEFAULT_ASS_HEADER = `[Script Info]
Title: Converted subtitles
ScriptType: v4.00+
WrapStyle: 2
PlayResX: 1280
PlayResY: 720
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,48,&H00FFFFFF,&H0000FFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,0,2,20,20,36,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

function ensureAssHeader(codecPrivate: Uint8Array | undefined, codecId: string): string {
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let header = codecPrivate ? decoder.decode(codecPrivate).replace(/\r\n/g, '\n') : '';
  header = header.replace(/\0+$/, '').trimEnd();
  const isSsa = codecId === 'S_TEXT/SSA';
  if (!header) {
    return isSsa ? DEFAULT_ASS_HEADER.replace('[V4+ Styles]', '[V4 Styles]').replace('ScriptType: v4.00+', 'ScriptType: v4.00') : DEFAULT_ASS_HEADER;
  }
  const hasEvents = /\[events\]/i.test(header);
  const formatLine = isSsa
    ? 'Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
    : 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';
  if (!hasEvents) {
    header += `\n\n[Events]\n${formatLine}\n`;
  } else if (!/^\s*format\s*:/im.test(header.slice(header.search(/\[events\]/i)))) {
    header += `\n${formatLine}\n`;
  }
  return header.endsWith('\n') ? header : `${header}\n`;
}

/** Fill missing cue ends from the next cue start (or a 4s default). */
function withEnds(cues: SubtitleCue[]): SubtitleCue[] {
  return cues.map((cue, i) => {
    if (cue.end > cue.start) return cue;
    const nextStart = cues[i + 1]?.start;
    const end = cue.duration && cue.duration > 0 ? cue.start + cue.duration : nextStart !== undefined ? Math.max(nextStart, cue.start + 0.8) : cue.start + 4;
    return { ...cue, end: Math.min(end, cue.start + 30) };
  });
}

/**
 * Convert extracted Matroska cues of an ASS/SSA track into a full .ass script.
 * ASS block: ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
 */
export function cuesToAss(cues: SubtitleCue[], track: MkvTrack): string {
  const header = ensureAssHeader(track.codecPrivate, track.codecId);
  const isSsa = track.codecId === 'S_TEXT/SSA';
  const lines: string[] = [header];
  for (const cue of withEnds(cues)) {
    const text = cue.text.replace(/\r\n/g, '\n').replace(/\n/g, '\\N');
    const firstComma = text.indexOf(',');
    if (firstComma < 0) continue; // malformed block without ReadOrder
    const rest = text.slice(firstComma + 1); // Layer,Style,Name,...
    const secondComma = rest.indexOf(',');
    if (secondComma < 0) continue;
    const layerField = rest.slice(0, secondComma);
    const afterLayer = rest.slice(secondComma + 1);
    const firstField = isSsa
      ? layerField.toLowerCase().startsWith('marked')
        ? layerField
        : `Marked=${layerField || '0'}`
      : layerField || '0';
    lines.push(
      `Dialogue: ${firstField},${formatAssTime(cue.start)},${formatAssTime(cue.end)},${afterLayer}`,
    );
  }
  return lines.join('\n');
}

/** Convert SRT cue text (possibly with HTML tags) into ASS-safe text. */
function srtTextToAss(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/<i>/gi, '{\\i1}')
    .replace(/<\/i>/gi, '{\\i0}')
    .replace(/<b>/gi, '{\\b1}')
    .replace(/<\/b>/gi, '{\\b0}')
    .replace(/<u>/gi, '{\\u1}')
    .replace(/<\/u>/gi, '{\\u0}')
    .replace(/<[^>]+>/g, '')
    .replace(/\n/g, '\\N');
}

export function cuesToAssFromSrt(cues: SubtitleCue[], track: MkvTrack): string {
  void track;
  const lines: string[] = [DEFAULT_ASS_HEADER];
  for (const cue of withEnds(cues)) {
    const text = srtTextToAss(cue.text);
    if (!text.trim()) continue;
    lines.push(
      `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${text}`,
    );
  }
  return lines.join('\n');
}

export function trackKindLabel(track: MkvTrack): string {
  const codec = track.codecId.replace('S_TEXT/', '').replace('V_MPEG4/ISO/', '').replace('A_', '');
  const parts = [codec];
  if (track.name) parts.push(track.name);
  else if (track.language && track.language !== 'und') parts.push(track.language);
  if (track.forced) parts.push('(forced)');
  return parts.join(' · ');
}
