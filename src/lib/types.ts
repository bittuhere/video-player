/** A video that can be played — from Google Drive or from the built-in demo set. */
export interface PlayableFile {
  /** Stable key: the Drive file id, or `demo:<name>` for demo samples. */
  key: string;
  source: 'drive' | 'demo';
  /** Present when source === 'drive'. */
  driveId?: string;
  /** Direct URL for demo files. Drive URLs are resolved at play time (needs the API key). */
  directUrl?: string;
  name: string;
  mimeType?: string;
  sizeBytes?: number;
  durationSec?: number;
  width?: number;
  height?: number;
  thumbnail?: string;
  webViewLink?: string;
  folderId?: string;
  modifiedTime?: string;
}

/** A subtitle file sitting next to the video in the same Drive folder (sidecar). */
export interface SidecarSubtitle {
  id: string;
  name: string;
  ext: 'srt' | 'vtt' | 'ass' | 'ssa';
  langLabel: string;
  fetchText: () => Promise<string>;
}

export interface AppSettings {
  apiKey: string;
  folderId: string;
  /** Optional reverse-proxy base URL (Cloudflare Worker) holding the key server-side. */
  proxyUrl: string;
  /** Library default sort (SortKey from drive.ts, stored as string). */
  librarySort: string;
  /** Ambient glow behind the player. */
  ambient: boolean;
  /** Use Google Drive preview's minimal chrome (?rm=minimal). */
  previewMinimal: boolean;
  /** Open the player in theater (breakout) width by default. */
  defaultTheater: boolean;
  /** Default library layout. */
  libraryView: 'grid' | 'list';
  /** Internal: set once the list-view default migration has run. */
  libraryViewMigrated?: boolean;
  /** Fade the wrapper bars to a translucent state when idle (Drive's own controls stay untouched). */
  dimPlayerBars: boolean;
  /** Request a screen wake lock while the player is open. */
  keepScreenAwake: boolean;
}

export interface RecentEntry {
  key: string;
  file: PlayableFile;
  openedAt: number;
}

export interface FavoriteEntry {
  key: string;
  file: PlayableFile;
  addedAt: number;
}

export interface MediaTrackInfo {
  number: number;
  kind: 'video' | 'audio' | 'subtitle' | 'other';
  codec: string | null;
  name: string | null;
  language: string | null;
  width?: number;
  height?: number;
  bitrate?: number | null;
}

export interface MediaInfo {
  format: string | null;
  durationSec: number | null;
  video: MediaTrackInfo | null;
  audios: MediaTrackInfo[];
  subtitles: MediaTrackInfo[];
}
