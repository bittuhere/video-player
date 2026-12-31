import { useState } from 'react';
import { ArrowUpRight, Captions, Film, Folder, Play, Star } from 'lucide-react';
import type { PlayableFile } from '../lib/types';
import { cx, extOf, formatBytes, formatDuration, prettyTitle } from '../lib/utils';

function ThumbImage({ src, name }: { src?: string; name: string }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-zinc-900">
      <Film className="h-12 w-12 text-zinc-700" />
      {src && !failed && (
        <img
          src={src}
          alt={name}
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={cx('absolute inset-0 h-full w-full object-cover transition-opacity duration-500', loaded ? 'opacity-100' : 'opacity-0')}
        />
      )}
    </div>
  );
}

export function VideoCard({
  file,
  onPlay,
  progressPct,
  isFavorite = false,
  onToggleFavorite,
  hasSubtitles = false,
}: {
  file: PlayableFile;
  onPlay: (f: PlayableFile) => void;
  progressPct?: number;
  isFavorite?: boolean;
  onToggleFavorite?: (f: PlayableFile) => void;
  hasSubtitles?: boolean;
}) {
  const ext = extOf(file.name).toUpperCase();
  const title = prettyTitle(file.name);
  return (
    <article className="group w-full">
      <div className="relative aspect-video overflow-hidden rounded-2xl bg-zinc-900 shadow-lg shadow-black/20 ring-1 ring-white/10 transition duration-200 group-hover:-translate-y-0.5 group-hover:ring-rose-500/60">
        <button
          type="button"
          onClick={() => onPlay(file)}
          aria-label={`Play ${title}`}
          className="absolute inset-0 h-full w-full focus:outline-none"
        >
          <ThumbImage src={file.thumbnail} name={file.name} />
          <span className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-black/10 opacity-70 transition group-hover:opacity-100" />
          <span className="absolute inset-0 flex items-center justify-center opacity-0 transition duration-200 group-hover:opacity-100">
            <span className="flex h-12 w-12 scale-90 items-center justify-center rounded-full bg-rose-600 text-white shadow-xl shadow-rose-950/50 transition group-hover:scale-100">
              <Play className="ml-0.5 h-6 w-6 fill-current" />
            </span>
          </span>
        </button>

        {ext && (
          <span className="pointer-events-none absolute left-2 top-2 z-10 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-rose-300 ring-1 ring-white/15 backdrop-blur-sm">
            {ext}
          </span>
        )}

        {onToggleFavorite && (
          <button
            type="button"
            onClick={() => onToggleFavorite(file)}
            aria-pressed={isFavorite}
            aria-label={isFavorite ? `Remove ${title} from favourites` : `Add ${title} to favourites`}
            title={isFavorite ? 'Remove from favourites' : 'Add to favourites'}
            className={cx(
              'absolute right-2 top-2 z-20 flex h-8 w-8 items-center justify-center rounded-full ring-1 backdrop-blur transition',
              isFavorite
                ? 'bg-amber-400 text-zinc-950 ring-amber-200/70'
                : 'bg-black/55 text-white ring-white/20 hover:bg-black/80 hover:text-amber-300',
            )}
          >
            <Star className={cx('h-4 w-4', isFavorite && 'fill-current')} />
          </button>
        )}

        {hasSubtitles && (
          <span
            title="A matching subtitle file is in this folder"
            className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1 rounded-md bg-emerald-950/85 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 ring-1 ring-emerald-400/30 backdrop-blur-sm"
          >
            <Captions className="h-3 w-3" /> CC
          </span>
        )}

        {file.durationSec ? (
          <span className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold text-white">
            {formatDuration(file.durationSec)}
          </span>
        ) : null}

        {typeof progressPct === 'number' && progressPct > 0 && (
          <div className="absolute inset-x-0 bottom-0 z-10 h-1 bg-white/25">
            <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, progressPct * 100)}%` }} />
          </div>
        )}
      </div>

      <button type="button" onClick={() => onPlay(file)} className="block w-full pt-2 text-left focus:outline-none">
        <p className="line-clamp-2 text-sm font-medium leading-snug text-zinc-100 group-hover:text-white" title={file.name}>
          {title}
        </p>
        <p className="mt-1 truncate text-xs text-zinc-500">
          {[file.width && file.height ? `${file.width}×${file.height}` : null,
            file.sizeBytes ? formatBytes(file.sizeBytes) : null,
            isFavorite ? '★ Favourite' : null]
            .filter(Boolean)
            .join(' · ') || 'Video'}
        </p>
      </button>
    </article>
  );
}

export function FolderCard({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group w-full text-left transition-transform duration-200 hover:-translate-y-0.5 focus:outline-none"
    >
      <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-2xl bg-gradient-to-br from-zinc-900 via-zinc-900 to-amber-950/40 shadow-lg shadow-black/20 ring-1 ring-white/10 transition group-hover:ring-amber-400/50">
        <div className="absolute -right-8 -top-8 h-28 w-28 rounded-full bg-amber-400/10 blur-2xl transition group-hover:bg-amber-400/20" />
        <Folder className="relative h-14 w-14 fill-amber-400/20 text-amber-400 transition group-hover:scale-110" />
        <span className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-amber-300 opacity-0 ring-1 ring-white/15 transition group-hover:opacity-100">
          <ArrowUpRight className="h-4 w-4" />
        </span>
      </div>
      <p className="line-clamp-2 px-0.5 pt-2 text-sm font-medium leading-snug text-zinc-100" title={name}>
        {name}
      </p>
      <p className="px-0.5 text-xs text-zinc-500">Folder</p>
    </button>
  );
}
