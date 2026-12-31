import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle, Captions, ChevronLeft, ChevronRight, Film, FolderOpen, History, KeyRound,
  LayoutGrid, List, MonitorPlay, Play, RefreshCw, Search, Shuffle, Star, X,
} from 'lucide-react';
import { useAppStore } from '../lib/store';
import type { DriveFileItem, SortKey } from '../lib/drive';
import {
  getFileMeta, isFolderItem, isVideoItem, listFolder, resolveItem, subtitleExtOf,
  toPlayable, toSidecar,
} from '../lib/drive';
import type { PlayableFile, SidecarSubtitle } from '../lib/types';
import { FolderCard, VideoCard } from './VideoCard';
import { baseNameKey } from '../lib/subtitles';
import { cx, extOf, formatBytes, formatDuration, prettyTitle, timeAgo } from '../lib/utils';

interface LibraryProps {
  onPlay: (file: PlayableFile, siblings: PlayableFile[], sidecars: SidecarSubtitle[]) => void;
  onOpenSettings: () => void;
  onOpenDemo: () => void;
}

const SORTS: Array<{ key: SortKey; label: string }> = [
  { key: 'name', label: 'Name A–Z' },
  { key: 'modified', label: 'Recently modified' },
  { key: 'size', label: 'Size (largest)' },
  { key: 'created', label: 'Date added' },
];

