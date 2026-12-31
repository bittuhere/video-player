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

function AvatarInitial({ name, className }: { name: string; className?: string }) {
  const ch = (prettyTitle(name).match(/[A-Za-z0-9]/)?.[0] ?? 'V').toUpperCase();
  return (
    <span className={cx('flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-rose-500 to-rose-800 text-sm font-bold text-white ring-1 ring-white/10', className)}>
      {ch}
    </span>
  );
}

interface CardCommonProps {
  file: PlayableFile;
  isFavorite?: boolean;
  onToggleFavorite?: (f: PlayableFile) => void;
  hasSubtitles?: boolean;
}

function FavStarBtn({ file, isFavorite, onToggleFavorite, title }: CardCommonProps & { title: string }) {
  if (!onToggleFavorite) return null;
  return (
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
  );
}

function CcBadge() {
  return (
    <span
      title="A matching subtitle file is in this folder"
      className="pointer-events-none absolute bottom-2 left-2 z-10 flex items-center gap-1 rounded-md bg-emerald-950/85 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 ring-1 ring-emerald-400/30 backdrop-blur-sm"
    >
      <Captions className="h-3 w-3" /> CC
    </span>
  );
}

function metaLine(file: PlayableFile, isFavorite?: boolean, extra?: string): string {
  const ext = extOf(file.name).toUpperCase();
  return [
    ext || null,
    file.sizeBytes ? formatBytes(file.sizeBytes) : null,
    file.width && file.height ? `${file.width}×${file.height}` : null,
    extra || null,
    isFavorite ? '★ Favourite' : null,
  ].filter(Boolean).join(' · ');
}

