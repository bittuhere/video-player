/** Convert common subtitle formats (SRT / ASS / SSA) to WebVTT text for <track>. */

function cleanText(raw: string): string {
  return raw
    .replace(/\{[^}]*\}/g, '') // ASS override tags
    .replace(/\\N/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/<[^>]+>/g, (m) => (/^<\/?(b|i|u|em|strong|s)>/i.test(m) ? m : ''))
    .trim();
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function srtTimeToVtt(t: string): string {
  // "00:01:23,456" -> "00:01:23.456"; also accepts "01:23,456"
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(t.trim());
  if (!m) return t.replace(',', '.');
  const h = Number(m[1] ?? 0);
  return `${pad2(h)}:${pad2(Number(m[2]))}:${pad2(Number(m[3]))}.${m[4].padEnd(3, '0')}`;
}

function assTimeToVtt(t: string): string {
  // "0:01:23.45" -> "00:01:23.450"
  const m = /^(\d+):(\d{1,2}):(\d{2})[.,](\d{1,2})$/.exec(t.trim());
  if (!m) return t.replace(',', '.');
  return `${pad2(Number(m[1]))}:${pad2(Number(m[2]))}:${pad2(Number(m[3]))}.${m[4].padEnd(3, '0')}`;
}

export function srtToVtt(input: string): string {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n\s*\n/).filter((b) => b.trim());
  const out: string[] = ['WEBVTT', ''];
  let idx = 0;
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '' || true);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx === -1) continue;
    const [start, end] = lines[timeIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const payload = lines.slice(timeIdx + 1).map(cleanText).filter(Boolean).join('\n');
    if (!payload) continue;
    idx += 1;
    out.push(String(idx), `${srtTimeToVtt(start)} --> ${srtTimeToVtt(end)}`, payload, '');
  }
  return out.join('\n');
}

export function assToVtt(input: string): string {
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let startIdx = 1;
  let endIdx = 2;
  let textIdx = 9;
  for (const line of lines) {
    if (line.startsWith('Format:')) {
      const cols = line.slice('Format:'.length).split(',').map((s) => s.trim().toLowerCase());
      const si = cols.indexOf('start');
      const ei = cols.indexOf('end');
      const ti = cols.indexOf('text');
      if (si >= 0) startIdx = si;
      if (ei >= 0) endIdx = ei;
      if (ti >= 0) textIdx = ti;
    }
  }
  const out: string[] = ['WEBVTT', ''];
  let idx = 0;
  for (const line of lines) {
    if (!line.startsWith('Dialogue:')) continue;
    const parts = line.slice('Dialogue:'.length).split(',');
    if (parts.length <= Math.max(startIdx, endIdx, textIdx)) continue;
    const start = parts[startIdx].trim();
    const end = parts[endIdx].trim();
    const payload = cleanText(parts.slice(textIdx).join(','));
    if (!payload) continue;
    idx += 1;
    out.push(String(idx), `${assTimeToVtt(start)} --> ${assTimeToVtt(end)}`, payload, '');
  }
  return out.join('\n');
}

export function toVtt(text: string, ext: 'srt' | 'vtt' | 'ass' | 'ssa'): string {
  const cleaned = text.replace(/^\uFEFF/, '');
  if (ext === 'srt') return srtToVtt(cleaned);
  if (ext === 'ass' || ext === 'ssa') return assToVtt(cleaned);
  return cleaned.trimStart().startsWith('WEBVTT') ? cleaned : `WEBVTT\n\n${cleaned}`;
}

/**
 * Try to match sidecar subtitles to a video by identical base name
 * (ignoring a trailing language tag like ".en" / ".hi" before the extension).
 */
export function baseNameKey(name: string): string {
  return name
    .replace(/\.[a-z0-9]+$/i, '')
    .replace(/^copy[._\- ]+of[._\- ]+/i, '')
    .replace(/[.\-_ ]+(en|hi|es|fr|de|pt|ja|ko|zh|it|ru|ar|bn|ta|te|mr|ur|tr|nl|pl|id|vi|th|forced|sdh)$/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
