import { create } from 'zustand';
import type { AppSettings, PlayableFile, ProgressEntry } from './types';
import { DEFAULT_FOLDER_ID, ENV_API_KEY, configureDriveProxy } from './drive';

const STORAGE_KEY = 'streamdrive-store-v1';

export const DEFAULT_SETTINGS: AppSettings = {
  apiKey: ENV_API_KEY,
  folderId: DEFAULT_FOLDER_ID,
  enginePref: 'auto',
  transcodeMode: 'remux',
  transcodeMaxHeight: 720,
  autoplayNext: true,
  ambient: true,
  controlsAutohide: false,
  preferredAudio: 'hi',
  defaultSubtitles: 'en',
  librarySort: 'name',
  proxyUrl: '',
  subtitles: { scale: 1, color: '#ffffff', background: true },
};

interface Persisted {
  settings: AppSettings;
  progress: Record<string, ProgressEntry>;
  bookmarks: Record<string, number[]>;
}

function loadPersisted(): Persisted {
  const fallback: Persisted = { settings: DEFAULT_SETTINGS, progress: {}, bookmarks: {} };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    return {
      settings: {
        ...DEFAULT_SETTINGS,
        ...(parsed.settings ?? {}),
        subtitles: { ...DEFAULT_SETTINGS.subtitles, ...(parsed.settings?.subtitles ?? {}) },
      },
      progress: parsed.progress ?? {},
      bookmarks: parsed.bookmarks ?? {},
    };
  } catch {
    return fallback;
  }
}

interface AppState extends Persisted {
  setSettings: (patch: Partial<AppSettings>) => void;
  setSubtitlePrefs: (patch: Partial<AppSettings['subtitles']>) => void;
  saveProgress: (file: PlayableFile, position: number, duration: number) => void;
  removeProgress: (key: string) => void;
  clearHistory: () => void;
  addBookmark: (key: string, t: number) => void;
  removeBookmark: (key: string, t: number) => void;
}

const initial = loadPersisted();

export const useAppStore = create<AppState>()((set) => ({
  settings: initial.settings,
  progress: initial.progress,
  bookmarks: initial.bookmarks,

  setSettings: (patch) =>
    set((s) => ({ settings: { ...s.settings, ...patch } })),
  setSubtitlePrefs: (patch) =>
    set((s) => ({ settings: { ...s.settings, subtitles: { ...s.settings.subtitles, ...patch } } })),
  saveProgress: (file, position, duration) =>
    set((s) => {
      if (!Number.isFinite(position) || !Number.isFinite(duration) || duration <= 0) return s;
      // Don't record the first/last few seconds as "continue watching".
      if (position < 8 || position > duration - 20) return s;
      const entry: ProgressEntry = { key: file.key, file, position, duration, updatedAt: Date.now() };
      const progress = { ...s.progress, [file.key]: entry };
      // Cap history size.
      const keys = Object.keys(progress);
      if (keys.length > 240) {
        const sorted = keys.sort((a, b) => progress[b].updatedAt - progress[a].updatedAt).slice(0, 240);
        const trimmed: Record<string, ProgressEntry> = {};
        for (const k of sorted) trimmed[k] = progress[k];
        return { progress: trimmed };
      }
      return { progress };
    }),
  removeProgress: (key) =>
    set((s) => {
      const progress = { ...s.progress };
      delete progress[key];
      return { progress };
    }),
  clearHistory: () => set({ progress: {} }),
  addBookmark: (key, t) =>
    set((s) => {
      const list = [...(s.bookmarks[key] ?? [])];
      if (!list.some((x) => Math.abs(x - t) < 2)) {
        list.push(Math.round(t * 100) / 100);
        list.sort((a, b) => a - b);
      }
      return { bookmarks: { ...s.bookmarks, [key]: list } };
    }),
  removeBookmark: (key, t) =>
    set((s) => ({
      bookmarks: { ...s.bookmarks, [key]: (s.bookmarks[key] ?? []).filter((x) => Math.abs(x - t) >= 0.5) },
    })),
}));

// Persist settings/history/bookmarks (API key stays in the user's browser only).
configureDriveProxy(initial.settings.proxyUrl);
useAppStore.subscribe((s) => {
  configureDriveProxy(s.settings.proxyUrl);
  try {
    const data: Persisted = { settings: s.settings, progress: s.progress, bookmarks: s.bookmarks };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* storage full / private mode — non-fatal */
  }
});
