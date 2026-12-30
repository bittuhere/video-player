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

export type EngineKind = 'native' | 'transcode';
export type EnginePref = 'auto' | 'native' | 'transcode';
/** remux = packet-copy into fragmented MP4 (fast, lossless). h264 = full WebCodecs re-encode. */
export type TranscodeMode = 'remux' | 'h264';

export interface SubtitlePrefs {
  /** 0.8 – 1.6 scale applied to the cue font size. */
  scale: number;
  color: string;
  background: boolean;
}

export interface AppSettings {
  apiKey: string;
  folderId: string;
  enginePref: EnginePref;
  transcodeMode: TranscodeMode;
  /** Max output height for h264 transcoding; 0 = keep original resolution. */
  transcodeMaxHeight: number;
  autoplayNext: boolean;
  ambient: boolean;
  /** Auto-hide player controls while playing (default off — controls stay put). */
  controlsAutohide: boolean;
  /** Preferred audio language code ('hi', 'en', 'ja', or 'primary'). */
  preferredAudio: string;
  /** Auto-select English subtitles when available (default), or always off. */
  defaultSubtitles: 'en' | 'off';
  /** Library default sort (SortKey from drive.ts, stored as string). */
  librarySort: string;
  /** Optional reverse-proxy base URL (Cloudflare Worker) holding the key server-side. */
  proxyUrl: string;
  subtitles: SubtitlePrefs;
}

export interface ProgressEntry {
  key: string;
  file: PlayableFile;
  position: number;
  duration: number;
  updatedAt: number;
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
