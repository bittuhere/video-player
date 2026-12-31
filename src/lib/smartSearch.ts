/**
 * Minimal "smart" search for natural-language queries.
 *
 * Users type things like "Demon slayer episode 1" while files look like
 * "S2 E01 - 720p - Demon Slayer.mkv". This is a small scoring engine, not a
 * phrase-matching bot:
 *  - season/episode intent is parsed out of both the query and filenames
 *    (S02E01, 2x01, "Season 2 Episode 1", "E01", "EP1", …),
 *  - title tokens are matched fuzzily (exact / substring / edit-distance /
 *    subsequence similarity),
 *  - scores combine token coverage, phrase bonus and episode/season
 *    agreement, so the right episode wins even with typos and word-order
 *    differences.
 */

export interface EpisodeIntent {
  season?: number;
  episode?: number;
}

const COMPACT_SE = /\bs(\d{1,2})e(\d{1,3})\b/i;
const X_NOTATION = /\b(\d{1,2})x(\d{1,3})\b/i;
const SEASON_KW = /(?:season|s)\s*0*(\d{1,2})\b/i;
const EPISODE_KW = /(?:episode|ep)\s*0*(\d{1,3})\b/i;
const EPISODE_E = /(?:^|[\s\-_.(\[])e\s*0*(\d{1,3})(?=[\s\-_.)\]]|$)/i;

export function parseEpisodeIntent(text: string): EpisodeIntent {
  const t = text.toLowerCase();
  const compact = COMPACT_SE.exec(t) ?? X_NOTATION.exec(t);
  if (compact) return { season: Number(compact[1]), episode: Number(compact[2]) };
  const out: EpisodeIntent = {};
  const seasonFirst = /(?:season|s)\s*0*(\d{1,2})\b[^0-9]{0,12}?(?:episode|ep|e)\s*0*(\d{1,3})\b/.exec(t);
  if (seasonFirst) {
    out.season = Number(seasonFirst[1]);
    out.episode = Number(seasonFirst[2]);
    return out;
  }
  const ep = EPISODE_KW.exec(t) ?? EPISODE_E.exec(t);
  if (ep) out.episode = Number(ep[1]);
  const se = SEASON_KW.exec(t);
  if (se && out.season === undefined) out.season = Number(se[1]);
  return out;
}

const STOP_WORDS = new Set([
  'episode', 'ep', 'e', 'season', 's', 'the', 'a', 'an', 'and', 'of', 'in', 'on', 'to',
]);

/** Lowercase alphanumeric tokens, with "Copy of" prefixes removed. */
export function tokenize(text: string): string[] {
  return text
    .replace(/[._]+/g, ' ')
    .replace(/^(?:\s*copy of\s+)+/i, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function titleTokens(query: string, intent: EpisodeIntent): string[] {
  return tokenize(query).filter((tok) => {
    if (STOP_WORDS.has(tok)) return false;
    // Pure numbers already consumed as season/episode intent.
    if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      if (n === intent.episode || n === intent.season) return false;
    }
    return true;
  });
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[n];
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (const ch of haystack) {
    if (ch === needle[i]) i++;
    if (i >= needle.length) return true;
  }
  return needle.length === 0;
}

/** 0..1 similarity between two tokens (exact, substring, fuzzy, subsequence). */
export function tokenSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length >= 3 && long.includes(short)) return 0.85;
  const dist = levenshtein(a, b);
  const ratio = 1 - dist / Math.max(a.length, b.length);
  if (ratio >= 0.72) return ratio * 0.9;
  if (short.length >= 4 && isSubsequence(short, long)) return 0.55;
  return 0;
}

/** Score how well a filename answers a natural-language query (higher = better). */
export function scoreMatch(query: string, fileName: string): number {
  const qIntent = parseEpisodeIntent(query);
  const fIntent = parseEpisodeIntent(fileName);
  const qTokens = titleTokens(query, qIntent);
  const fTokens = tokenize(fileName);

  let score = 0;

  // Title-token coverage (fuzzy).
  if (qTokens.length > 0) {
    let total = 0;
    let exactCount = 0;
    for (const qt of qTokens) {
      let best = 0;
      for (const ft of fTokens) {
        const sim = tokenSimilarity(qt, ft);
        if (sim > best) best = sim;
        if (best === 1) break;
      }
      total += best;
      if (best === 1) exactCount++;
    }
    score += (total / qTokens.length) * 60;
    score += Math.min(12, exactCount * 3);
    const qPhrase = qTokens.join(' ');
    const fPhrase = fTokens.join(' ');
    if (qPhrase && fPhrase.includes(qPhrase)) score += 25;
    else if (exactCount === qTokens.length && qTokens.length > 1) score += 10;
  }

  // Episode agreement dominates when the user asked for a specific episode.
  if (qIntent.episode !== undefined) {
    if (fIntent.episode === qIntent.episode) score += 40;
    else if (fIntent.episode !== undefined) score -= 35;
    else score -= 5;
  }
  if (qIntent.season !== undefined) {
    if (fIntent.season === qIntent.season) score += 18;
    else if (fIntent.season !== undefined) score -= 18;
  }

  return score;
}

export interface Scored<T> {
  item: T;
  score: number;
}

/** Rank items by smart-search score (desc), A–Z name as tie-break. */
export function rankItems<T>(query: string, items: T[], getName: (item: T) => string, minScore = 6): Array<Scored<T>> {
  const qIntent = parseEpisodeIntent(query);
  return items
    .map((item) => ({ item, score: scoreMatch(query, getName(item)) }))
    .filter((x) => {
      if (x.score <= minScore) return false;
      // A specifically requested episode/season excludes files KNOWN to be a
      // different episode/season (numberless files stay in, ranked lower).
      const fIntent = parseEpisodeIntent(getName(x.item));
      if (qIntent.episode !== undefined && fIntent.episode !== undefined && fIntent.episode !== qIntent.episode) return false;
      if (qIntent.season !== undefined && fIntent.season !== undefined && fIntent.season !== qIntent.season) return false;
      return true;
    })
    .sort((a, b) => b.score - a.score || getName(a.item).localeCompare(getName(b.item)));
}
