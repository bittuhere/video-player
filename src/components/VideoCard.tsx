import { useState } from 'react';
import { Film, Folder, Play } from 'lucide-react';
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
}: {
  file: PlayableFile;
  onPlay: (f: PlayableFile) => void;
  progressPct?: number;
}) {
  const ext = extOf(file.name).toUpperCase();
  return (
    <button
      type="button"
      onClick={() => onPlay(file)}
      className="group w-full text-left transition-transform duration-200 hover:-translate-y-0.5 focus:outline-none"
    >
      <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/10 transition group-hover:ring-rose-500/60">
        <ThumbImage src={file.thumbnail} name={file.name} />
        <span className="absolute inset-0 bg-black/0 transition group-hover:bg-black/35" />
        <span className="absolute inset-0 flex items-center justify-center opacity-0 transition group-hover:opacity-100">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-600 text-white shadow-lg">
            <Play className="ml-0.5 h-6 w-6 fill-current" />
          </span>
        </span>
        {ext && (
          <span className="absolute left-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-rose-300 ring-1 ring-white/15">
            {ext}
          </span>
        )}
        {file.durationSec ? (
          <span className="absolute bottom-2 right-2 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold text-white">
            {formatDuration(file.durationSec)}
          </span>
        ) : null}
        {typeof progressPct === 'number' && progressPct > 0 && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
            <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, progressPct * 100)}%` }} />
          </div>
        )}
      </div>
      <div className="px-0.5 pt-2">
        <p className="line-clamp-2 text-sm font-medium leading-snug text-zinc-100 group-hover:text-white" title={file.name}>
          {prettyTitle(file.name)}
        </p>
        <p className="mt-1 truncate text-xs text-zinc-500">
          {[file.width && file.height ? `${file.width}×${file.height}` : null,
            file.sizeBytes ? formatBytes(file.sizeBytes) : null]
            .filter(Boolean)
            .join(' · ') || 'Video'}
        </p>
      </div>
    </button>
  );
}

export function FolderCard({ name, onOpen }: { name: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="group w-full text-left transition-transform duration-200 hover:-translate-y-0.5 focus:outline-none"
    >
      <div className="flex aspect-video items-center justify-center rounded-xl bg-zinc-900 ring-1 ring-white/10 transition group-hover:bg-zinc-800 group-hover:ring-amber-400/50">
        <Folder className="h-14 w-14 fill-amber-400/20 text-amber-400 transition group-hover:scale-110" />
      </div>
      <p className="line-clamp-2 px-0.5 pt-2 text-sm font-medium leading-snug text-zinc-100" title={name}>
        {name}
      </p>
      <p className="px-0.5 text-xs text-zinc-500">Folder</p>
    </button>
  );
}
