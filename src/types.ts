export interface Episode {
  id: string;
  name: string;
  size: number;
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

export interface Health {
  ok: boolean;
  driveConfigured: boolean;
  authMode: string;
  ffmpegSubtitles: boolean;
  rootId: string;
}

export function formatBytes(bytes: number): string {
  if (!bytes || !Number.isFinite(bytes)) return '—';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** Extract "S1 E05"-style label from file names like "S1 E01 - 720p - Demon Slayer.mkv". */
export function episodeBadge(name: string): string | null {
  const m = /s(\d{1,2})\s*e(\d{1,3})/i.exec(name);
  if (!m) return null;
  return `S${Number(m[1])} · E${Number(m[2])}`;
}

export function cleanTitle(name: string): string {
  return name.replace(/\.(mkv|mp4|webm|m4v|avi|mov|ts)$/i, '').trim();
}

const PROGRESS_PREFIX = 'drive-cinema-progress:';

export function loadProgress(episodeId: string): number {
  try {
    const v = Number(localStorage.getItem(PROGRESS_PREFIX + episodeId) ?? 0);
    return Number.isFinite(v) && v > 5 ? v : 0;
  } catch {
    return 0;
  }
}

export function saveProgress(episodeId: string, seconds: number): void {
  try {
    if (seconds > 5) localStorage.setItem(PROGRESS_PREFIX + episodeId, String(seconds));
  } catch {
    /* storage unavailable */
  }
}

export function clearProgress(episodeId: string): void {
  try {
    localStorage.removeItem(PROGRESS_PREFIX + episodeId);
  } catch {
    /* storage unavailable */
  }
}
