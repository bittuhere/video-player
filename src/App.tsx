import { useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { FolderOpen, History, MonitorPlay, Play, Settings as SettingsIcon } from 'lucide-react';
import Library from './components/Library';
import PlayerPage from './components/PlayerPage';
import SettingsModal from './components/SettingsModal';
import { VideoCard } from './components/VideoCard';
import { useAppStore } from './lib/store';
import { DEMO_VIDEOS } from './lib/demoData';
import type { PlayableFile, SidecarSubtitle } from './lib/types';
import { cx, formatDuration, prettyTitle, timeAgo } from './lib/utils';

type View =
  | { kind: 'library' }
  | { kind: 'demo' }
  | { kind: 'player'; file: PlayableFile; siblings: PlayableFile[]; sidecars: SidecarSubtitle[] };

function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-600 text-white shadow-lg shadow-rose-600/30">
        <Play className="ml-0.5 h-5 w-5 fill-current" />
      </span>
      <div className="leading-tight">
        <p className="text-base font-extrabold tracking-tight text-white">StreamDrive</p>
        <p className="hidden text-[11px] text-zinc-500 lg:block">Range-streamed Drive player</p>
      </div>
    </div>
  );
}

function DemoLibrary({ onPlay }: { onPlay: (f: PlayableFile) => void }) {
  const progress = useAppStore((s) => s.progress);
  const demoEntries = useMemo(
    () => Object.values(progress).filter((e) => e.file.source === 'demo').sort((a, b) => b.updatedAt - a.updatedAt),
    [progress],
  );
  return (
    <div className="mx-auto w-full max-w-[1500px] px-4 pb-16 pt-6 sm:px-6">
      <h1 className="flex items-center gap-2 text-xl font-bold text-white">
        <MonitorPlay className="h-6 w-6 text-rose-500" /> Demo library
      </h1>
      <p className="mt-1 max-w-2xl text-sm leading-relaxed text-zinc-400">
        Public-domain sample streams (Google&apos;s GCS sample bucket) so you can test the player instantly — including
        forcing <b className="text-zinc-200">Compatibility mode</b> from the player&apos;s settings menu to watch the
        transcoder/MSE pipeline work. Connect your Drive API key in Settings to use your own folder.
      </p>

      {demoEntries.length > 0 && (
        <section className="mt-8">
          <h2 className="flex items-center gap-2 text-base font-bold text-white"><History className="h-5 w-5 text-rose-500" /> Continue watching</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {demoEntries.map((e) => (
              <button
                key={e.key}
                type="button"
                onClick={() => onPlay(e.file)}
                className="rounded-full bg-zinc-900 px-3.5 py-2 text-sm text-zinc-200 ring-1 ring-white/10 transition hover:bg-zinc-800"
              >
                {prettyTitle(e.file.name)} <span className="text-zinc-500">· {formatDuration(e.position)} · {timeAgo(e.updatedAt)}</span>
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
  const [view, setView] = useState<View>({ kind: 'library' });
  const [returnTo, setReturnTo] = useState<'library' | 'demo'>('library');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<'connection' | 'playback' | 'subtitles' | 'diagnostics' | undefined>(undefined);

  const openSettings = (section?: 'connection' | 'diagnostics') => {
    setSettingsSection(section);
    setSettingsOpen(true);
  };

  const openPlayer = (file: PlayableFile, siblings: PlayableFile[], sidecars: SidecarSubtitle[], from: 'library' | 'demo') => {
    setReturnTo(from);
    setView({ kind: 'player', file, siblings, sidecars });
  };

  const navItem = (active: boolean) =>
    cx(
      'flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition',
      active ? 'bg-rose-600 text-white' : 'text-zinc-300 hover:bg-white/5 hover:text-white',
    );

  return (
    <div className="flex min-h-screen bg-zinc-950 text-zinc-100">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-screen w-[76px] shrink-0 flex-col border-r border-white/10 bg-zinc-950 px-3 py-4 md:flex lg:w-60">
        <div className="px-1"><Brand /></div>
        <nav className="mt-8 space-y-1.5">
          <button type="button" className={navItem(view.kind === 'library')} onClick={() => setView({ kind: 'library' })}>
            <FolderOpen className="h-5 w-5 shrink-0" />
            <span className="hidden lg:inline">My Drive library</span>
          </button>
          <button type="button" className={navItem(view.kind === 'demo')} onClick={() => setView({ kind: 'demo' })}>
            <MonitorPlay className="h-5 w-5 shrink-0" />
            <span className="hidden lg:inline">Demo library</span>
          </button>
          <button type="button" className={navItem(false)} onClick={() => openSettings()}>
            <SettingsIcon className="h-5 w-5 shrink-0" />
            <span className="hidden lg:inline">Settings</span>
          </button>
        </nav>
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
          Streams with HTTP Range — you only download what you watch.
        </p>
      </aside>

      {/* Main */}
      <div className="min-w-0 flex-1">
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
                onOpenDemo={() => setView({ kind: 'demo' })}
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
                onBack={() => setView({ kind: returnTo })}
                onPlayFile={(f) =>
                  setView((v) => (v.kind === 'player' ? { ...v, file: f } : v))
                }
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
          onClick={() => setView({ kind: 'library' })}
          className={cx('flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium', view.kind === 'library' ? 'text-rose-400' : 'text-zinc-400')}
        >
          <FolderOpen className="h-5 w-5" /> Drive
        </button>
        <button
          type="button"
          onClick={() => setView({ kind: 'demo' })}
          className={cx('flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] font-medium', view.kind === 'demo' ? 'text-rose-400' : 'text-zinc-400')}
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