export default function Library({ onPlay, onOpenSettings, onOpenDemo }: LibraryProps) {
  const settings = useAppStore((s) => s.settings);
  const recents = useAppStore((s) => s.recents);
  const favorites = useAppStore((s) => s.favorites);
  const addRecent = useAppStore((s) => s.addRecent);
  const removeRecent = useAppStore((s) => s.removeRecent);
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const setSettings = useAppStore((s) => s.setSettings);
  const apiKey = settings.apiKey;
  const rootId = settings.folderId;
  const hasCreds = Boolean(apiKey || settings.proxyUrl);

  const [stack, setStack] = useState<Array<{ id: string; name: string }>>([{ id: rootId, name: 'Library' }]);
  const currentId = stack[stack.length - 1]?.id ?? rootId;
  const [items, setItems] = useState<DriveFileItem[]>([]);
  const [nextToken, setNextToken] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>(() =>
    SORTS.some((s) => s.key === settings.librarySort) ? (settings.librarySort as SortKey) : 'name',
  );
  const [view, setView] = useState<'grid' | 'list'>(() => (settings.libraryView === 'list' ? 'list' : 'grid'));
  const [formatFilter, setFormatFilter] = useState<string>('all');
  const [subtitlesOnly, setSubtitlesOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const recentRailRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const loadSeq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 450);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Friendly root folder name.
  useEffect(() => {
    if (!hasCreds) return;
    let live = true;
    getFileMeta(apiKey, rootId)
      .then((meta) => { if (live) setStack((s) => s.map((e, i) => (i === 0 ? { ...e, name: meta.name } : e))); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [apiKey, rootId, settings.proxyUrl]);

  useEffect(() => {
    if (!hasCreds) { setLoading(false); setItems([]); return; }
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
  }, [apiKey, currentId, search, sort, reloadTick, settings.proxyUrl]);

  const loadMore = () => {
    if (!nextToken || loadingMore || !hasCreds) return;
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

  // "/" focuses search (unless already typing somewhere).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [currentId]);

  // Changing folder/search/sort clears the quick filters.
  useEffect(() => {
    setFormatFilter('all');
    setSubtitlesOnly(false);
    setFavoritesOnly(false);
  }, [currentId, search, sort]);

  // Auto-load the next page as the sentinel approaches.
  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el || !nextToken || loading || loadingMore) return;
    const obs = new IntersectionObserver(
      (entries) => { if (entries[0]?.isIntersecting) loadMore(); },
      { rootMargin: '320px' },
    );
    obs.observe(el);
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextToken, loading, loadingMore, currentId, search, sort]);

  const folders = useMemo(() => items.filter(isFolderItem), [items]);
  const videos = useMemo(() => items.filter((i) => !isFolderItem(i) && isVideoItem(i)), [items]);
  const subItems = useMemo(() => items.filter((i) => !isFolderItem(i) && subtitleExtOf(i)), [items]);

  const favoriteKeys = useMemo(() => new Set(favorites.map((f) => f.key)), [favorites]);

  const videoHasSubtitles = useMemo(() => {
    const subKeys = subItems.map((i) => baseNameKey(i.name)).filter(Boolean);
    return (item: DriveFileItem) => {
      const vk = baseNameKey(item.name);
      return vk !== '' && subKeys.some((sk) => sk === vk || vk.startsWith(`${sk} `) || sk.startsWith(`${vk} `));
    };
  }, [subItems]);

  const visibleVideos = useMemo(
    () =>
      videos.filter((v) => {
        if (formatFilter !== 'all' && extOf(v.name) !== formatFilter) return false;
        if (subtitlesOnly && !videoHasSubtitles(v)) return false;
        if (favoritesOnly && !favoriteKeys.has(resolveItem(v).id)) return false;
        return true;
      }),
    [videos, formatFilter, subtitlesOnly, favoritesOnly, favoriteKeys, videoHasSubtitles],
  );

  const filterActive = formatFilter !== 'all' || subtitlesOnly || favoritesOnly;
  const loadedBytes = useMemo(
    () => videos.reduce((sum, v) => sum + (v.size ? Number(v.size) || 0 : 0), 0),
    [videos],
  );
  const loadedDuration = useMemo(
    () => videos.reduce((sum, v) => sum + (v.videoMediaMetadata?.durationMillis ? Number(v.videoMediaMetadata.durationMillis) / 1000 : 0), 0),
    [videos],
  );

  const playItem = (item: DriveFileItem) => {
    const file = toPlayable(item, currentId);
    addRecent(file);
    const siblings = visibleVideos.map((v) => toPlayable(v, currentId));
    onPlay(file, siblings, subItems.map((s) => toSidecar(s, apiKey)));
  };

  const playRandom = () => {
    if (!visibleVideos.length) return;
    playItem(visibleVideos[Math.floor(Math.random() * visibleVideos.length)]);
  };

  const scrollRecentRail = (dir: 1 | -1) => {
    recentRailRef.current?.scrollBy({ left: dir * 560, behavior: 'smooth' });
  };

  const openContinue = (file: PlayableFile) => {
    const basic = () => onPlay(file, [file], []);
    if (!hasCreds || !file.folderId) { basic(); return; }
    listFolder(apiKey, file.folderId, { pageSize: 100 })
      .then((r) => {
        const vids = r.files.filter((i) => !isFolderItem(i) && isVideoItem(i)).map((i) => toPlayable(i, file.folderId));
        const subs = r.files.filter((i) => !isFolderItem(i) && subtitleExtOf(i)).map((i) => toSidecar(i, apiKey));
        onPlay(file, vids.length ? vids : [file], subs);
      })
      .catch(basic);
  };

  const recentEntries = useMemo(
    () => recents.filter((r) => r.file.source === 'drive').slice(0, 10),
    [recents],
  );
  const atRoot = stack.length === 1 && !search;

  const openFolder = (item: DriveFileItem) => {
    const { id } = resolveItem(item);
    setStack((s) => [...s, { id, name: item.name }]);
    setSearchInput('');
    setSearch('');
  };

  return (
    <div className="mx-auto w-full max-w-[1500px] px-4 pb-24 pt-4 sm:px-6 md:pb-16">
      {hasCreds && (
        <section className="relative mb-4 overflow-hidden rounded-3xl bg-gradient-to-br from-rose-950/60 via-zinc-900 to-zinc-950 p-5 ring-1 ring-white/10 sm:p-6">
          <div aria-hidden className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-rose-600/20 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -bottom-28 left-1/3 h-56 w-56 rounded-full bg-amber-500/10 blur-3xl" />
          <div className="relative flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0 max-w-2xl">
              <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-rose-300">Google Drive library</p>
              <h1 className="mt-1 truncate text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                {prettyTitle(stack[stack.length - 1]?.name ?? 'Library')}
              </h1>
              <p className="mt-1.5 text-sm text-zinc-400">
                {videos.length} video{videos.length === 1 ? '' : 's'}
                <> · {folders.length} folder{folders.length === 1 ? '' : 's'}</>
                {subItems.length > 0 && <> · {subItems.length} subtitle{subItems.length === 1 ? '' : 's'}</>}
                {loadedBytes > 0 && <> · {formatBytes(loadedBytes)} loaded</>}
                {loadedDuration > 0 && <> · {formatDuration(loadedDuration)} of video</>}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={playRandom}
                disabled={!visibleVideos.length}
                className="flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-rose-950/40 transition hover:bg-rose-500 disabled:opacity-50"
              >
                <Shuffle className="h-4 w-4" /> Shuffle play
              </button>
              {recentEntries[0] && (
                <button
                  type="button"
                  onClick={() => openContinue(recentEntries[0].file)}
                  className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20"
                >
                  <History className="h-4 w-4" /> Continue latest
                </button>
              )}
            </div>
          </div>
        </section>
      )}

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
            ref={searchRef}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search this folder by name…"
            className="h-10 w-full rounded-full bg-zinc-900 pl-9 pr-8 text-sm text-zinc-100 ring-1 ring-white/10 outline-none placeholder:text-zinc-500 focus:ring-rose-500"
          />
          {!searchInput && <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400 lg:block">/</kbd>}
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
        <select
          value={sort}
          onChange={(e) => { const v = e.target.value as SortKey; setSort(v); setSettings({ librarySort: v }); }}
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
            onClick={() => { setView('grid'); setSettings({ libraryView: 'grid' }); }}
            className={cx('flex h-10 w-10 items-center justify-center transition', view === 'grid' ? 'bg-rose-600 text-white' : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800')}
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="List view"
            onClick={() => { setView('list'); setSettings({ libraryView: 'list' }); }}
            className={cx('flex h-10 w-10 items-center justify-center transition', view === 'list' ? 'bg-rose-600 text-white' : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800')}
          >
            <List className="h-4 w-4" />
          </button>
        </div>
      </div>

      {hasCreds && (
        <div className="ndp-scroll-x mt-3 flex items-center gap-2 overflow-x-auto pb-1" aria-label="Quick filters">
          {[
            { key: 'all', label: 'All formats' },
            { key: 'mkv', label: 'MKV' },
            { key: 'mp4', label: 'MP4' },
            { key: 'webm', label: 'WebM' },
            { key: 'mov', label: 'MOV' },
          ].map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={formatFilter === f.key}
              onClick={() => setFormatFilter(f.key)}
              className={cx(
                'shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold ring-1 transition',
                formatFilter === f.key ? 'bg-rose-600 text-white ring-rose-500' : 'bg-zinc-900 text-zinc-300 ring-white/10 hover:bg-zinc-800',
              )}
            >
              {f.label}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={subtitlesOnly}
            onClick={() => setSubtitlesOnly((v) => !v)}
            className={cx(
              'flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold ring-1 transition',
              subtitlesOnly ? 'bg-emerald-600 text-white ring-emerald-500' : 'bg-zinc-900 text-zinc-300 ring-white/10 hover:bg-zinc-800',
            )}
          >
            <Captions className="h-3.5 w-3.5" /> Subtitled
          </button>
          <button
            type="button"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={cx(
              'flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold ring-1 transition',
              favoritesOnly ? 'bg-amber-400 text-zinc-950 ring-amber-300' : 'bg-zinc-900 text-zinc-300 ring-white/10 hover:bg-zinc-800',
            )}
          >
            <Star className={cx('h-3.5 w-3.5', favoritesOnly && 'fill-current')} /> Favourites{favoriteKeys.size ? ` (${favoriteKeys.size})` : ''}
          </button>
          {filterActive && (
            <button
              type="button"
              onClick={() => { setFormatFilter('all'); setSubtitlesOnly(false); setFavoritesOnly(false); }}
              className="flex shrink-0 items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium text-zinc-400 transition hover:text-white"
            >
              <X className="h-3.5 w-3.5" /> Clear
            </button>
          )}
        </div>
      )}

      {!hasCreds && (
        <div className="mt-6 rounded-3xl bg-zinc-900 p-6 ring-1 ring-white/10 sm:p-8">
          <div className="flex items-start gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-rose-600 text-white">
              <KeyRound className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-white">Add your free Google Drive API key to start streaming</h2>
              <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-zinc-400">
                This player reads your shared Drive folder with the official Drive API and plays files through Google&apos;s own
                /preview player — Google transcodes on its servers, so even HEVC 10-bit MKV files play in any browser. Your key stays in this
                browser only.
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

      {hasCreds && error && (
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

            {atRoot && favorites.length > 0 && (
        <section className="mt-8">
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Star className="h-5 w-5 fill-amber-400 text-amber-400" /> Favourites
            <span className="text-xs font-medium text-zinc-500">{favorites.length} saved</span>
          </h2>
          <div className="ndp-scroll-x mt-3 flex gap-4 overflow-x-auto pb-2">
            {favorites.slice(0, 12).map((entry) => (
              <article key={entry.key} className="group relative w-52 shrink-0 sm:w-56">
                <button type="button" onClick={() => openContinue(entry.file)} className="block w-full text-left">
                  <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/10 transition group-hover:ring-amber-400/60">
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
                  </div>
                  <p className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100">{prettyTitle(entry.file.name)}</p>
                  <p className="text-xs text-zinc-500">
                    {[entry.file.durationSec ? formatDuration(entry.file.durationSec) : null,
                      entry.file.sizeBytes ? formatBytes(entry.file.sizeBytes) : null].filter(Boolean).join(' · ') || 'Favourite'}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => toggleFavorite(entry.file)}
                  aria-label={`Remove ${prettyTitle(entry.file.name)} from favourites`}
                  title="Remove from favourites"
                  className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-amber-400 text-zinc-950 shadow ring-1 ring-amber-200/70 transition hover:bg-amber-300"
                >
                  <Star className="h-3.5 w-3.5 fill-current" />
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

      {atRoot && recentEntries.length > 0 && (
        <section className="mt-8">
          <div className="flex items-center gap-2">
            <h2 className="flex flex-1 items-center gap-2 text-base font-bold text-white">
              <History className="h-5 w-5 text-rose-500" /> Recently opened
            </h2>
            <button type="button" aria-label="Scroll recently opened left" onClick={() => scrollRecentRail(-1)} className="hidden h-8 w-8 items-center justify-center rounded-full bg-white/5 text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10 sm:flex">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button type="button" aria-label="Scroll recently opened right" onClick={() => scrollRecentRail(1)} className="hidden h-8 w-8 items-center justify-center rounded-full bg-white/5 text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10 sm:flex">
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
          <div ref={recentRailRef} className="ndp-scroll-x mt-3 flex gap-4 overflow-x-auto scroll-smooth pb-2">
            {recentEntries.map((entry) => (
              <article key={entry.key} className="group relative w-56 shrink-0 sm:w-64">
                <button type="button" onClick={() => openContinue(entry.file)} className="block w-full text-left">
                  <div className="relative aspect-video overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/10 transition group-hover:ring-rose-500/60">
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
                    {favoriteKeys.has(entry.file.key) && (
                      <span className="absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-amber-400 text-zinc-950">
                        <Star className="h-3.5 w-3.5 fill-current" />
                      </span>
                    )}
                  </div>
                  <p className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100">{prettyTitle(entry.file.name)}</p>
                  <p className="text-xs text-zinc-500">
                    Opened {timeAgo(entry.openedAt)}
                    {[entry.file.durationSec ? formatDuration(entry.file.durationSec) : null,
                      entry.file.sizeBytes ? formatBytes(entry.file.sizeBytes) : null].filter(Boolean).length
                      ? ` · ${[entry.file.durationSec ? formatDuration(entry.file.durationSec) : null, entry.file.sizeBytes ? formatBytes(entry.file.sizeBytes) : null].filter(Boolean).join(' · ')}`
                      : ''}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => removeRecent(entry.key)}
                  aria-label={`Remove ${prettyTitle(entry.file.name)} from recently opened`}
                  title="Remove from recently opened"
                  className="absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-zinc-200 opacity-0 ring-1 ring-white/20 backdrop-blur transition hover:bg-black/85 hover:text-white group-hover:opacity-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </article>
            ))}
          </div>
        </section>
      )}

{hasCreds && !error && (
        <p className="mt-6 text-sm text-zinc-500">
          {filterActive ? `${visibleVideos.length} of ${videos.length} videos shown` : `${videos.length} video${videos.length === 1 ? '' : 's'}`}
          <> · {folders.length} folder{folders.length === 1 ? '' : 's'}</>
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
      ) : hasCreds && !error ? (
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
              {folders.map((f, i) => (
                <motion.div key={f.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.25 }}>
                  <FolderCard name={f.name} onOpen={() => openFolder(f)} />
                </motion.div>
              ))}
              {visibleVideos.length === 0 && filterActive && (
                <p className="col-span-full py-6 text-center text-sm text-zinc-500">
                  No videos match the current filters.{' '}
                  <button type="button" onClick={() => { setFormatFilter('all'); setSubtitlesOnly(false); setFavoritesOnly(false); }} className="font-semibold text-rose-300 underline hover:text-rose-200">
                    Clear filters
                  </button>
                </p>
              )}
              {visibleVideos.map((v, i) => {
                const pf = toPlayable(v, currentId);
                const rid = resolveItem(v).id;
                return (
                  <motion.div key={v.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min((i + folders.length) * 0.03, 0.45), duration: 0.25 }}>
                    <VideoCard
                      file={pf}
                      onPlay={() => playItem(v)}
                      isFavorite={favoriteKeys.has(rid)}
                      onToggleFavorite={(f) => toggleFavorite(f)}
                      hasSubtitles={videoHasSubtitles(v)}
                    />
                  </motion.div>
                );
              })}
            </motion.div>
          ) : (
            <div className="mt-4 divide-y divide-white/5 overflow-hidden rounded-2xl bg-zinc-900/60 ring-1 ring-white/10">
              {folders.map((f) => (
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
              {visibleVideos.length === 0 && filterActive && (
                <p className="px-4 py-8 text-center text-sm text-zinc-500">No videos match the current filters.</p>
              )}
              {visibleVideos.map((v) => {
                const pf = toPlayable(v, currentId);
                const rid = resolveItem(v).id;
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
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
                        <span>{[pf.durationSec ? formatDuration(pf.durationSec) : null, pf.sizeBytes ? formatBytes(pf.sizeBytes) : null, pf.width && pf.height ? `${pf.width}×${pf.height}` : null].filter(Boolean).join(' · ')}</span>
                        {videoHasSubtitles(v) && (
                          <span className="flex items-center gap-0.5 rounded bg-emerald-500/15 px-1 py-px text-[10px] font-bold text-emerald-300"><Captions className="h-3 w-3" /> CC</span>
                        )}
                        {favoriteKeys.has(rid) && (
                          <span className="flex items-center gap-0.5 rounded bg-amber-400/15 px-1 py-px text-[10px] font-bold text-amber-300"><Star className="h-3 w-3 fill-current" /> Favourite</span>
                        )}
                      </span>
                    </span>
                    <ChevronRight className="h-4 w-4 text-zinc-600" />
                  </button>
                );
              })}
            </div>
          )}

          {nextToken && (
            <div className="mt-8 flex flex-col items-center gap-3">
              <div ref={loadMoreRef} aria-hidden className="h-1 w-full" />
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
