export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** 3723 -> "1:02:03", 754 -> "12:34", NaN/negative -> "0:00" */
export function formatDuration(totalSec: number | undefined | null): string {
  if (totalSec === undefined || totalSec === null || !Number.isFinite(totalSec) || totalSec < 0) return '0:00';
  const s = Math.floor(totalSec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const ss = String(sec).padStart(2, '0');
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

export function formatBytes(bytes: number | undefined | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / Math.pow(1024, i);
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function formatBitrate(bps: number | undefined | null): string {
  if (!bps || !Number.isFinite(bps) || bps <= 0) return '—';
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(1)} Mbps`;
  return `${Math.round(bps / 1000)} kbps`;
}

export function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const w = Math.floor(d / 7);
  if (w < 5) return `${w}w ago`;
  return new Date(ts).toLocaleDateString();
}

export function formatDateShort(iso: string | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function extOf(name: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(name.trim());
  return m ? m[1].toLowerCase() : '';
}

export function stripExt(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, '');
}

/** "Movie.EN.srt" / "Movie [hi].vtt" / "Movie.hindi.ass" -> a friendly language label. */
export function guessSubtitleLang(name: string): string {
  const base = stripExt(name);
  const tokens = base.split(/[.\-_[\]() ]+/).filter(Boolean);
  const known: Record<string, string> = {
    en: 'English', eng: 'English', english: 'English',
    hi: 'Hindi', hin: 'Hindi', hindi: 'Hindi',
    es: 'Spanish', spa: 'Spanish', spanish: 'Spanish',
    fr: 'French', fra: 'French', french: 'French',
    de: 'German', deu: 'German', german: 'German',
    pt: 'Portuguese', por: 'Portuguese', portuguese: 'Portuguese',
    ja: 'Japanese', jpn: 'Japanese', jp: 'Japanese',
    ko: 'Korean', kor: 'Korean',
    zh: 'Chinese', chi: 'Chinese', zho: 'Chinese',
    it: 'Italian', ita: 'Italian',
    ru: 'Russian', rus: 'Russian',
    ar: 'Arabic', ara: 'Arabic',
    bn: 'Bengali', ben: 'Bengali',
    ta: 'Tamil', tam: 'Tamil',
    te: 'Telugu', tel: 'Telugu',
    mr: 'Marathi', mar: 'Marathi',
    ur: 'Urdu', urd: 'Urdu',
    tr: 'Turkish', tur: 'Turkish',
    nl: 'Dutch', nld: 'Dutch',
    pl: 'Polish', pol: 'Polish',
    id: 'Indonesian', ind: 'Indonesian',
    vi: 'Vietnamese', vie: 'Vietnamese',
    th: 'Thai', tha: 'Thai',
    forced: 'Forced', foreign: 'Foreign',
    sdH: 'SDH', sdh: 'SDH',
  };
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    const hit = known[t] ?? known[t.toLowerCase()];
    if (hit) return hit;
    if (/^[a-z]{2,3}$/i.test(t) && i === tokens.length - 1) {
      return t.toUpperCase();
    }
  }
  return 'Subtitle';
}

/** Extract readable label from a filename like "S01E01 - Episode.mkv" stays as-is. */
export function prettyTitle(name: string): string {
  return stripExt(name)
    .replace(/[._]+/g, ' ')
    .replace(/^(?:copy of\s+)+/i, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * True when the app is being run locally (localhost / 127.x / LAN IP / any
 * IP literal / any explicit port / file://). On public hosting (a domain
 * with no port) settings stay hidden because the API key is baked in at
 * build time / served by the proxy.
 */
export function isLocalHost(): boolean {
  try {
    const { hostname, port } = window.location;
    if (!hostname) return true;
    if (port) return true;
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1') return true;
    if (hostname.endsWith('.local')) return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
    return false;
  } catch {
    return true;
  }
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...args), waitMs);
  };
}
