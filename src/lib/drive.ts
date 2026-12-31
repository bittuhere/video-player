import type { PlayableFile, SidecarSubtitle } from './types';
import { extOf, guessSubtitleLang } from './utils';

/**
 * The default folder shipped with the app — the folder from the project
 * brief. Override it in Settings, or with the VITE_DRIVE_FOLDER_ID env var
 * (GitHub secret DRIVE_FOLDER_ID).
 */
export const DEFAULT_FOLDER_ID: string =
  import.meta.env.VITE_DRIVE_FOLDER_ID?.trim() || '1ALdY2PZu_nIcSGpm0MJGlzClI5VE2dCw';

/** API key baked in at build time (GitHub secret API_GDRIVE). Empty if not set. */
export const ENV_API_KEY: string = import.meta.env.VITE_DRIVE_API_KEY?.trim() || '';

/**
 * Optional reverse-proxy base (e.g. a Cloudflare Worker that holds the API
 * key server-side — see cloudflare-worker/). When set, all Drive API calls
 * go to `${proxyBase}/drive/v3/...` and no key is sent from the browser.
 */
let proxyBase = '';
export function configureDriveProxy(url: string | undefined | null): void {
  proxyBase = (url ?? '').trim().replace(/\/+$/, '');
}
function apiBase(): string {
  return proxyBase ? `${proxyBase}/drive/v3` : 'https://www.googleapis.com/drive/v3';
}

export class DriveError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = 'DriveError';
  }
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  createdTime?: string;
  thumbnailLink?: string;
  webViewLink?: string;
  description?: string;
  parents?: string[];
  videoMediaMetadata?: { width?: number; height?: number; durationMillis?: string };
  capabilities?: { canDownload?: boolean };
  shortcutDetails?: { targetId: string; targetMimeType: string };
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const VIDEO_EXTS = new Set(['mkv', 'mp4', 'm4v', 'webm', 'mov', 'avi', 'ts', 'm2ts', 'mts', 'wmv', 'flv', '3gp', 'mpg', 'mpeg', 'ogv', 'rmvb', 'divx']);
const SUB_EXTS = new Set(['srt', 'vtt', 'ass', 'ssa']);

/** Parse a Drive id out of a pasted folder/file link, "?id=" param, or a bare id. */
export function parseDriveId(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  const patterns = [/\/folders\/([-\w]{20,})/, /\/file\/d\/([-\w]{20,})/, /[?&]id=([-\w]{20,})/, /\/d\/([-\w]{20,})/];
  for (const p of patterns) {
    const m = p.exec(s);
    if (m) return m[1];
  }
  if (/^[-\w]{20,}$/.test(s)) return s;
  return null;
}

function friendlyError(status: number, serverMsg: string): string {
  const msg = serverMsg || `HTTP ${status}`;
  if (/api key invalid|apiKey invalid/i.test(msg)) {
    return 'The Google API key was rejected. Double-check the key, make sure the **Google Drive API** is enabled for its project, and that the key allows this site\'s domain (HTTP referrer restriction).';
  }
  if (status === 403 && /referer|referrer|blocked/i.test(msg)) {
    return 'This API key is blocked for the current site. Add this domain to the key\'s HTTP referrer restrictions in Google Cloud Console (or remove the restriction for testing).';
  }
  if (status === 403) return `Access denied (403): ${msg}`;
  if (status === 404) return 'Folder not found, or it is not shared with "Anyone with the link". Right-click the folder in Drive → Share → "Anyone with the link" → Viewer.';
  if (status === 429) return 'Google Drive API quota exceeded (429). Wait a minute and try again, or check quotas in Google Cloud Console.';
  return `Drive API error (${status}): ${msg}`;
}

const FIELDS =
  'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,thumbnailLink,webViewLink,description,parents,videoMediaMetadata(width,height,durationMillis),capabilities(canDownload),shortcutDetails(targetId,targetMimeType))';

export type SortKey = 'modified' | 'name' | 'size' | 'created';
export const SORT_ORDER_BY: Record<SortKey, string> = {
  modified: 'modifiedTime desc',
  created: 'createdTime desc',
  name: 'name',
  size: 'fileSize desc',
};

export interface ListResult {
  files: DriveFileItem[];
  nextPageToken?: string;
}

