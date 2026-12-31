import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { FolderOpen, History, MonitorPlay, Play, Settings as SettingsIcon, Sparkles } from 'lucide-react';
import Library from './components/Library';
import PlayerPage from './components/PlayerPage';
import SettingsModal from './components/SettingsModal';
import { VideoCard } from './components/VideoCard';
import { useAppStore } from './lib/store';
import { DEMO_VIDEOS } from './lib/demoData';
import type { PlayableFile, SidecarSubtitle } from './lib/types';
import { cx, prettyTitle, timeAgo } from './lib/utils';

type View =
  | { kind: 'library' }
  | { kind: 'demo' }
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

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-rose-500 to-rose-700 text-white shadow-lg shadow-rose-600/30 ring-1 ring-white/20">
        <Play className="ml-0.5 h-5 w-5 fill-current" />
      </span>
      <div className="leading-tight">
        <p className="text-base font-extrabold tracking-tight text-white">StreamDrive</p>
        <p className="hidden text-[11px] text-zinc-500 lg:block">Google Drive preview player</p>
      </div>
    </div>
  );
}

function DemoLibrary({ onPlay }: { onPlay: (f: PlayableFile) => void }) {
  const recents = useAppStore((s) => s.recents);
  const demoEntries = useMemo(
    () => recents.filter((e) => e.file.source === 'demo'),
    [recents],
  );
  return (
    <div className="mx-auto w-full max-w-[1500px] px-4 pb-24 pt-6 sm:px-6 md:pb-16">
      <h1 className="flex items-center gap-2 text-xl font-bold text-white">
        <MonitorPlay className="h-6 w-6 text-rose-500" /> Demo library
      </h1>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-zinc-400">
        Public-domain sample streams (Google&apos;s GCS sample bucket) so you can test the player instantly. Demo files play in the built-in native player; your own Drive files play through Google&apos;s /preview player. Connect your Drive API key in Settings to use your own folder.
      </p>

      {demoEntries.length > 0 && (
        <section className="mt-8">
          <h2 className="flex items-center gap-2 text-base font-bold text-white"><History className="h-5 w-5 text-rose-500" /> Recently opened</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {demoEntries.map((e) => (
              <button
                key={e.key}
                type="button"
                onClick={() => onPlay(e.file)}
                className="rounded-full bg-zinc-900 px-3.5 py-2 text-sm text-zinc-200 ring-1 ring-white/10 transition hover:bg-zinc-800"
              >
                {prettyTitle(e.file.name)} <span className="text-zinc-500">· opened {timeAgo(e.openedAt)}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <div className="mt-6 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
        {DEMO_VIDEOS.map((f) => (
          <VideoCard key={f.key} file={f} onPlay={onPlay} />
        ))}
      </div>
    </div>
  );
}

export default function App() {
  const settings = useAppStore((s) => s.settings);
  const recents = useAppStore((s) => s.recents);
  const [view, setView] = useState<View>(initialView);
  const [returnTo, setReturnTo] = useState<'library' | 'demo'>('library');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'connection' | 'playback' | 'diagnostics' | undefined>(undefined);

  const openSettings = (section?: 'connection' | 'diagnostics') => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  const openPlayer = (file: PlayableFile, siblings: PlayableFile[], sidecars: SidecarSubtitle[], from: 'library' | 'demo') => {
    setReturnTo(from);
    syncPlayerUrl(file);
    setView({ kind: 'player', file, siblings, sidecars });
  };

  const goTo = (kind: 'library' | 'demo') => {
    syncPlayerUrl(null);
    setView({ kind });
  };

  // Scroll to top + document title follow the current view.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    document.title = view.kind === 'player'
      ? `${prettyTitle(view.file.name)} · StreamDrive Preview`
      : 'StreamDrive Preview — Google Drive /preview Player';
  }, [view]);

  const navItem = (active: boolean) =>
    cx(
      'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition',
      active ? 'bg-rose-600 text-white' : 'text-zinc-300 hover:bg-white/5 hover:text-white',
    );

  const activeKind = view.kind === 'player' ? returnTo : view.kind;
  const latestRecent = recents[0];

  return (
    <div className="relative flex min-h-screen overflow-x-clip bg-zinc-950 text-zinc-100">
      {/* Ambient page backdrop */}
      <div aria-hidden className="pointer-events-none fixed inset-0 z-0">
        <div className="absolute -top-40 left-1/4 h-96 w-96 rounded-full bg-rose-600/10 blur-3xl" />
        <div className="absolute -bottom-48 right-0 h-[28rem] w-[28rem] rounded-full bg-indigo-600/10 blur-3xl" />
      </div>

      {/* Desktop sidebar */}
      <aside className="sticky top-0 z-10 hidden h-screen w-[76px] shrink-0 flex-col border-r border-white/10 bg-zinc-950/80 px-3 py-4 backdrop-blur md:flex lg:w-60">
        <div className="px-1"><Brand /></div>
        <nav className="mt-8 space-y-1.5">
          <button type="button" className={navItem(activeKind === 'library')} onClick={() => goTo('library')}>
            <FolderOpen className="h-5 w-5 shrink-0" />
            <span className="hidden lg:inline">My Drive library</span>
          </button>
          <button type="button" className={navItem(activeKind === 'demo')} onClick={() => goTo('demo')}>
            <MonitorPlay className="h-5 w-5 shrink-0" />
            <span className="hidden lg:inline">Demo library</span>
          </button>
          <button type="button" className={navItem(false)} onClick={() => openSettings()}>
            <SettingsIcon className="h-5 w-5 shrink-0" />
            <span className="hidden lg:inline">Settings</span>
          </button>
        </nav>
        {latestRecent && (
          <button
            type="button"
            title={`Continue latest: ${prettyTitle(latestRecent.file.name)}`}
            onClick={() => openPlayer(latestRecent.file, [latestRecent.file], [], latestRecent.file.source === 'demo' ? 'demo' : 'library')}
            className="mt-6 hidden items-center gap-2.5 rounded-xl bg-gradient-to-br from-rose-600/25 to-white/5 px-3 py-2.5 text-left ring-1 ring-rose-500/30 transition hover:ring-rose-400/60 lg:flex"
          >
            <Sparkles className="h-5 w-5 shrink-0 text-rose-300" />
            <span className="min-w-0">
              <span className="block truncate text-xs font-semibold text-white">Continue latest</span>
              <span className="block truncate text-[11px] text-zinc-400">{prettyTitle(latestRecent.file.name)}</span>
            </span>
          </button>
        )}
        <div className="flex-1" />
        <button
          type="button"
          onClick={() => openSettings('connection')}
          className="flex items-center gap-2.5 rounded-xl bg-white/5 px-3 py-2.5 text-left ring-1 ring-white/10 transition hover:bg-white/10"
          title="Connection settings"
        >
          <span className={cx('h-2.5 w-2.5 shrink-0 rounded-full', (settings.apiKey || settings.proxyUrl) ? 'bg-emerald-400' : 'bg-amber-400')} />
          <span className="hidden min-w-0 lg:block">
            <span className="block truncate text-xs font-semibold text-zinc-100">
              {(settings.apiKey || settings.proxyUrl) ? 'Drive API connected' : 'No API key yet'}
            </span>
            <span className="block truncate text-[11px] text-zinc-500">
              {(settings.apiKey || settings.proxyUrl) ? 'Tap to change key / folder' : 'Tap to add your free key'}
            </span>
          </span>
        </button>
        <p className="mt-4 hidden px-2 text-[11px] leading-relaxed text-zinc-600 lg:block">
          Playback by Google Drive preview — plays virtually any format.
        </p>
      </aside>

      {/* Main */}
      <div className="relative z-10 min-w-0 flex-1">
        <header className="sticky top-0 z-30 flex items-center justify-between border-b border-white/10 bg-zinc-950/90 px-4 py-3 backdrop-blur md:hidden">
          <Brand />
          <button
            type="button"
            aria-label="Settings"
            onClick={() => openSettings()}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 text-zinc-200 ring-1 ring-white/10"
          >
            <SettingsIcon className="h-5 w-5" />
          </button>
        </header>

        <AnimatePresence mode="wait">
          <motion.main
            key={view.kind === 'player' ? `player-${view.file.key}` : view.kind}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
          >
            {view.kind === 'library' && (
              <Library
                key={settings.folderId}
                onPlay={(f, sibs, subs) => openPlayer(f, sibs, subs, 'library')}
                onOpenSettings={() => openSettings('connection')}
                onOpenDemo={() => goTo('demo')}
              />
            )}
            {view.kind === 'demo' && (
              <DemoLibrary onPlay={(f) => openPlayer(f, DEMO_VIDEOS, [], 'demo')} />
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

      {/* Mobile bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex border-t border-white/10 bg-zinc-950/95 backdrop-blur md:hidden">
        <button
          type="button"
          onClick={() => goTo('library')}
          className={cx('flex flex-1 flex-col items-center gap-0.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[11px] font-medium', activeKind === 'library' ? 'text-rose-400' : 'text-zinc-400')}
        >
          <FolderOpen className="h-5 w-5" /> Drive
        </button>
        <button
          type="button"
          onClick={() => goTo('demo')}
          className={cx('flex flex-1 flex-col items-center gap-0.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[11px] font-medium', activeKind === 'demo' ? 'text-rose-400' : 'text-zinc-400')}
        >
          <MonitorPlay className="h-5 w-5" /> Demo
        </button>
        <button
          type="button"
          onClick={() => openSettings()}
          className="flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-zinc-400"
        >
          <SettingsIcon className="h-5 w-5" /> Settings
        </button>
      </nav>

      <SettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} initialSection={settingsSection} />
    </div>
  );
}
