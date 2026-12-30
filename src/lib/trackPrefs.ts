/**
 * Language-aware track picking.
 *
 * Anime MKVs typically contain several audio tracks (Japanese original,
 * English dub, Hindi dub…) and several subtitle tracks. Mediabunny's
 * "primary" audio is language-blind (usually just the first track), so the
 * player applies explicit preferences: Hindi audio by default, English
 * subtitles when available.
 */

const LANG_ALIASES: Record<string, string> = {
  hi: 'hi', hin: 'hi', hindi: 'hi',
  en: 'en', eng: 'en', english: 'en',
  ja: 'ja', jp: 'ja', jpn: 'ja', japanese: 'ja',
  ta: 'ta', tam: 'ta', tamil: 'ta',
  te: 'te', tel: 'te', telugu: 'te',
  mr: 'mr', mar: 'mr', marathi: 'mr',
  bn: 'bn', ben: 'bn', bengali: 'bn',
  ur: 'ur', urd: 'ur', urdu: 'ur',
  es: 'es', spa: 'es', spanish: 'es',
  fr: 'fr', fra: 'fr', french: 'fr',
  de: 'de', deu: 'de', german: 'de',
  ko: 'ko', kor: 'ko', korean: 'ko',
  zh: 'zh', zho: 'zh', chi: 'zh', chinese: 'zh',
  it: 'it', ita: 'it', italian: 'it',
  ru: 'ru', rus: 'ru', russian: 'ru',
  ar: 'ar', ara: 'ar', arabic: 'ar',
  pt: 'pt', por: 'pt', portuguese: 'pt',
  tr: 'tr', tur: 'tr', turkish: 'tr',
  id: 'id', ind: 'id', indonesian: 'id',
  vi: 'vi', vie: 'vi', vietnamese: 'vi',
  th: 'th', tha: 'th', thai: 'th',
};

const LANG_WORDS: Record<string, string[]> = {
  hi: ['hindi', 'hin'],
  en: ['english', 'eng'],
  ja: ['japanese', 'jpn', 'jp'],
  ta: ['tamil', 'tam'],
  te: ['telugu', 'tel'],
  mr: ['marathi', 'mar'],
  bn: ['bengali', 'ben'],
  ur: ['urdu', 'urd'],
  es: ['spanish', 'spa'],
  fr: ['french', 'fra'],
  de: ['german', 'deu'],
  ko: ['korean', 'kor'],
  zh: ['chinese', 'zho', 'chi'],
  it: ['italian', 'ita'],
  ru: ['russian', 'rus'],
  ar: ['arabic', 'ara'],
  pt: ['portuguese', 'por'],
  tr: ['turkish', 'tur'],
  id: ['indonesian', 'ind'],
  vi: ['vietnamese', 'vie'],
  th: ['thai', 'tha'],
};

export function normalizeLang(raw: string | null | undefined): string {
  if (!raw) return '';
  const s = raw.trim().toLowerCase().split(/[-_]/)[0];
  return LANG_ALIASES[s] ?? s;
}

export interface LangTrack {
  language?: string | null;
  name?: string | null;
}

/** Does this track look like the preferred language (by code or by name)? */
export function trackMatchesLang(track: LangTrack, prefCode: string): boolean {
  const pref = normalizeLang(prefCode);
  if (!pref || pref === 'primary') return false;
  if (normalizeLang(track.language) === pref) return true;
  const haystack = `${track.name ?? ''} ${track.language ?? ''}`.toLowerCase();
  if (!haystack.trim()) return false;
  const words = LANG_WORDS[pref] ?? [pref];
  // Word-ish match so "Hindi" matches but "hi" doesn't hit inside other words.
  return words.some((w) => new RegExp(`(^|[^a-z])${w}([^a-z]|$)`).test(haystack));
}

/** First track matching the preferred language; undefined for 'primary'. */
export function pickPreferredAudio<T extends LangTrack>(audios: T[], prefCode: string): T | undefined {
  if (!prefCode || prefCode === 'primary') return undefined;
  return audios.find((t) => trackMatchesLang(t, prefCode));
}

export function pickPreferredSubtitle<T extends LangTrack>(subs: T[], prefCode: string): T | undefined {
  if (!prefCode || prefCode === 'off') return undefined;
  return subs.find((t) => trackMatchesLang(t, prefCode));
}

const COVER_ART_CODECS = new Set(['mjpeg', 'png', 'webp', 'gif', 'bmp', 'tiff', 'jpeg']);

export interface VideoTrackLike {
  number: number;
  codec?: string | null;
  name?: string | null;
  width?: number;
  height?: number;
  bitrate?: number | null;
}

export function isCoverArtVideo(track: VideoTrackLike): boolean {
  const codec = (track.codec ?? '').toLowerCase();
  if (COVER_ART_CODECS.has(codec)) return true;
  const name = (track.name ?? '').toLowerCase();
  return /cover|poster|thumbnail|artwork|attached/.test(name);
}

/**
 * The real video track: ignore cover-art (mjpeg) tracks that many anime
 * MKVs embed, then take the largest resolution (then highest bitrate).
 */
export function pickPrimaryVideo<T extends VideoTrackLike>(videos: T[]): T | undefined {
  const real = videos.filter((v) => !isCoverArtVideo(v));
  const pool = real.length > 0 ? real : videos;
  if (pool.length === 0) return undefined;
  return [...pool].sort((a, b) => {
    const areaA = (a.width ?? 0) * (a.height ?? 0);
    const areaB = (b.width ?? 0) * (b.height ?? 0);
    if (areaB !== areaA) return areaB - areaA;
    return (b.bitrate ?? 0) - (a.bitrate ?? 0);
  })[0];
}
