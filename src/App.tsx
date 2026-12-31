import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity, Film, History, Home, Menu, Play, Search, Settings as SettingsIcon, Shuffle, Star, Trash2, X,
} from 'lucide-react';
import Library from './components/Library';
import PlayerPage from './components/PlayerPage';
import SettingsModal from './components/SettingsModal';
import { VideoCard } from './components/VideoCard';
import { useAppStore } from './lib/store';
import {
  isFolderItem, isVideoItem, listFolder, subtitleExtOf, toPlayable, toSidecar,
} from './lib/drive';
import type { PlayableFile, SidecarSubtitle } from './lib/types';
import { cx, formatDuration, isLocalHost, prettyTitle, timeAgo } from './lib/utils';

type ViewKind = 'library' | 'favourites' | 'history';
type View =
  | { kind: ViewKind }
  | { kind: 'player'; file: PlayableFile; siblings: PlayableFile[]; sidecars: SidecarSubtitle[] };

/** Open `?id=<driveId>&name=<file name>` directly in the player (shareable app links). */
function initialView(): View {
  try {
    const params = new URLSearchParams(window.location.search);
    const id = params.get('id')?.trim();
    if (id) {
      const name = params.get('name')?.trim() || 'Shared video';
      const file: PlayableFile = {
        key: id,
        source: 'drive',
        driveId: id,
        name,
        thumbnail: `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w640`,
        webViewLink: `https://drive.google.com/file/d/${id}/view`,
      };
      return { kind: 'player', file, siblings: [file], sidecars: [] };
    }
  } catch { /* no window / malformed URL */ }
  return { kind: 'library' };
}

function syncPlayerUrl(file: PlayableFile | null) {
  try {
    const url = file && file.source === 'drive' && file.driveId
      ? `?id=${encodeURIComponent(file.driveId)}&name=${encodeURIComponent(file.name)}`
      : window.location.pathname;
    window.history.replaceState(window.history.state, '', url);
  } catch { /* non-fatal */ }
}

function Logo({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex shrink-0 items-center gap-1.5 rounded-lg px-1 py-1" aria-label="StreamDrive Preview home">
      <span className="flex h-7 w-10 items-center justify-center rounded-[9px] bg-red-600 shadow-md shadow-red-950/50">
        <Play className="ml-0.5 h-4 w-4 fill-current text-white" />
      </span>
      <span className="text-[17px] font-bold tracking-tighter text-white">
        StreamDrive<sup className="ml-1 align-super text-[9px] font-medium tracking-normal text-zinc-400">PREVIEW</sup>
      </span>
    </button>
  );
}

