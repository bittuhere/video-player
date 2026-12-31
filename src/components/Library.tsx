import { useMemo } from 'react';
import {
  Clapperboard,
  Cpu,
  Film,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Subtitles,
  Zap,
} from 'lucide-react';
import { useCinemaStore } from '../store';
import {
  cleanTitle,
  episodeBadge,
  formatBytes,
  loadProgress,
  type Episode,
  type Season,
} from '../types';

export function Library() {
  const library = useCinemaStore((s) => s.library);
  const health = useCinemaStore((s) => s.health);
  const loading = useCinemaStore((s) => s.loading);
  const error = useCinemaStore((s) => s.error);
  const query = useCinemaStore((s) => s.query);
  const setQuery = useCinemaStore((s) => s.setQuery);
  const select = useCinemaStore((s) => s.select);
  const fetchLibrary = useCinemaStore((s) => s.fetchLibrary);

  const seasons = useMemo(() => {
    const all = library?.seasons ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all
      .map((s) => ({
        ...s,
        episodes: s.episodes.filter(
          (e) => e.name.toLowerCase().includes(q) || s.name.toLowerCase().includes(q),
        ),
      }))
      .filter((s) => s.episodes.length > 0);
  }, [library, query]);

  const resumeItems = useMemo(() => {
    if (!library) return [];
    const out: { season: Season; episode: Episode; progress: number }[] = [];
    for (const season of library.seasons) {
      for (const episode of season.episodes) {
        const progress = loadProgress(episode.id);
        if (progress > 0) out.push({ season, episode, progress });
      }
    }
    return out.slice(0, 8);
  }, [library]);

  return (
    <div className="library">
      <section className="hero">
        <div className="hero-badge">
          <Zap size={14} /> Instant-start streaming · HEVC 10-bit software decode · ASS subtitles
        </div>
        <h1>Demon Slayer</h1>
        <p className="hero-sub">
          Progressive byte-range playback from Google Drive — press play and the episode starts
          from the first packets, without downloading the whole file. Hindi audio and English
          subtitles are selected automatically when available.
        </p>
        <div className="hero-features">
          <span><Cpu size={15} /> Software HEVC (WASM) → H.264 on unsupported devices</span>
          <span><Clapperboard size={15} /> Native AV1 / H.264 / Opus remux where the browser allows</span>
          <span><Subtitles size={15} /> Styled ASS rendering (libass via JASSUB)</span>
        </div>
      </section>

      {health && !health.driveConfigured && (
        <section className="notice notice-warn" role="alert">
          <KeyRound size={20} />
          <div>
            <strong>Drive API key not configured on the server.</strong>
            <p>
              Set the <code>API_GDRIVE</code> environment variable (GitHub Actions secret on the
              server job, or a secret on your hosting provider) and restart the server. The key is
              only ever used server-side to list the folder — playback streams through the Range
              proxy and never embeds the key in the browser bundle.
            </p>
          </div>
        </section>
      )}

      <div className="library-toolbar">
        <label className="search-box">
          <Search size={17} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search episodes…"
            aria-label="Search episodes"
          />
        </label>
        <button className="btn-ghost" onClick={() => void fetchLibrary()} disabled={loading}>
          <RefreshCw size={15} className={loading ? 'spin' : undefined} /> Refresh
        </button>
        <span className="library-count">
          {library ? `${library.totalEpisodes} episodes` : ''}
        </span>
      </div>

      {loading && (
        <div className="empty-state">
          <Loader2 className="spin" size={30} />
          <p>Listing your Drive folder…</p>
        </div>
      )}

      {!loading && error && (
        <div className="empty-state">
          <Film size={34} />
          <p className="error-text">{error}</p>
          <button className="btn-primary" onClick={() => void fetchLibrary()}>
            Try again
          </button>
        </div>
      )}

      {!loading && !error && library && library.totalEpisodes === 0 && (
        <div className="empty-state">
          <Film size={34} />
          <p>No playable videos found in the configured Drive folder.</p>
        </div>
      )}

      {resumeItems.length > 0 && (
        <section className="season-block">
          <h2>
            <Play size={18} /> Continue watching
          </h2>
          <div className="episode-grid">
            {resumeItems.map(({ season, episode, progress }) => (
              <EpisodeCard
                key={episode.id}
                season={season}
                episode={episode}
                progress={progress}
                onPlay={() => select(season, episode)}
              />
            ))}
          </div>
        </section>
      )}

      {seasons.map((season) => (
        <section className="season-block" key={season.id}>
          <h2>
            <Clapperboard size={18} /> {season.name}
            <span className="season-count">{season.episodes.length} episodes</span>
          </h2>
          <div className="episode-grid">
            {season.episodes.map((episode) => (
              <EpisodeCard
                key={episode.id}
                season={season}
                episode={episode}
                onPlay={() => select(season, episode)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function EpisodeCard({
  season,
  episode,
  progress,
  onPlay,
}: {
  season: Season;
  episode: Episode;
  progress?: number;
  onPlay: () => void;
}) {
  const badge = episodeBadge(episode.name);
  return (
    <button className="episode-card" onClick={onPlay} title={`Play ${episode.name}`}>
      <span className="episode-thumb">
        <Play size={30} className="thumb-play" />
        {badge && <span className="episode-badge">{badge}</span>}
      </span>
      <span className="episode-meta">
        <span className="episode-title">{cleanTitle(episode.name)}</span>
        <span className="episode-sub">
          {season.name} · {formatBytes(episode.size)}
          {progress ? ` · resume ${Math.floor(progress / 60)}:${String(Math.floor(progress % 60)).padStart(2, '0')}` : ''}
        </span>
      </span>
    </button>
  );
}