export async function listFolder(
  apiKey: string,
  folderId: string,
  opts: { pageToken?: string; search?: string; sort?: SortKey; pageSize?: number; signal?: AbortSignal } = {},
): Promise<ListResult> {
  const esc = (s: string) => s.replace(/'/g, "\\'");
  let q = `'${folderId}' in parents and trashed = false`;
  const term = opts.search?.trim();
  if (term) q += ` and name contains '${esc(term)}'`;
  const params = new URLSearchParams({
    q,
    fields: FIELDS,
    pageSize: String(opts.pageSize ?? 100),
    orderBy: SORT_ORDER_BY[opts.sort ?? 'modified'],
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  if (opts.pageToken) params.set('pageToken', opts.pageToken);
  if (!proxyBase) params.set('key', apiKey);
  const res = await fetch(`${apiBase()}/files?${params.toString()}`, { signal: opts.signal });
  if (!res.ok) {
    let msg = '';
    try {
      const j = (await res.json()) as { error?: { message?: string } };
      msg = j.error?.message ?? '';
    } catch { /* ignore */ }
    throw new DriveError(res.status, friendlyError(res.status, msg));
  }
  const data = (await res.json()) as ListResult;
  return { files: data.files ?? [], nextPageToken: data.nextPageToken };
}

export async function getFileMeta(apiKey: string, fileId: string): Promise<DriveFileItem> {
  const params = new URLSearchParams({ fields: FIELDS, supportsAllDrives: 'true' });
  if (!proxyBase) params.set('key', apiKey);
  const res = await fetch(`${apiBase()}/files/${fileId}?${params.toString()}`);
  if (!res.ok) {
    let msg = '';
    try {
      const j = (await res.json()) as { error?: { message?: string } };
      msg = j.error?.message ?? '';
    } catch { /* ignore */ }
    throw new DriveError(res.status, friendlyError(res.status, msg));
  }
  return (await res.json()) as DriveFileItem;
}

/**
 * The streaming URL. `files.get?alt=media` answers HTTP Range requests
 * (206 Partial Content), so the browser <video> element and the Mediabunny
 * demuxer only fetch the bytes they actually play — no full-file download.
 */
export function streamUrl(apiKey: string, driveId: string): string {
  return proxyBase
    ? `${apiBase()}/files/${driveId}?alt=media&acknowledgeAbuse=true`
    : `https://www.googleapis.com/drive/v3/files/${driveId}?alt=media&key=${encodeURIComponent(apiKey)}&acknowledgeAbuse=true`;
}

export function webViewUrl(driveId: string): string {
  return `https://drive.google.com/file/d/${driveId}/view`;
}

/** Google Drive's own preview player embed URL (server-transcoded playback). */
export function previewEmbedUrl(driveId: string, minimal = false, autoplay = true): string {
  const base = `https://drive.google.com/file/d/${driveId}/preview`;
  const params = [autoplay ? 'autoplay=1' : '', minimal ? 'rm=minimal' : ''].filter(Boolean);
  return params.length ? `${base}?${params.join('&')}` : base;
}

export async function fetchDriveText(apiKey: string, driveId: string): Promise<string> {
  const res = await fetch(streamUrl(apiKey, driveId));
  if (!res.ok) throw new DriveError(res.status, friendlyError(res.status, `Could not download subtitle file (${res.status}).`));
  return res.text();
}

/** Resolve a shortcut item to the real target id/mime. */
export function resolveItem(item: DriveFileItem): { id: string; mimeType: string } {
  if (item.mimeType === SHORTCUT_MIME && item.shortcutDetails) {
    return { id: item.shortcutDetails.targetId, mimeType: item.shortcutDetails.targetMimeType };
  }
  return { id: item.id, mimeType: item.mimeType };
}

export function isFolderItem(item: DriveFileItem): boolean {
  return resolveItem(item).mimeType === FOLDER_MIME;
}

export function isVideoItem(item: DriveFileItem): boolean {
  const { mimeType } = resolveItem(item);
  if (mimeType.startsWith('video/')) return true;
  return VIDEO_EXTS.has(extOf(item.name));
}

export function subtitleExtOf(item: DriveFileItem): 'srt' | 'vtt' | 'ass' | 'ssa' | null {
  const e = extOf(item.name);
  return SUB_EXTS.has(e) ? (e as 'srt' | 'vtt' | 'ass' | 'ssa') : null;
}

/** Upgrade a Drive thumbnailLink (usually =s220) to a larger rendition. */
export function bigThumbnail(item: DriveFileItem): string | undefined {
  const t = item.thumbnailLink;
  if (!t) return undefined;
  return t.replace(/=s\d+(-[a-z0-9]+)?$/, '=w640');
}

export function toPlayable(item: DriveFileItem, folderId?: string): PlayableFile {
  const { id, mimeType } = resolveItem(item);
  const dur = item.videoMediaMetadata?.durationMillis ? Number(item.videoMediaMetadata.durationMillis) / 1000 : undefined;
  return {
    key: id,
    source: 'drive',
    driveId: id,
    name: item.name,
    mimeType,
    sizeBytes: item.size ? Number(item.size) : undefined,
    durationSec: dur && Number.isFinite(dur) && dur > 0 ? dur : undefined,
    width: item.videoMediaMetadata?.width,
    height: item.videoMediaMetadata?.height,
    thumbnail: bigThumbnail(item),
    webViewLink: item.webViewLink ?? webViewUrl(id),
    folderId,
    modifiedTime: item.modifiedTime,
  };
}

export function toSidecar(item: DriveFileItem, apiKey: string): SidecarSubtitle {
  const { id } = resolveItem(item);
  return {
    id,
    name: item.name,
    ext: subtitleExtOf(item) ?? 'srt',
    langLabel: guessSubtitleLang(item.name),
    fetchText: () => fetchDriveText(apiKey, id),
  };
}
