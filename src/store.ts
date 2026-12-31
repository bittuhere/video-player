import { create } from 'zustand';
import { apiUrl } from './api.js';
import type { Episode, Health, Library, Season } from './types';

interface CinemaState {
  library: Library | null;
  health: Health | null;
  loading: boolean;
  error: string | null;
  query: string;
  selected: { season: Season; episode: Episode } | null;
  fetchLibrary: () => Promise<void>;
  fetchHealth: () => Promise<void>;
  setQuery: (q: string) => void;
  select: (season: Season, episode: Episode) => void;
  closePlayer: () => void;
}

export const useCinemaStore = create<CinemaState>((set) => ({
  library: null,
  health: null,
  loading: true,
  error: null,
  query: '',
  selected: null,

  fetchHealth: async () => {
    try {
      const res = await fetch(apiUrl('/api/health'));
      if (res.ok) set({ health: (await res.json()) as Health });
    } catch {
      /* health is advisory */
    }
  },

  fetchLibrary: async () => {
    set({ loading: true, error: null });
    try {
      const res = await fetch(apiUrl('/api/library'));
      const data = (await res.json().catch(() => null)) as Library & { error?: string } | null;
      if (!res.ok) {
        throw new Error(data?.error ?? `Library request failed (HTTP ${res.status})`);
      }
      if (!data || !Array.isArray(data.seasons)) throw new Error('Unexpected library response.');
      set({ library: data, loading: false });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'Failed to load library',
      });
    }
  },

  setQuery: (q) => set({ query: q }),
  select: (season, episode) => set({ selected: { season, episode } }),
  closePlayer: () => set({ selected: null }),
}));

export function episodeNeighbor(
  library: Library | null,
  selected: { season: Season; episode: Episode } | null,
  dir: 1 | -1,
): { season: Season; episode: Episode } | null {
  if (!library || !selected) return null;
  const flat: { season: Season; episode: Episode }[] = [];
  for (const season of library.seasons) {
    for (const episode of season.episodes) flat.push({ season, episode });
  }
  const idx = flat.findIndex((x) => x.episode.id === selected.episode.id);
  const next = flat[idx + dir];
  return next ?? null;
}