/** YouTube-style home card: 16:9 thumb, avatar + two-line title + meta below. */
export function VideoCard({
  file,
  onPlay,
  progressPct,
  isFavorite = false,
  onToggleFavorite,
  hasSubtitles = false,
}: CardCommonProps & {
  onPlay: (f: PlayableFile) => void;
  progressPct?: number;
}) {
  const title = prettyTitle(file.name);
  return (
    <article className="group w-full">
      <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/5 transition duration-200 group-hover:ring-white/20">
        <button
          type="button"
          onClick={() => onPlay(file)}
          aria-label={`Play ${title}`}
          className="absolute inset-0 h-full w-full focus:outline-none"
        >
          <ThumbImage src={file.thumbnail} name={file.name} />
          <span className="absolute inset-0 bg-black/0 transition group-hover:bg-black/25" />
          <span className="absolute inset-0 flex items-center justify-center opacity-0 transition duration-200 group-hover:opacity-100">
            <span className="flex h-12 w-12 scale-90 items-center justify-center rounded-full bg-black/70 text-white ring-1 ring-white/25 backdrop-blur transition group-hover:scale-100">
              <Play className="ml-0.5 h-6 w-6 fill-current" />
            </span>
          </span>
        </button>

        <FavStarBtn file={file} isFavorite={isFavorite} onToggleFavorite={onToggleFavorite} title={title} />
        {hasSubtitles && <CcBadge />}

        {file.durationSec ? (
          <span className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-md bg-black/85 px-1.5 py-0.5 text-xs font-medium text-white">
            {formatDuration(file.durationSec)}
          </span>
        ) : null}

        {typeof progressPct === 'number' && progressPct > 0 && (
          <div className="absolute inset-x-0 bottom-0 z-10 h-1 bg-white/25">
            <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, progressPct * 100)}%` }} />
          </div>
        )}
      </div>

      <div className="mt-3 flex gap-3 px-0.5">
        <AvatarInitial name={file.name} />
        <div className="min-w-0 flex-1">
          <button type="button" onClick={() => onPlay(file)} className="block w-full text-left focus:outline-none">
            <p className="line-clamp-2 text-[15px] font-medium leading-snug text-zinc-100" title={file.name}>
              {title}
            </p>
          </button>
          <p className="mt-1 truncate text-xs leading-relaxed text-zinc-400">{metaLine(file, isFavorite)}</p>
        </div>
      </div>
    </article>
  );
}

/** YouTube search-result style horizontal row (list view, history). */
export function VideoRow({
  file,
  onPlay,
  isFavorite = false,
  onToggleFavorite,
  hasSubtitles = false,
  subtitleText,
}: CardCommonProps & {
  onPlay: (f: PlayableFile) => void;
  subtitleText?: string;
}) {
  const title = prettyTitle(file.name);
  return (
    <article className="group flex w-full gap-4">
      <div className="relative aspect-video w-[220px] shrink-0 overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/5 transition group-hover:ring-white/20 sm:w-[300px]">
        <button
          type="button"
          onClick={() => onPlay(file)}
          aria-label={`Play ${title}`}
          className="absolute inset-0 h-full w-full focus:outline-none"
        >
          <ThumbImage src={file.thumbnail} name={file.name} />
          <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/25">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-white opacity-0 ring-1 ring-white/25 backdrop-blur transition group-hover:opacity-100">
              <Play className="ml-0.5 h-5 w-5 fill-current" />
            </span>
          </span>
        </button>
        <FavStarBtn file={file} isFavorite={isFavorite} onToggleFavorite={onToggleFavorite} title={title} />
        {hasSubtitles && <CcBadge />}
        {file.durationSec ? (
          <span className="pointer-events-none absolute bottom-2 right-2 z-10 rounded-md bg-black/85 px-1.5 py-0.5 text-xs font-medium text-white">
            {formatDuration(file.durationSec)}
          </span>
        ) : null}
      </div>

      <div className="min-w-0 flex-1 py-0.5">
        <button type="button" onClick={() => onPlay(file)} className="block w-full text-left focus:outline-none">
          <p className="line-clamp-2 text-base font-medium leading-snug text-zinc-100 sm:text-lg" title={file.name}>
            {title}
          </p>
        </button>
        <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-400">
          <span>{metaLine(file, isFavorite, subtitleText)}</span>
          {hasSubtitles && (
            <span className="flex items-center gap-0.5 rounded bg-emerald-500/15 px-1 py-px text-[10px] font-bold text-emerald-300"><Captions className="h-3 w-3" /> CC</span>
          )}
        </p>
        <p className="mt-2 line-clamp-2 hidden text-xs leading-relaxed text-zinc-500 sm:block">{file.name}</p>
      </div>
    </article>
  );
}

export function FolderCard({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <article className="group w-full">
      <button type="button" onClick={onOpen} className="block w-full text-left focus:outline-none">
        <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-gradient-to-br from-zinc-800 to-zinc-950 ring-1 ring-white/5 transition duration-200 group-hover:ring-white/20">
          <div className="absolute -right-8 -top-8 h-28 w-28 rounded-full bg-amber-400/10 blur-2xl transition group-hover:bg-amber-400/20" />
          <Folder className="relative h-14 w-14 fill-amber-400/20 text-amber-400 transition group-hover:scale-110" />
          <span className="absolute bottom-2 left-2 flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] font-semibold text-zinc-100 ring-1 ring-white/15">
            <Folder className="h-3 w-3 text-amber-300" /> Folder
          </span>
          <span className="absolute bottom-2 right-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-amber-300 opacity-0 ring-1 ring-white/15 transition group-hover:opacity-100">
            <ArrowUpRight className="h-4 w-4" />
          </span>
        </div>
      </button>
      <div className="mt-3 flex gap-3 px-0.5">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-400/15 text-amber-300 ring-1 ring-amber-300/20">
          <Folder className="h-4.5 w-4.5" />
        </span>
        <div className="min-w-0 flex-1">
          <button type="button" onClick={onOpen} className="block w-full text-left focus:outline-none">
            <p className="line-clamp-2 text-[15px] font-medium leading-snug text-zinc-100" title={name}>
              {name}
            </p>
          </button>
          <p className="mt-1 text-xs text-zinc-400">Folder · tap to open</p>
        </div>
      </div>
    </article>
  );
}
