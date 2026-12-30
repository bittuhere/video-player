import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle, ChevronRight, Film, FolderOpen, History, KeyRound, LayoutGrid, List,
  MonitorPlay, Play, RefreshCw, Search, X,
} from 'lucide-react';
import { useAppStore } from '../lib/store';
import type { DriveFileItem, SortKey } from '../lib/drive';
import {
  getFileMeta, isFolderItem, isVideoItem, listFolder, resolveItem, subtitleExtOf,
  toPlayable, toSidecar,
} from '../lib/drive';
import type { PlayableFile, SidecarSubtitle } from '../lib/types';
import { FolderCard, VideoCard } from './VideoCard';
import { cx, formatBytes, formatDuration, prettyTitle, timeAgo } from '../lib/utils';

interface LibraryProps {
  onPlay: (file: PlayableFile, siblings: PlayableFile[], sidecars: SidecarSubtitle[]) => void;
  onOpenSettings: () => void;
  onOpenDemo: () => void;
}

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'modified', label: 'Recently modified' },
  { key: 'name', label: 'Name A–Z' },
  { key: 'size', label: 'Size (largest)' },
  { key: 'created', label: 'Date added' },
];

export default function Library({ onPlay, onOpenSettings, onOpenDemo }: LibraryProps) {
  const settings = useAppStore((s) => s.settings);
  const progress = useAppStore((s) => s.progress);
  const apiKey = settings.apiKey;
  const rootId = settings.folderId;

  const [stack, setStack] = useState<Array<{ id: string; name: string }>>([{ id: rootId, name: 'Library' }]);
  const currentId = stack[stack.length - 1]?.id ?? rootId;
  const [items, setItems] = useState<DriveFileItem[]>([]);
  const [nextToken, setNextToken] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('modified');
  const [videosOnly, setVideosOnly] = useState(false);
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [reloadTick, setReloadTick] = useState(0);
  const loadSeq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 450);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Friendly root folder name.
  useEffect(() => {
    if (!apiKey) return;
    let live = true;
    getFileMeta(apiKey, rootId)
      .then((meta) => { if (live) setStack((s) => s.map((e, i) => (i === 0 ? { ...e, name: meta.name } : e))); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [apiKey, rootId]);

  useEffect(() => {
    if (!apiKey) { setLoading(false); setItems([]); return; }
    const seq = ++loadSeq.current;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    listFolder(apiKey, currentId, { search: search || undefined, sort, signal: ctrl.signal })
      .then((r) => {
        if (loadSeq.current !== seq) return;
        setItems(r.files);
        setNextToken(r.nextPageToken);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (ctrl.signal.aborted || loadSeq.current !== seq) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
    return () => ctrl.abort();
  }, [apiKey, currentId, search, sort, reloadTick]);

  const loadMore = () => {
    if (!nextToken || loadingMore || !apiKey) return;
    setLoadingMore(true);
    listFolder(apiKey, currentId, { search: search || undefined, sort, pageToken: nextToken })
      .then((r) => {
        setItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...r.files.filter((f) => !seen.has(f.id))];
        });
        setNextToken(r.nextPageToken);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingMore(false));
  };

  const folders = useMemo(() => items.filter(isFolderItem), [items]);
  const videos = useMemo(() => items.filter((i) => !isFolderItem(i) && isVideoItem(i)), [items]);
  const subItems = useMemo(() => items.filter((i) => !isFolderItem(i) && subtitleExtOf(i)), [items]);

  const playItem = (item: DriveFileItem) => {
    const file = toPlayable(item, currentId);
    const siblings = videos.map((v) => toPlayable(v, currentId));
    onPlay(file, siblings, subItems.map((s) => toSidecar(s, apiKey)));
  };

  const openContinue = (file: PlayableFile) => {
    const basic = () => onPlay(file, [file], []);
    if (!apiKey || !file.folderId) { basic(); return; }
    listFolder(apiKey, file.folderId, { pageSize: 100 })
      .then((r) => {
        const vids = r.files.filter((i) => !isFolderItem(i) && isVideoItem(i)).map((i) => toPlayable(i, file.folderId));
        const subs = r.files.filter((i) => !isFolderItem(i) && subtitleExtOf(i)).map((i) => toSidecar(i, apiKey));
        onPlay(file, vids.length ? vids : [file], subs);
      })
      .catch(basic);
  };

  const continueEntries = useMemo(
    () => Object.values(progress).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 10),
    [progress],
  );
  const atRoot = stack.length === 1 && !search;

  const openFolder = (item: DriveFileItem) => {
    const { id } = resolveItem(item);
    setStack((s) => [...s, { id, name: item.name }]);
    setSearchInput('');
    setSearch('');
  };

  return (
    <div className="mx-auto w-full max-w-[1500px] px-4 pb-16 pt-4 sm:px-6">
      {/* Header row: breadcrumbs + actions */}
      <div className="flex flex-wrap items-center gap-2">
        <nav className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-sm" aria-label="Breadcrumb">
          {stack.map((entry, i) => (
            <span key={`${entry.id}-${i}`} className="flex shrink-0 items-center gap-1">
              {i > 0 && <ChevronRight className="h-4 w-4 text-zinc-600" />}
              <button
                type="button"
                onClick={() => setStack((s) => s.slice(0, i + 1))}
                className={cx(
                  'max-w-[220px] truncate rounded-lg px-2 py-1 font-medium transition hover:bg-white/10',
                  i === stack.length - 1 ? 'text-white' : 'text-zinc-400 hover:text-zinc-100',
                )}
              >
                {entry.name}
              </button>
            </span>
          ))}
        </nav>
        <button
          type="button"
          title="Refresh"
          onClick={() => setReloadTick((n) => n + 1)}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10"
        >
          <RefreshCw className={cx('h-4 w-4', loading && 'animate-spin')} />
        </button>
      </div>

      {/* Toolbar */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-[180px] flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search this folder by name…"
            className="h-10 w-full rounded-full bg-zinc-900 pl-9 pr-8 text-sm text-zinc-100 ring-1 ring-white/10 outline-none placeholder:text-zinc-500 focus:ring-rose-500"
          />
          {searchInput && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearchInput('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-zinc-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </label>
        <button
          type="button"
          onClick={() => setVideosOnly((v) => !v)}
          className={cx(
            'flex h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium ring-1 transition',
            videosOnly ? 'bg-rose-600 text-white ring-rose-500' : 'bg-zinc-900 text-zinc-300 ring-white/10 hover:bg-zinc-800',
          )}
        >
          <Film className="h-4 w-4" /> Videos only
        </button>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          className="h-10 rounded-full bg-zinc-900 px-3 text-sm text-zinc-200 ring-1 ring-white/10 outline-none focus:ring-rose-500"
          aria-label="Sort"
        >
          {SORTS.map((s) => (
            <option key={s.key} value={s.key}>{s.label}</option>
          ))}
        </select>
        <div className="ml-auto flex overflow-hidden rounded-full ring-1 ring-white/10">
          <button
            type="button"
            aria-label="Grid view"
            onClick={() => setView('grid')}
            className={cx('flex h-10 w-10 items-center justify-center transition', view === 'grid' ? 'bg-rose-600 text-white' : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800')}
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="List view"
            onClick={() => setView('list')}
            className={cx('flex h-10 w-10 items-center justify-center transition', view === 'list' ? 'bg-rose-600 text-white' : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800')}
          >
            <List className="h-4 w-4" />
          </button>
        </div>
      </div>

      {!apiKey && (
        <div className="mt-6 rounded-3xl bg-zinc-900 p-6 ring-1 ring-white/10 sm:p-8">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-rose-600 text-white">
              <KeyRound className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-white">Add your free Google Drive API key to start streaming</h2>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-zinc-400">
                This player reads your shared Drive folder with the official Drive API and streams files with HTTP Range —
                playback starts immediately and only the watched bytes are downloaded. Your key stays in your browser
                (or, on the deployed site, in the build secret <code className="rounded bg-black/50 px-1 text-rose-300">API_GDRIVE</code>).
              </p>
              <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-zinc-300">
                <li>Open <span className="text-zinc-100">console.cloud.google.com</span> → create/select a project, enable the <b>Google Drive API</b>.</li>
                <li>Create an <b>API key</b> and restrict it: API = Drive API, Application = HTTP referrers (add your site domain + <code className="text-rose-300">localhost</code>).</li>
                <li>Make sure the folder is shared: Drive → right-click folder → Share → <b>Anyone with the link</b> (Viewer).</li>
                <li>Paste the key in Settings. Done — about 2 minutes, entirely free.</li>
              </ol>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={onOpenSettings} className="rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500">
                  Add API key
                </button>
                <button
                  type="button"
                  onClick={onOpenDemo}
                  className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20"
                >
                  <MonitorPlay className="h-4 w-4" /> Try the demo library first
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {apiKey && error && (
        <div className="mt-6 flex items-start gap-3 rounded-2xl bg-red-950/60 p-4 ring-1 ring-red-500/30">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-400" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-red-200">Couldn&apos;t load this folder</p>
            <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-red-200/80">{error}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" onClick={() => setReloadTick((n) => n + 1)} className="rounded-full bg-red-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-red-500">
                Retry
              </button>
              <button type="button" onClick={onOpenSettings} className="rounded-full bg-white/10 px-3.5 py-1.5 text-sm font-semibold text-white ring-1 ring-white/20 hover:bg-white/20">
                Check API key settings
              </button>
            </div>
          </div>
        </div>
      )}

      {atRoot && continueEntries.length > 0 && (
        <section className="mt-8">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <History className="h-5 w-5 text-rose-500" /> Continue watching
          </h2>
          <div className="mt-3 flex gap-4 overflow-x-auto pb-2">
            {continueEntries.map((entry) => {
              const pct = entry.duration > 0 ? entry.position / entry.duration : 0;
              return (
                <button
                  key={entry.key}
                  type="button"
                  onClick={() => openContinue(entry.file)}
                  className="group w-56 shrink-0 text-left sm:w-64"
                >
                  <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/10 group-hover:ring-rose-500/60">
                    {entry.file.thumbnail ? (
                      <img src={entry.file.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center"><Film className="h-10 w-10 text-zinc-700" /></div>
                    )}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/0 transition group-hover:bg-black/40">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-rose-600 text-white opacity-0 transition group-hover:opacity-100">
                        <Play className="ml-0.5 h-5 w-5 fill-current" />
                      </span>
                    </span>
                    <span className="absolute bottom-2 right-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                      {formatDuration(entry.duration - entry.position)} left
                    </span>
                    <div className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                      <div className="h-full bg-rose-500" style={{ width: `${Math.min(100, pct * 100)}%` }} />
                    </div>
                  </div>
                  <p className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100">{prettyTitle(entry.file.name)}</p>
                  <p className="text-xs text-zinc-500">Watched {timeAgo(entry.updatedAt)} · {formatDuration(entry.position)} / {formatDuration(entry.duration)}</p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {apiKey && !error && (
        <p className="mt-6 text-sm text-zinc-500">
          {videos.length} video{videos.length === 1 ? '' : 's'}
          {!videosOnly && <> · {folders.length} folder{folders.length === 1 ? '' : 's'}</>}
          {subItems.length > 0 && <> · {subItems.length} subtitle{subItems.length === 1 ? '' : 's'}</>}
          {nextToken && <> · more available below</>}
        </p>
      )}

      {loading ? (
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {Array.from({ length: 10 }).map((_, i) => (
            <div key={i}>
              <div className="aspect-video animate-shimmer rounded-xl bg-zinc-900" />
              <div className="mt-2 h-3.5 w-4/5 animate-shimmer rounded bg-zinc-900" />
              <div className="mt-1.5 h-3 w-2/5 animate-shimmer rounded bg-zinc-900" />
            </div>
          ))}
        </div>
      ) : apiKey && !error ? (
        <>
          {folders.length === 0 && videos.length === 0 ? (
            <div className="mt-16 flex flex-col items-center gap-3 text-center">
              <FolderOpen className="h-14 w-14 text-zinc-700" />
              <p className="text-zinc-300">{search ? `No files match “${search}” in this folder.` : 'This folder is empty.'}</p>
              {search && (
                <button type="button" onClick={() => setSearchInput('')} className="rounded-full bg-white/10 px-4 py-2 text-sm font-medium text-white ring-1 ring-white/15 hover:bg-white/20">
                  Clear search
                </button>
              )}
            </div>
          ) : view === 'grid' ? (
            <motion.div layout className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              {!videosOnly && folders.map((f, i) => (
                <motion.div key={f.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.25 }}>
                  <FolderCard name={f.name} onOpen={() => openFolder(f)} />
                </motion.div>
              ))}
              {videos.map((v, i) => {
                const pf = toPlayable(v, currentId);
                const p = progress[pf.key];
                return (
                  <motion.div key={v.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min((i + folders.length) * 0.03, 0.45), duration: 0.25 }}>
                    <VideoCard file={pf} onPlay={() => playItem(v)} progressPct={p && p.duration > 0 ? p.position / p.duration : undefined} />
                  </motion.div>
                );
              })}
            </motion.div>
          ) : (
            <div className="mt-4 divide-y divide-white/5 overflow-hidden rounded-2xl bg-zinc-900/60 ring-1 ring-white/10">
              {!videosOnly && folders.map((f) => (
                <button key={f.id} type="button" onClick={() => openFolder(f)} className="flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-white/5">
                  <span className="flex h-10 w-14 shrink-0 items-center justify-center rounded-lg bg-zinc-800">
                    <FolderOpen className="h-5 w-5 text-amber-400" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-zinc-100">{f.name}</span>
                    <span className="text-xs text-zinc-500">Folder</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-zinc-600" />
                </button>
              ))}
              {videos.map((v) => {
                const pf = toPlayable(v, currentId);
                const p = progress[pf.key];
                return (
                  <button key={v.id} type="button" onClick={() => playItem(v)} className="group flex w-full items-center gap-3 px-4 py-3 text-left transition hover:bg-white/5">
                    <span className="relative flex h-10 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-800">
                      {pf.thumbnail ? <img src={pf.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Film className="h-5 w-5 text-zinc-500" />}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
                        <Play className="h-4 w-4 fill-white text-white" />
                      </span>
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-zinc-100">{prettyTitle(v.name)}</span>
                      <span className="text-xs text-zinc-500">
                        {[pf.durationSec ? formatDuration(pf.durationSec) : null, pf.sizeBytes ? formatBytes(pf.sizeBytes) : null, pf.width && pf.height ? `${pf.width}×${pf.height}` : null].filter(Boolean).join(' · ')}
                        {p ? ` · ${Math.round((p.position / p.duration) * 100)}% watched` : ''}
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 text-zinc-600" />
                  </button>
                );
              })}
            </div>
          )}

          {nextToken && (
            <div className="mt-8 flex justify-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="rounded-full bg-rose-600 px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60"
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
