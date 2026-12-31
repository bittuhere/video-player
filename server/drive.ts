/**
 * Google Drive API v3 library enumeration.
 *
 * Two auth modes are supported:
 *  - API_GDRIVE (API key): works for publicly shared folders, no OAuth flow.
 *  - GDRIVE_ACCESS_TOKEN (OAuth2 bearer): works for private folders too.
 *    The token is supplied as a GitHub Actions secret / runtime env variable.
 */

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size: string | null;
  parents?: string[];
  shortcutDetails?: { targetId?: string };
}

export interface Episode {
  id: string;
  name: string;
  size: number;
  updatedTime?: string;
}

export interface Season {
  id: string;
  name: string;
  episodes: Episode[];
}

export interface Library {
  rootId: string;
  seasons: Season[];
  totalEpisodes: number;
  generatedAt: string;
}

const API_BASE = 'https://www.googleapis.com/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const VIDEO_EXT = /\.(mkv|mka|mp4|m4v|webm|avi|mov|ts)$/i;

export class DriveConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DriveConfigError';
  }
}

let cached: { library: Library; expires: number } | null = null;
let inFlight: Promise<Library> | null = null;

export function isConfigured(): boolean {
  return Boolean(process.env.API_GDRIVE || process.env.GDRIVE_ACCESS_TOKEN);
}

function authParams(): { url: URL; headers: Record<string, string> } {
  const token = process.env.GDRIVE_ACCESS_TOKEN;
  const key = process.env.API_GDRIVE;
  const url = new URL(`${API_BASE}/files`);
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  else if (key) url.searchParams.set('key', key);
  else throw new DriveConfigError('API_GDRIVE or GDRIVE_ACCESS_TOKEN is not configured on the server.');
  return { url, headers };
}

async function fetchJson<T>(url: URL, headers: Record<string, string>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (res.ok) return (await res.json()) as T;
    const body = await res.text();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      continue;
    }
    throw new Error(`Drive API ${res.status}: ${body.slice(0, 400)}`);
  }
  throw new Error('Drive API request failed after retries');
}

export async function listDirectChildren(folderId: string): Promise<DriveFile[]> {
  const out: DriveFile[] = [];
  let pageToken: string | undefined;
  do {
    const { url, headers } = authParams();
    url.searchParams.set('q', `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`);
    url.searchParams.set('fields', 'nextPageToken, files(id,name,mimeType,size,parents,shortcutDetails(targetId))');
    url.searchParams.set('pageSize', '1000');
    url.searchParams.set('supportsAllDrives', 'true');
    url.searchParams.set('includeItemsFromAllDrives', 'true');
    if (pageToken) url.searchParams.set('pageToken', pageToken);

    const data = await fetchJson<{ files?: DriveFile[]; nextPageToken?: string }>(url, headers);
    out.push(...(data.files ?? []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

export async function getFileMetadata(fileId: string): Promise<DriveFile> {
  const { url, headers } = authParams();
  url.pathname = `${API_BASE}/files/${encodeURIComponent(fileId)}`;
  url.searchParams.delete('q');
  url.searchParams.delete('pageSize');
  url.searchParams.set('fields', 'id,name,mimeType,size');
  url.searchParams.set('supportsAllDrives', 'true');
  return fetchJson<DriveFile>(url, headers);
}

function naturalCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

export async function getLibrary(rootId: string): Promise<Library> {
  if (cached && cached.expires > Date.now()) return cached.library;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const top = await listDirectChildren(rootId);
    const folders = top
      .filter((f) => f.mimeType === FOLDER_MIME)
      .sort((a, b) => naturalCompare(a.name, b.name));

    // The shared Drive layout is root -> Season N -> episode files.
    // If episodes are placed directly in root, treat root as one season.
    const seasons: Season[] = [];
    const directVideos = top.filter((f) => f.mimeType !== FOLDER_MIME && VIDEO_EXT.test(f.name));
    if (directVideos.length > 0) {
      seasons.push({
        id: rootId,
        name: 'Episodes',
        episodes: directVideos.map((f) => ({
          id: f.id,
          name: f.name,
          size: Number(f.size ?? 0),
        })).sort((a, b) => naturalCompare(a.name, b.name)),
      });
    }

    // Bounded concurrency to avoid Drive per-minute quota bursts.
    const queue = folders.map((f) => ({ id: f.id, name: f.name }));
    const results: Season[] = new Array(queue.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const idx = cursor++;
        const folder = queue[idx];
        const children = await listDirectChildren(folder.id);
        const episodes: Episode[] = [];
        for (const child of children) {
          const resolved = child.mimeType === SHORTCUT_MIME
            ? { ...child, id: child.shortcutDetails?.targetId ?? child.id }
            : child;
          if (resolved.mimeType === FOLDER_MIME || !VIDEO_EXT.test(resolved.name)) continue;
          episodes.push({
            id: resolved.id,
            name: resolved.name,
            size: Number(resolved.size ?? 0),
          });
        }
        episodes.sort((a, b) => naturalCompare(a.name, b.name));
        if (episodes.length > 0) results[idx] = { id: folder.id, name: folder.name, episodes };
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));

    for (const s of results) if (s) seasons.push(s);
    const library: Library = {
      rootId,
      seasons,
      totalEpisodes: seasons.reduce((n, s) => n + s.episodes.length, 0),
      generatedAt: new Date().toISOString(),
    };
    cached = { library, expires: Date.now() + 10 * 60_000 };
    return library;
  })().finally(() => {
    inFlight = null;
  });

  return inFlight;
}

/** Choose the best upstream URL for byte-range streaming. */
export function mediaUpstreamUrl(fileId: string): { url: string; headers: Record<string, string> } {
  // Node's fetch sends `User-Agent: node`, which Google's download front
  // end treats as a bot client and quota-pages sooner. A browser UA is
  // cheap insurance for the anonymous endpoint (ignored by the API one).
  const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
  const token = process.env.GDRIVE_ACCESS_TOKEN;
  if (token) {
    return {
      url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA },
    };
  }
  const key = process.env.API_GDRIVE;
  if (key) {
    // Drive API media endpoint with an API key: proper 206 Range support,
    // and none of the anonymous web-download endpoint's "quota exceeded"
    // interstitial pages under sustained streaming.
    return {
      url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&key=${encodeURIComponent(key)}&supportsAllDrives=true`,
      headers: { 'User-Agent': UA },
    };
  }
  // Public file web-download endpoint: supports HTTP 206 Range with CORS,
  // does not consume Drive API media quota and does not use a 100 MB web-viewer cap.
  // NOTE: under sustained use Google serves an HTML "quota exceeded" page
  // instead of media — fine for local dev, unreliable in production.
  return {
    url: `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`,
    headers: { 'User-Agent': UA },
  };
}