function FavouritesView({ onPlay, onBrowse }: { onPlay: (f: PlayableFile, sibs: PlayableFile[]) => void; onBrowse: () => void }) {
  const favorites = useAppStore((s) => s.favorites);
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const files = favorites
    .filter((f) => f.file.source === 'drive')
    .map((f) => f.file)
    .sort((a, b) => prettyTitle(a.name).localeCompare(prettyTitle(b.name)));
  return (
    <div className="w-full px-4 pb-24 pt-6 sm:px-6 md:pb-16">
      <h1 className="text-2xl font-bold text-white">Favourites</h1>
      <p className="mt-1 text-sm text-zinc-400">{files.length} saved video{files.length === 1 ? '' : 's'}</p>
      {files.length === 0 ? (
        <div className="mt-20 flex flex-col items-center gap-4 text-center">
          <span className="flex h-20 w-20 items-center justify-center rounded-full bg-white/10">
            <Star className="h-9 w-9 text-zinc-400" />
          </span>
          <p className="max-w-sm text-sm leading-relaxed text-zinc-400">
            Tap the star on any video to save it here for quick access.
          </p>
          <button type="button" onClick={onBrowse} className="h-10 rounded-full bg-white px-5 text-sm font-medium text-black transition hover:bg-zinc-200">
            Browse videos
          </button>
        </div>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-x-4 gap-y-10 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {files.map((f) => (
            <VideoCard
              key={f.key}
              file={f}
              onPlay={() => onPlay(f, files)}
              isFavorite
              onToggleFavorite={(file) => toggleFavorite(file)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function HistoryView({ onOpenFile, onBrowse }: { onOpenFile: (f: PlayableFile) => void; onBrowse: () => void }) {
  const recents = useAppStore((s) => s.recents);
  const removeRecent = useAppStore((s) => s.removeRecent);
  const clearRecents = useAppStore((s) => s.clearRecents);
  const [confirmClear, setConfirmClear] = useState(false);
  const entries = recents.filter((r) => r.file.source === 'drive');
  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-24 pt-6 sm:px-6 md:pb-16">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1">
          <h1 className="text-2xl font-bold text-white">Watch history</h1>
          <p className="mt-1 text-sm text-zinc-400">{entries.length} video{entries.length === 1 ? '' : 's'} opened recently</p>
        </div>
        {entries.length > 0 && (
          confirmClear ? (
            <span className="flex items-center gap-2">
              <button type="button" onClick={() => { clearRecents(); setConfirmClear(false); }} className="h-9 rounded-full bg-red-600 px-4 text-sm font-medium text-white hover:bg-red-500">
                Confirm clear
              </button>
              <button type="button" onClick={() => setConfirmClear(false)} className="h-9 rounded-full bg-white/10 px-4 text-sm font-medium text-white hover:bg-white/20">Cancel</button>
            </span>
          ) : (
            <button type="button" onClick={() => setConfirmClear(true)} className="flex h-9 items-center gap-1.5 rounded-full bg-white/10 px-4 text-sm font-medium text-white transition hover:bg-white/20">
              <Trash2 className="h-4 w-4" /> Clear history
            </button>
          )
        )}
      </div>

      {entries.length === 0 ? (
        <div className="mt-20 flex flex-col items-center gap-4 text-center">
          <span className="flex h-20 w-20 items-center justify-center rounded-full bg-white/10">
            <History className="h-9 w-9 text-zinc-400" />
          </span>
          <p className="max-w-sm text-sm leading-relaxed text-zinc-400">Videos you open will show up here.</p>
          <button type="button" onClick={onBrowse} className="h-10 rounded-full bg-white px-5 text-sm font-medium text-black transition hover:bg-zinc-200">
            Browse videos
          </button>
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-5">
          {entries.map((entry) => {
            const f = entry.file;
            return (
              <article key={entry.key} className="group relative flex w-full gap-4">
                <button
                  type="button"
                  onClick={() => onOpenFile(f)}
                  aria-label={`Play ${prettyTitle(f.name)}`}
                  className="relative aspect-video w-[180px] shrink-0 overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/5 transition hover:ring-white/20 sm:w-[300px]"
                >
                  {f.thumbnail ? (
                    <img src={f.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" />
                  ) : (
                    <span className="flex h-full w-full items-center justify-center"><Film className="h-10 w-10 text-zinc-700" /></span>
                  )}
                  {f.durationSec ? (
                    <span className="absolute bottom-1.5 right-1.5 rounded bg-black/85 px-1.5 py-0.5 text-xs font-medium text-white">{formatDuration(f.durationSec)}</span>
                  ) : null}
                </button>
                <div className="min-w-0 flex-1 py-0.5 pr-8">
                  <button type="button" onClick={() => onOpenFile(f)} className="block w-full text-left">
                    <p className="line-clamp-2 text-base font-medium leading-snug text-zinc-100 sm:text-lg" title={f.name}>{prettyTitle(f.name)}</p>
                  </button>
                  <p className="mt-1 text-xs text-zinc-400">Opened {timeAgo(entry.openedAt)}</p>
                </div>
                <button
                  type="button"
                  onClick={() => removeRecent(entry.key)}
                  aria-label={`Remove ${prettyTitle(f.name)} from history`}
                  title="Remove from history"
                  className="absolute right-0 top-1 flex h-8 w-8 items-center justify-center rounded-full text-zinc-400 opacity-0 transition hover:bg-white/10 hover:text-white group-hover:opacity-100"
                >
                  <X className="h-4.5 w-4.5" />
                </button>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const settings = useAppStore((s) => s.settings);
  const recents = useAppStore((s) => s.recents);
  const favorites = useAppStore((s) => s.favorites);
  const [view, setView] = useState<View>(initialView);
  const [returnTo, setReturnTo] = useState<ViewKind>('library');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'connection' | 'playback' | 'diagnostics' | undefined>(undefined);
  const [guideOpen, setGuideOpen] = useState(true);
  const [searchText, setSearchText] = useState('');
  const [searchTick, setSearchTick] = useState(0);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const mobileSearchRef = useRef<HTMLInputElement>(null);

  const connected = Boolean(settings.apiKey || settings.proxyUrl);
  // Settings (key entry points) only appear on local/dev hosts; on public
  // hosting the key is baked in at build time, so the buttons are removed.
  const showSettings = isLocalHost();

  const openSettings = (section?: 'connection' | 'diagnostics') => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  const openPlayer = (file: PlayableFile, siblings: PlayableFile[], sidecars: SidecarSubtitle[], from: ViewKind) => {
    setReturnTo(from);
    syncPlayerUrl(file);
    setView({ kind: 'player', file, siblings, sidecars });
  };

  const openFromHistory = (file: PlayableFile) => {
    const basic = () => openPlayer(file, [file], [], 'history');
    if (!file.folderId || !connected) { basic(); return; }
    listFolder(settings.apiKey, file.folderId, { pageSize: 100, sort: 'name' })
      .then((r) => {
        const vids = r.files.filter((i) => !isFolderItem(i) && isVideoItem(i)).map((i) => toPlayable(i, file.folderId));
        const subs = r.files.filter((i) => !isFolderItem(i) && subtitleExtOf(i)).map((i) => toSidecar(i, settings.apiKey));
        openPlayer(file, vids.length ? vids : [file], subs, 'history');
      })
      .catch(basic);
  };

  const goTo = (kind: ViewKind, keepSearch = false) => {
    if (kind === 'library' && !keepSearch) {
      setSearchText('');
      setSearchTick((n) => n + 1);
    }
    syncPlayerUrl(null);
    setView({ kind });
  };

  const playRandomFromPool = () => {
    const byKey = new Map<string, PlayableFile>();
    for (const f of favorites) if (f.file.source === 'drive') byKey.set(f.key, f.file);
    for (const r of recents) if (r.file.source === 'drive') byKey.set(r.key, r.file);
    const pool = [...byKey.values()];
    if (!pool.length) { goTo('library'); return; }
    const pick = pool[Math.floor(Math.random() * pool.length)];
    openPlayer(pick, pool, [], 'library');
  };

  // Search is applied only on submit (Search button / Enter) — see submitSearch.

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setSearchTick((n) => n + 1);
    setMobileSearchOpen(false);
    goTo('library', true);
  };

  // "/" focuses the app-bar search (unless already typing).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      e.preventDefault();
      if (window.innerWidth >= 640) {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else {
        setMobileSearchOpen(true);
        setTimeout(() => mobileSearchRef.current?.focus(), 60);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Scroll behaviour: top on new views/files, restore library scroll after the player.
  const prevViewKindRef = useRef<View['kind']>(view.kind);
  const libraryScrollRef = useRef(0);
  useEffect(() => {
    const prev = prevViewKindRef.current;
    if (prev === 'library' && view.kind !== 'library') libraryScrollRef.current = window.scrollY;
    if (view.kind === 'library' && prev === 'player') {
      const y = libraryScrollRef.current;
      requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'instant' as ScrollBehavior }));
    } else if (prev !== view.kind || (view.kind === 'player' && prev === 'player')) {
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    }
    prevViewKindRef.current = view.kind;
    document.title = view.kind === 'player'
      ? `${prettyTitle(view.file.name)} · StreamDrive Preview`
      : view.kind === 'favourites'
        ? 'Favourites · StreamDrive Preview'
        : view.kind === 'history'
          ? 'Watch history · StreamDrive Preview'
          : 'StreamDrive Preview — Google Drive /preview Player';
  }, [view]);

  const activeKind: ViewKind = view.kind === 'player' ? returnTo : view.kind;

  const guideItem = (kind: ViewKind, label: string, Icon: typeof Home) => (
    <button
      type="button"
      onClick={() => goTo(kind)}
      aria-current={activeKind === kind ? 'page' : undefined}
      className={cx(
        'flex h-10 items-center gap-6 rounded-lg px-3 text-sm transition',
        activeKind === kind ? 'bg-white/10 font-medium text-white' : 'text-zinc-200 hover:bg-white/10',
      )}
    >
      <Icon className="h-5 w-5 shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );

  const miniItem = (kind: ViewKind, label: string, Icon: typeof Home) => (
    <button
      type="button"
      onClick={() => goTo(kind)}
      aria-current={activeKind === kind ? 'page' : undefined}
      aria-label={label}
      className={cx(
        'flex flex-col items-center gap-1.5 rounded-lg py-4 text-[10px] transition',
        activeKind === kind ? 'font-medium text-white' : 'text-zinc-300 hover:bg-white/10',
      )}
    >
      <Icon className="h-5 w-5 shrink-0" />
      <span>{label}</span>
    </button>
  );

  const searchField = (inputRef: React.RefObject<HTMLInputElement | null>, autoFocus = false) => (
    <div className="flex w-full max-w-[640px]">
      <div className="relative flex-1">
        <input
          ref={inputRef}
          autoFocus={autoFocus}
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Search"
          aria-label="Search videos"
          className="h-10 w-full rounded-l-full border border-zinc-700 bg-[#121212] pl-4 pr-10 text-[15px] text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-blue-500"
        />
        {searchText && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => { setSearchText(''); setSearchTick((n) => n + 1); }}
            className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-zinc-400 transition hover:bg-white/10 hover:text-white"
          >
            <X className="h-4.5 w-4.5" />
          </button>
        )}
      </div>
      <button
        type="submit"
        aria-label="Search"
        className="flex h-10 w-16 shrink-0 items-center justify-center rounded-r-full border border-l-0 border-zinc-700 bg-zinc-800 text-zinc-100 transition hover:bg-zinc-700"
      >
        <Search className="h-5 w-5" />
      </button>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#0f0f0f] text-zinc-100">
      {/* App bar */}
      <header className="sticky top-0 z-40 flex h-14 items-center gap-1 bg-[#0f0f0f]/95 px-2 backdrop-blur sm:gap-2 sm:px-4">
        <button
          type="button"
          aria-label={guideOpen ? 'Collapse guide' : 'Expand guide'}
          onClick={() => setGuideOpen((v) => !v)}
          className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-200 transition hover:bg-white/10 md:flex"
        >
          <Menu className="h-5 w-5" />
        </button>
        <Logo onClick={() => goTo('library')} />

        <form onSubmit={submitSearch} className="hidden flex-1 justify-center px-4 sm:flex" role="search">
          {searchField(searchInputRef)}
        </form>

        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          <button
            type="button"
            aria-label="Search"
            onClick={() => { setMobileSearchOpen((v) => !v); setTimeout(() => mobileSearchRef.current?.focus(), 60); }}
            className="flex h-10 w-10 items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/10 sm:hidden"
          >
            <Search className="h-5 w-5" />
          </button>
          {showSettings && (
            <>
              <button
            type="button"
            aria-label="Browser codec diagnostics"
            title="Codec diagnostics"
            onClick={() => openSettings('diagnostics')}
            className="hidden h-10 w-10 items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/10 md:flex"
          >
            <Activity className="h-5 w-5" />
          </button>
            </>
          )}
          
          {showSettings && (
            <button
              type="button"
              aria-label="Settings"
              onClick={() => openSettings()}
              className="flex h-10 w-10 items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/10"
            >
              <SettingsIcon className="h-5 w-5" />
            </button>
          )}
          {showSettings && (
            <>
              <button
            type="button"
            aria-label="Connection settings"
            title={connected ? 'Drive API connected — open settings' : 'No API key yet — open settings'}
            onClick={() => openSettings('connection')}
            className="relative ml-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-rose-500 to-rose-800 text-sm font-bold text-white ring-1 ring-white/10"
          >
            S
            <span className={cx('absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[#0f0f0f]', connected ? 'bg-emerald-400' : 'bg-amber-400')} />
          </button>
            </>
          )}
          
        </div>
      </header>

      {/* Mobile search row */}
      {mobileSearchOpen && (
        <form onSubmit={submitSearch} role="search" className="sticky top-14 z-40 border-b border-white/10 bg-[#0f0f0f] px-3 pb-3 sm:hidden">
          {searchField(mobileSearchRef, true)}
        </form>
      )}

      <div className="flex">
        {/* Expanded guide (desktop) */}
        {guideOpen && (
          <aside className="sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-60 shrink-0 flex-col gap-1 overflow-y-auto px-3 py-3 lg:flex">
            {guideItem('library', 'Home', Home)}
            {guideItem('favourites', 'Favourites', Star)}
            {guideItem('history', 'History', History)}
            <div className="mx-0 my-3 border-t border-white/10" />
            {showSettings && (
              <>
                <button type="button" onClick={() => openSettings()} className="flex h-10 items-center gap-6 rounded-lg px-3 text-sm text-zinc-200 transition hover:bg-white/10">
                  <SettingsIcon className="h-5 w-5 shrink-0" /> Settings
                </button>
                <button type="button" onClick={() => openSettings('diagnostics')} className="flex h-10 items-center gap-6 rounded-lg px-3 text-sm text-zinc-200 transition hover:bg-white/10">
                  <Activity className="h-5 w-5 shrink-0" /> Diagnostics
                </button>
              </>
            )}
            <div className="flex-1" />
            {showSettings && (
              <>
                <button
              type="button"
              onClick={() => openSettings('connection')}
              className="flex items-center gap-2.5 rounded-xl bg-white/5 px-3 py-2.5 text-left ring-1 ring-white/10 transition hover:bg-white/10"
              title="Connection settings"
            >
              <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', connected ? 'bg-emerald-400' : 'bg-amber-400')} />
              <span className="min-w-0">
                <span className="block truncate text-xs font-semibold text-zinc-100">
                  {connected ? 'Drive API connected' : 'No API key yet'}
                </span>
                <span className="block truncate text-[11px] text-zinc-500">
                  {connected ? 'Tap to change key / folder' : 'Tap to add your free key'}
                </span>
              </span>
            </button>
              </>
            )}
            
            <p className="px-2 pt-3 text-[11px] leading-relaxed text-zinc-600">
              Playback by Google Drive preview — plays virtually any format.
            </p>
          </aside>
        )}

        {/* Mini guide (tablet / collapsed) */}
        <aside className={cx('sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-[76px] shrink-0 flex-col gap-1 overflow-y-auto px-1 py-2 md:flex', guideOpen && 'lg:hidden')}>
          {miniItem('library', 'Home', Home)}
          {miniItem('favourites', 'Favourites', Star)}
          {miniItem('history', 'History', History)}
          {showSettings && (
            <>
              <button
            type="button"
            aria-label="Settings"
            onClick={() => openSettings()}
            className="flex flex-col items-center gap-1.5 rounded-lg py-4 text-[10px] text-zinc-300 transition hover:bg-white/10"
          >
            <SettingsIcon className="h-5 w-5 shrink-0" /> Settings
          </button>
            </>
          )}
          
        </aside>

        {/* Main */}
        <div className="min-w-0 flex-1">
          <div className={view.kind === 'library' ? undefined : 'hidden'}>
            <Library
              key={settings.folderId}
              onPlay={(f, sibs, subs) => openPlayer(f, sibs, subs, 'library')}
              onOpenSettings={() => openSettings('connection')}
              searchSignal={{ text: searchText, tick: searchTick }}
              onClearSearch={() => { setSearchText(''); setSearchTick((n) => n + 1); }}
            />
          </div>
          <AnimatePresence mode="wait">
            <motion.main
              key={view.kind === 'player' ? `player-${view.file.key}` : view.kind}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.18 }}
            >
              {view.kind === 'favourites' && (
                <FavouritesView
                  onPlay={(f, sibs) => openPlayer(f, sibs, [], 'favourites')}
                  onBrowse={() => goTo('library')}
                />
              )}
              {view.kind === 'history' && (
                <HistoryView onOpenFile={openFromHistory} onBrowse={() => goTo('library')} />
              )}
              {view.kind === 'player' && (
                <PlayerPage
                  file={view.file}
                  siblings={view.siblings}
                  sidecars={view.sidecars}
                  onBack={() => goTo(returnTo)}
                  onPlayFile={(f) => {
                    syncPlayerUrl(f);
                    setView((v) => (v.kind === 'player' ? { ...v, file: f } : v));
                  }}
                  onOpenDiagnostics={() => openSettings('diagnostics')}
                />
              )}
            </motion.main>
          </AnimatePresence>
        </div>
      </div>

      {/* Mobile bottom nav */}
      <nav className={cx('fixed inset-x-0 bottom-0 z-40 grid border-t border-white/10 bg-[#0f0f0f]/95 backdrop-blur md:hidden', showSettings ? 'grid-cols-5' : 'grid-cols-4')}>
        <button type="button" onClick={() => goTo('library')} aria-current={activeKind === 'library' ? 'page' : undefined} className={cx('flex flex-col items-center gap-0.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[10px] font-medium', activeKind === 'library' ? 'text-white' : 'text-zinc-400')}>
          <Home className="h-5 w-5" /> Home
        </button>
        <button type="button" onClick={() => goTo('favourites')} aria-current={activeKind === 'favourites' ? 'page' : undefined} className={cx('flex flex-col items-center gap-0.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[10px] font-medium', activeKind === 'favourites' ? 'text-white' : 'text-zinc-400')}>
          <Star className="h-5 w-5" /> Favourites
        </button>
        <button type="button" onClick={playRandomFromPool} aria-label="Shuffle play" className="flex flex-col items-center gap-0.5 py-1 text-[10px] font-medium text-zinc-300">
          <span className="flex h-10 w-10 -translate-y-2 items-center justify-center rounded-full bg-white text-black shadow-lg ring-4 ring-[#0f0f0f]">
            <Shuffle className="h-5 w-5" />
          </span>
          <span className="-mt-2">Shuffle</span>
        </button>
        <button type="button" onClick={() => goTo('history')} aria-current={activeKind === 'history' ? 'page' : undefined} className={cx('flex flex-col items-center gap-0.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[10px] font-medium', activeKind === 'history' ? 'text-white' : 'text-zinc-400')}>
          <History className="h-5 w-5" /> History
        </button>
        {showSettings && (
          <>
            <button type="button" onClick={() => openSettings()} className="flex flex-col items-center gap-0.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[10px] font-medium text-zinc-400">
          <SettingsIcon className="h-5 w-5" /> Settings
        </button>
          </>
        )}
        
      </nav>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} initialSection={settingsSection} />
    </div>
  );
}
