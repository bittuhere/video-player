import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  AlertTriangle, Captions, ChevronLeft, ChevronRight, Film, FolderOpen, History, KeyRound,
  LayoutGrid, List, Play, RefreshCw, Shuffle, Sparkles, Star, X,
} from 'lucide-react';
import { useAppStore } from '../lib/store';
import type { DriveFileItem, SortKey } from '../lib/drive';
import {
  getFileMeta, isFolderItem, isVideoItem, listFolder, resolveItem, subtitleExtOf,
  toPlayable, toSidecar,
} from '../lib/drive';
import type { PlayableFile, SidecarSubtitle } from '../lib/types';
import { FolderCard, VideoCard, VideoRow } from './VideoCard';
import { baseNameKey } from '../lib/subtitles';
import { parseEpisodeIntent, rankItems } from '../lib/smartSearch';
import { cx, extOf, formatBytes, formatDuration, prettyTitle, timeAgo } from '../lib/utils';

interface LibraryProps {
  onPlay: (file: PlayableFile, siblings: PlayableFile[], sidecars: SidecarSubtitle[]) => void;
  onOpenSettings: () => void;
  /** Search text owned by the app bar; `tick` changes whenever it should be applied. */
  searchSignal?: { text: string; tick: number };
  /** Called when the library itself clears the search (folder nav, empty-state button). */
  onClearSearch?: () => void;
}

