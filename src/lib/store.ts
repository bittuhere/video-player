import { create } from 'zustand';
import type { AppSettings, FavoriteEntry, PlayableFile, RecentEntry } from './types';
import { DEFAULT_FOLDER_ID, ENV_API_KEY, configureDriveProxy } from './drive';

const STORAGE_KEY = 'streamdrive-preview-store-v1';

export const DEFAULT_SETTINGS: AppSettings = {
  apiKey: ENV_API_KEY,
  folderId: DEFAULT_FOLDER_ID,
  proxyUrl: '',
  librarySort: 'name',
  ambient: true,
  previewMinimal: false,
  defaultTheater: false,
  libraryView: 'list',
  libraryViewMigrated: true,
  dimPlayerBars: true,
  keepScreenAwake: false,
};

interface Persisted {
  settings: AppSettings;
  recents: RecentEntry[];
  favorites: FavoriteEntry[];
}

function loadPersisted(): Persisted {
  const fallback: Persisted = { settings: DEFAULT_SETTINGS, recents: [], favorites: [] };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<Persisted>;
    const mergedSettings: AppSettings = { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) };
    if (!(parsed.settings as AppSettings | undefined)?.libraryViewMigrated) {
      mergedSettings.libraryView = 'list';
      mergedSettings.libraryViewMigrated = true;
    }
    return {
      settings: mergedSettings,
      // Demo entries from older builds are filtered out (demo library removed).
      recents: (Array.isArray(parsed.recents) ? parsed.recents : []).filter((r) => r.file?.source !== 'demo'),
      favorites: (Array.isArray(parsed.favorites) ? parsed.favorites : []).filter((f) => f.file?.source !== 'demo'),
    };
  } catch {
    return fallback;
  }
}

interface AppState extends Persisted {
  setSettings: (patch: Partial<AppSettings>) => void;
  addRecent: (file: PlayableFile) => void;
  removeRecent: (key: string) => void;
  clearRecents: () => void;
  toggleFavorite: (file: PlayableFile) => void;
  clearFavorites: () => void;
}

const initial = loadPersisted();

export const useAppStore = create<AppState>()((set) => ({
  settings: initial.settings,
  recents: initial.recents,
  favorites: initial.favorites,

  setSettings: (patch) =>
    set((s) => ({ settings: { ...s.settings, ...patch } })),

  addRecent: (file) =>
    set((s) => {
      const entry: RecentEntry = { key: file.key, file, openedAt: Date.now() };
      const rest = s.recents.filter((r) => r.key !== file.key);
      return { recents: [entry, ...rest].slice(0, 48) };
    }),

  removeRecent: (key) => set((s) => ({ recents: s.recents.filter((r) => r.key !== key) })),

  clearRecents: () => set({ recents: [] }),

  toggleFavorite: (file) =>
    set((s) => {
      if (s.favorites.some((f) => f.key === file.key)) {
        return { favorites: s.favorites.filter((f) => f.key !== file.key) };
      }
      const entry: FavoriteEntry = { key: file.key, file, addedAt: Date.now() };
      return { favorites: [entry, ...s.favorites].slice(0, 100) };
    }),

  clearFavorites: () => set({ favorites: [] }),
}));

// Persist settings/recently-opened (API key stays in the user's browser only).
configureDriveProxy(initial.settings.proxyUrl);
useAppStore.subscribe((s) => {
  configureDriveProxy(s.settings.proxyUrl);
  try {
    const data: Persisted = { settings: s.settings, recents: s.recents, favorites: s.favorites };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* storage full / private mode — non-fatal */
  }
});