export default function Library({ onPlay, onOpenSettings, searchSignal, onClearSearch }: LibraryProps) {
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
  const [, setSearchInput] = useState(searchSignal?.text ?? '');

  useEffect(() => {
    const text = searchSignal?.text ?? '';
    setSearchInput(text);
    setSearch(text.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchSignal?.tick]);
  const [search, setSearch] = useState('');
  // Always A–Z, everywhere.
  const sort: SortKey = 'name';
  const [view, setView] = useState<'grid' | 'list'>(() => (settings.libraryView === 'list' ? 'list' : 'grid'));
  const [formatFilter, setFormatFilter] = useState<string>('all');
  const [subtitlesOnly, setSubtitlesOnly] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const recentRailRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const [itemFolderOf, setItemFolderOf] = useState<Record<string, string>>({});
  const [folderPaths, setFolderPaths] = useState<Record<string, Array<{ id: string; name: string }>>>({});
  const [closestOnly, setClosestOnly] = useState(false);
  const [seasonFilter, setSeasonFilter] = useState<number | 'all'>('all');
  const [reloadTick, setReloadTick] = useState(0);
  const loadSeq = useRef(0);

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
    if (search) {
      // Global smart search: crawl every subfolder from the root (bounded,
      // abort-aware), then rank client-side with fuzzy/season-episode scoring.
      void (async () => {
        const all: DriveFileItem[] = [];
        const folderOfMap: Record<string, string> = {};
        const paths: Record<string, Array<{ id: string; name: string }>> = {
          [rootId]: [{ id: rootId, name: stack[0]?.name ?? 'Library' }],
        };
        const queue: string[] = [rootId];
        const visited = new Set<string>();
        let foldersSeen = 0;
        while (queue.length > 0 && foldersSeen < 60 && all.length < 3000 && !ctrl.signal.aborted) {
          const fid = queue.shift() as string;
          if (visited.has(fid)) continue;
          visited.add(fid);
          foldersSeen += 1;
          let token: string | undefined;
          let pages = 0;
          do {
            const r = await listFolder(apiKey, fid, { sort: 'name', pageToken: token, signal: ctrl.signal });
            for (const f of r.files) {
              all.push(f);
              const rid = resolveItem(f).id;
              folderOfMap[rid] = fid;
              if (isFolderItem(f) && !visited.has(rid)) {
                if (!paths[rid]) paths[rid] = [...(paths[fid] ?? []), { id: rid, name: f.name }];
                queue.push(rid);
              }
            }
            token = r.nextPageToken;
            pages += 1;
          } while (token && pages < 5 && !ctrl.signal.aborted);
        }
        if (loadSeq.current !== seq) return;
        const ranked = rankItems(search, all, (i) => i.name);
        let shown = ranked;
        let closest = false;
        if (ranked.length === 0) {
          shown = rankItems(search, all, (i) => i.name, 0).slice(0, 3);
          closest = shown.length > 0;
        }
        setItems(shown.map((x) => x.item));
        setItemFolderOf(folderOfMap);
        setFolderPaths(paths);
        setClosestOnly(closest);
        setNextToken(undefined);
        setLoading(false);
      })().catch((e: unknown) => {
        if (ctrl.signal.aborted || loadSeq.current !== seq) return;
        setError(e instanceof Error ? e.message : String(e));
        setLoading(false);
      });
      return () => ctrl.abort();
    }
    listFolder(apiKey, currentId, { sort, signal: ctrl.signal })
      .then((r) => {
        if (loadSeq.current !== seq) return;
        setItems(r.files);
        setItemFolderOf({});
        setClosestOnly(false);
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

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, [currentId]);

  // Changing folder/search/sort clears the quick filters.
  useEffect(() => {
    setFormatFilter('all');
    setSubtitlesOnly(false);
    setFavoritesOnly(false);
    setSeasonFilter('all');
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

  const displayedVideos = useMemo(
    () => (seasonFilter === 'all' ? visibleVideos : visibleVideos.filter((v) => parseEpisodeIntent(v.name).season === seasonFilter)),
    [visibleVideos, seasonFilter],
  );

  const searchSeasons = useMemo(() => {
    if (!search) return [] as number[];
    const set = new Set<number>();
    for (const v of visibleVideos) {
      const sn = parseEpisodeIntent(v.name).season;
      if (sn !== undefined) set.add(sn);
    }
    return [...set].sort((a, b) => a - b);
  }, [search, visibleVideos]);

  const queryIntent = useMemo(() => parseEpisodeIntent(search), [search]);

  const folderOf = (item: DriveFileItem): string => itemFolderOf[resolveItem(item).id] ?? currentId;

  const playItem = (item: DriveFileItem) => {
    const fid = folderOf(item);
    const file = toPlayable(item, fid);
    addRecent(file);
    const siblings = displayedVideos
      .filter((v) => folderOf(v) === fid)
      .sort((a, b) => prettyTitle(a.name).localeCompare(prettyTitle(b.name)))
      .map((v) => toPlayable(v, fid));
    onPlay(file, siblings.length ? siblings : [file], subItems.filter((s2) => folderOf(s2) === fid).map((s2) => toSidecar(s2, apiKey)));
  };

  const playRandom = () => {
    if (!displayedVideos.length) return;
    playItem(displayedVideos[Math.floor(Math.random() * displayedVideos.length)]);
  };

  const scrollRecentRail = (dir: 1 | -1) => {
    recentRailRef.current?.scrollBy({ left: dir * 560, behavior: 'smooth' });
  };

  const openContinue = (file: PlayableFile) => {
    const basic = () => onPlay(file, [file], []);
    if (!hasCreds || !file.folderId) { basic(); return; }
    listFolder(apiKey, file.folderId, { pageSize: 100, sort: 'name' })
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
  const sortedFavorites = useMemo(
    () => [...favorites].sort((a, b) => prettyTitle(a.file.name).localeCompare(prettyTitle(b.file.name))),
    [favorites],
  );
  const atRoot = stack.length === 1 && !search;

  const openFolder = (item: DriveFileItem) => {
    const { id } = resolveItem(item);
    if (folderPaths[id]) setStack(folderPaths[id]);
    else setStack((s) => [...s, { id, name: item.name }]);
    setSearchInput('');
    setSearch('');
    onClearSearch?.();
  };

  return (
    <div className="w-full px-4 pb-24 pt-4 sm:px-6 md:pb-16">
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
        <div className="flex overflow-hidden rounded-full ring-1 ring-white/10">
          <button
            type="button"
            aria-label="Grid view"
            onClick={() => { setView('grid'); setSettings({ libraryView: 'grid' }); }}
            className={cx('flex h-9 w-10 items-center justify-center transition', view === 'grid' ? 'bg-white text-black' : 'bg-white/10 text-zinc-200 hover:bg-white/20')}
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label="List view"
            onClick={() => { setView('list'); setSettings({ libraryView: 'list' }); }}
            className={cx('flex h-9 w-10 items-center justify-center transition', view === 'list' ? 'bg-white text-black' : 'bg-white/10 text-zinc-200 hover:bg-white/20')}
          >
            <List className="h-4 w-4" />
          </button>
        </div>
        <button
          type="button"
          onClick={playRandom}
          disabled={!displayedVideos.length}
          className="ml-auto flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-medium text-zinc-100 transition hover:bg-white/20 disabled:opacity-50"
        >
          <Shuffle className="h-4 w-4" /> Shuffle play
        </button>
      </div>

      {hasCreds && (
        <div className="ndp-scroll-x sticky top-14 z-20 -mx-4 flex items-center gap-2 overflow-x-auto bg-[#0f0f0f]/95 px-4 py-3 backdrop-blur sm:-mx-6 sm:px-6" aria-label="Quick filters">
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
                'shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition',
                formatFilter === f.key ? 'bg-white text-black' : 'bg-white/10 text-zinc-100 hover:bg-white/20',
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
              'flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition',
              subtitlesOnly ? 'bg-white text-black' : 'bg-white/10 text-zinc-100 hover:bg-white/20',
            )}
          >
            <Captions className="h-3.5 w-3.5" /> Subtitled
          </button>
          <button
            type="button"
            aria-pressed={favoritesOnly}
            onClick={() => setFavoritesOnly((v) => !v)}
            className={cx(
              'flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition',
              favoritesOnly ? 'bg-white text-black' : 'bg-white/10 text-zinc-100 hover:bg-white/20',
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
            {sortedFavorites.slice(0, 12).map((entry) => (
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

      {hasCreds && !error && search && searchSeasons.length >= 2 && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-sm font-semibold text-white">
            <Sparkles className="h-4 w-4 text-rose-400" />
            {queryIntent.episode !== undefined && queryIntent.season === undefined
              ? `Episode ${queryIntent.episode} exists in multiple seasons — which season?`
              : 'Which season?'}
          </span>
          <button
            type="button"
            aria-pressed={seasonFilter === 'all'}
            onClick={() => setSeasonFilter('all')}
            className={cx('shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition', seasonFilter === 'all' ? 'bg-white text-black' : 'bg-white/10 text-zinc-100 hover:bg-white/20')}
          >
            All seasons
          </button>
          {searchSeasons.map((sn) => (
            <button
              key={sn}
              type="button"
              aria-pressed={seasonFilter === sn}
              onClick={() => setSeasonFilter(sn)}
              className={cx('shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition', seasonFilter === sn ? 'bg-white text-black' : 'bg-white/10 text-zinc-100 hover:bg-white/20')}
            >
              Season {sn}
            </button>
          ))}
        </div>
      )}
      {hasCreds && !error && search && closestOnly && (
        <p className="mt-5 rounded-xl bg-amber-400/10 px-4 py-3 text-sm text-amber-200 ring-1 ring-amber-400/30">
          No exact matches for “{search}” — showing the closest matches instead.
        </p>
      )}

{hasCreds && !error && (
        <p className="mt-6 text-sm text-zinc-500">
          {(filterActive || seasonFilter !== 'all') ? `${displayedVideos.length} of ${videos.length} videos shown` : `${videos.length} video${videos.length === 1 ? '' : 's'}`}
          <> · {folders.length} folder{folders.length === 1 ? '' : 's'}</>
          {subItems.length > 0 && <> · {subItems.length} subtitle{subItems.length === 1 ? '' : 's'}</>}
          {nextToken && <> · more available below</>}
        </p>
      )}

      {loading ? (
        <div className="mt-4 grid grid-cols-1 gap-x-4 gap-y-10 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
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
                <button type="button" onClick={() => { setSearchInput(''); setSearch(''); onClearSearch?.(); }} className="rounded-full bg-white/10 px-4 py-2 text-sm font-medium text-white ring-1 ring-white/15 hover:bg-white/20">
                  Clear search
                </button>
              )}
            </div>
          ) : view === 'grid' ? (
            <motion.div layout className="mt-4 grid grid-cols-1 gap-x-4 gap-y-10 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {folders.map((f, i) => (
                <motion.div key={f.id} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i * 0.03, 0.3), duration: 0.25 }}>
                  <FolderCard name={f.name} onOpen={() => openFolder(f)} />
                </motion.div>
              ))}
              {displayedVideos.length === 0 && (filterActive || seasonFilter !== 'all') && (
                <p className="col-span-full py-6 text-center text-sm text-zinc-500">
                  No videos match the current filters.{' '}
                  <button type="button" onClick={() => { setFormatFilter('all'); setSubtitlesOnly(false); setFavoritesOnly(false); }} className="font-semibold text-rose-300 underline hover:text-rose-200">
                    Clear filters
                  </button>
                </p>
              )}
              {displayedVideos.map((v, i) => {
                const pf = toPlayable(v, folderOf(v));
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
            <div className="mt-4 flex max-w-5xl flex-col gap-5">
              {folders.map((f) => (
                <button key={f.id} type="button" onClick={() => openFolder(f)} className="group flex w-full items-center gap-4 text-left">
                  <span className="relative flex aspect-video w-[160px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/5 transition group-hover:ring-white/20 sm:w-[300px]">
                    <FolderOpen className="h-10 w-10 text-amber-400" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-base font-medium text-zinc-100 sm:text-lg">{f.name}</span>
                    <span className="text-xs text-zinc-400">Folder</span>
                  </span>
                </button>
              ))}
              {displayedVideos.length === 0 && (filterActive || seasonFilter !== 'all') && (
                <p className="py-8 text-center text-sm text-zinc-500">No videos match the current filters.</p>
              )}
              {displayedVideos.map((v) => {
                const pf = toPlayable(v, folderOf(v));
                const rid = resolveItem(v).id;
                return (
                  <VideoRow
                    key={v.id}
                    file={pf}
                    onPlay={() => playItem(v)}
                    isFavorite={favoriteKeys.has(rid)}
                    onToggleFavorite={(f) => toggleFavorite(f)}
                    hasSubtitles={videoHasSubtitles(v)}
                  />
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
                className="h-10 rounded-full bg-white px-5 text-sm font-medium text-black transition hover:bg-zinc-200 disabled:opacity-60"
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
