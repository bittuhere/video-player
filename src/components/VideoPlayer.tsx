import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Activity, AlertTriangle, Bookmark, Camera, Captions, Check, Cpu, Loader2, Maximize, Minimize,
  Pause, PictureInPicture2, Play, Repeat, RotateCcw, Settings as SettingsIcon, SkipBack,
  SkipForward, Trash2, Volume1, Volume2, VolumeX, X,
} from 'lucide-react';
import type { DecoderPref, MediaInfo, PlayableFile, SidecarSubtitle } from '../lib/types';
import { useAppStore } from '../lib/store';
import { streamUrl } from '../lib/drive';
import { probeMedia } from '../lib/mediaProbe';
import { detectCapabilities } from '../lib/capabilities';
import type { Capabilities } from '../lib/capabilities';
import { toVtt } from '../lib/subtitles';
import { clamp, cx, extOf, formatBitrate, formatDuration, prettyTitle } from '../lib/utils';
import { trackMatchesLang } from '../lib/trackPrefs';
import type { MoviPlayer, Track as MoviTrack } from 'movi-player/player';

type SubSelection =
  | { type: 'off' }
  | { type: 'sidecar'; index: number }
  | { type: 'native'; index: number }
  | { type: 'movi'; id: number };

type EngineKind = 'native' | 'movi';

interface VideoPlayerProps {
  file: PlayableFile;
  sidecars?: SidecarSubtitle[];
  siblings?: PlayableFile[];
  onPlaySibling?: (f: PlayableFile) => void;
  onOpenInDrive?: () => void;
  onBack?: () => void;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

// The MoviPlayer engine (~11 MB with its embedded FFmpeg WASM) is loaded
// lazily the first time an MKV is played, so the library UI stays fast.
type MoviPlayerCtor = typeof import('movi-player/player').MoviPlayer;
let moviCtorPromise: Promise<MoviPlayerCtor> | null = null;
function loadMoviPlayer(): Promise<MoviPlayerCtor> {
  if (!moviCtorPromise) {
    moviCtorPromise = import('movi-player/player').then((m) => m.MoviPlayer);
  }
  return moviCtorPromise;
}

function IconBtn(props: {
  title: string; onClick: () => void; active?: boolean; disabled?: boolean; children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      onClick={(e) => { props.onClick(); e.currentTarget.blur(); }}
      className={cx(
        'flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-200 transition hover:bg-white/15 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent',
        props.active && 'bg-rose-600 text-white hover:bg-rose-500',
      )}
    >
      {props.children}
    </button>
  );
}

interface SeekBarProps {
  duration: number;
  current: number;
  buffered: Array<{ start: number; end: number }>;
  bookmarks: number[];
  onSeek: (t: number) => void;
}

function SeekBar({ duration, current, buffered, bookmarks, onSeek }: SeekBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const [hover, setHover] = useState<{ pct: number; x: number } | null>(null);

  const pctOf = (clientX: number): number => {
    const el = barRef.current;
    if (!el || duration <= 0) return 0;
    const r = el.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1);
  };
  const shownPct = duration > 0 ? clamp(current / duration, 0, 1) : 0;

  return (
    <div
      ref={barRef}
      role="slider"
      aria-label="Seek"
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(current)}
      tabIndex={0}
      className="group/seek relative flex h-6 cursor-pointer items-center outline-none"
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        setScrubbing(true);
        setHover({ pct: pctOf(e.clientX), x: e.clientX });
      }}
      onPointerMove={(e) => {
        if (scrubbing || e.buttons) setHover({ pct: pctOf(e.clientX), x: e.clientX });
        else setHover({ pct: pctOf(e.clientX), x: e.clientX });
      }}
      onPointerUp={(e) => {
        if (scrubbing) onSeek(pctOf(e.clientX) * duration);
        setScrubbing(false);
      }}
      onPointerLeave={() => { if (!scrubbing) setHover(null); }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') onSeek(current + 5);
        if (e.key === 'ArrowLeft') onSeek(current - 5);
      }}
    >
      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/20 transition-all group-hover/seek:h-2">
        {buffered.map((b, i) => (
          <div
            key={i}
            className="absolute inset-y-0 bg-white/35"
            style={{
              left: `${duration > 0 ? clamp((b.start / duration) * 100, 0, 100) : 0}%`,
              width: `${duration > 0 ? clamp(((b.end - b.start) / duration) * 100, 0, 100) : 0}%`,
            }}
          />
        ))}
        <div className="absolute inset-y-0 left-0 bg-rose-600" style={{ width: `${(scrubbing && hover ? hover.pct : shownPct) * 100}%` }} />
      </div>
      {bookmarks.map((b) => (
        <div
          key={b}
          className="absolute top-1/2 h-2.5 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-400"
          title={`Bookmark ${formatDuration(b)}`}
          style={{ left: `${duration > 0 ? clamp((b / duration) * 100, 0, 100) : 0}%` }}
        />
      ))}
      <div
        className="pointer-events-none absolute top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 shadow ring-2 ring-white/80"
        style={{ left: `${(scrubbing && hover ? hover.pct : shownPct) * 100}%` }}
      />
      {hover && scrubbing && (
        <div
          className="pointer-events-none absolute -top-8 -translate-x-1/2 rounded-md bg-black/85 px-2 py-0.5 text-xs font-medium text-white"
          style={{ left: `${hover.pct * 100}%` }}
        >
          {formatDuration(hover.pct * duration)}
        </div>
      )}
    </div>
  );
}

interface SidecarTrack { label: string; srcUrl: string; ext: string }
interface BufferedRange { start: number; end: number }
interface MoviAudioTrack { id: number; label: string; lang: string; codec: string }
interface MoviSubTrack { id: number; label: string; lang: string; codec: string }

function isCoverArtCodec(codec: string): boolean {
  return /mjpeg|png|bmp|gif|webp|tiff/i.test(codec);
}

const LANG_NAMES: Record<string, string> = {
  en: 'English', eng: 'English', hi: 'Hindi', hin: 'Hindi', ja: 'Japanese', jpn: 'Japanese',
  ko: 'Korean', kor: 'Korean', zh: 'Chinese', chi: 'Chinese', zho: 'Chinese', es: 'Spanish', spa: 'Spanish',
  fr: 'French', fra: 'French', de: 'German', deu: 'German', it: 'Italian', ita: 'Italian',
  pt: 'Portuguese', por: 'Portuguese', ru: 'Russian', rus: 'Russian', ar: 'Arabic', ara: 'Arabic',
  ta: 'Tamil', tam: 'Tamil', te: 'Telugu', tel: 'Telugu', bn: 'Bengali', ben: 'Bengali',
  mr: 'Marathi', mar: 'Marathi', pa: 'Punjabi', pan: 'Punjabi', ml: 'Malayalam', mal: 'Malayalam',
  kn: 'Kannada', kan: 'Kannada', id: 'Indonesian', ind: 'Indonesian', th: 'Thai', tha: 'Thai',
  vi: 'Vietnamese', vie: 'Vietnamese', tr: 'Turkish', tur: 'Turkish',
};

/** Display label for a Movi track: its own title, else "English", else "ENG Track". */
function moviTrackLabel(t: MoviTrack, kindLabel: string): string {
  if (t.label) return t.label;
  const lang = (t.language ?? '').toLowerCase();
  const name = LANG_NAMES[lang];
  if (name) return name;
  if (lang) return `${lang.toUpperCase()} ${kindLabel}`;
  return `${kindLabel} ${t.id}`;
}

export default function VideoPlayer({ file, sidecars, siblings, onPlaySibling, onOpenInDrive, onBack }: VideoPlayerProps) {
  const settings = useAppStore((s) => s.settings);
  const saveProgress = useAppStore((s) => s.saveProgress);
  const bookmarksAll = useAppStore((s) => s.bookmarks);
  const addBookmark = useAppStore((s) => s.addBookmark);
  const removeBookmark = useAppStore((s) => s.removeBookmark);
  const setSettings = useAppStore((s) => s.setSettings);

  const apiKey = settings.apiKey;
  const url = useMemo(
    () => (file.source === 'drive' && file.driveId ? streamUrl(apiKey, file.driveId) : file.directUrl ?? ''),
    [file, apiKey],
  );
  const isMkvFile = extOf(file.name) === 'mkv' || (file.mimeType ?? '').includes('matroska');

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const subsOverlayRef = useRef<HTMLDivElement>(null);
  const pipVideoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<MoviPlayer | null>(null);
  const sessionRef = useRef(0);
  const durationRef = useRef(file.durationSec ?? 0);
  const displayRef = useRef(0);
  const readyRef = useRef(false);
  const userPausedRef = useRef(false);
  const fallbackTriedRef = useRef(false);
  const softwareTriedRef = useRef(false);
  const stallRetriedRef = useRef(false);
  const stallArmPosRef = useRef(0);
  const lastAdvanceRef = useRef(0);
  const endedRef = useRef(false);
  const lastSaveRef = useRef(0);
  const lastBufferedReadRef = useRef(0);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const openMenuRef = useRef<string | null>(null);
  const statsOpenRef = useRef(false);
  const shortcutsOpenRef = useRef(false);
  const subManualRef = useRef(false);
  const audioManualRef = useRef(false);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const nextTimerRef = useRef<number | undefined>(undefined);
  const startupTimerRef = useRef<number | undefined>(undefined);
  const stallIntervalRef = useRef<number | undefined>(undefined);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const kindRef = useRef<EngineKind>('native');
  const selectedAudioIdRef = useRef<number | null>(null);
  const sidecarTracksRef = useRef<SidecarTrack[]>([]);
  const resumeAtRef = useRef(0);

  // Initial resume position (read once).
  useMemo(() => {
    const entry = useAppStore.getState().progress[file.key];
    if (entry && entry.position > 10 && entry.duration > 0 && entry.position < entry.duration - 20) {
      resumeAtRef.current = entry.position;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.key]);

  const [kind, setKind] = useState<EngineKind>('native');
  kindRef.current = kind;
  const [duration, setDuration] = useState(file.durationSec ?? 0);
  const [currentTime, setCurrentTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [buffering, setBuffering] = useState(true);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [rate, setRate] = useState(1);
  const [loop, setLoop] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPip, setIsPip] = useState(false);
  const [openMenu, setOpenMenu] = useState<'settings' | 'subs' | 'bookmarks' | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ id: number; kind: 'play' | 'pause' | 'back' | 'forward'; text?: string } | null>(null);
  const [touchFeedback, setTouchFeedback] = useState<{ icon: 'seek' | 'volume' | 'brightness'; text: string } | null>(null);
  const [brightness, setBrightness] = useState(1);
  const [bufferedRanges, setBufferedRanges] = useState<BufferedRange[]>([]);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [sidecarTracks, setSidecarTracks] = useState<SidecarTrack[]>([]);
  sidecarTracksRef.current = sidecarTracks;
  const [nativeTracks, setNativeTracks] = useState<Array<{ label: string; lang: string; kind: string }>>([]);
  const [moviAudios, setMoviAudios] = useState<MoviAudioTrack[]>([]);
  const [moviSubs, setMoviSubs] = useState<MoviSubTrack[]>([]);
  const [moviVideo, setMoviVideo] = useState<{ codec: string; width: number; height: number } | null>(null);
  const [selectedAudioId, setSelectedAudioId] = useState<number | null>(null);
  const [decoderActive, setDecoderActive] = useState<DecoderPref>('auto');
  const [isSoftware, setIsSoftware] = useState(false);
  const [moviEngineLoading, setMoviEngineLoading] = useState(false);
  const [selectedSub, setSelectedSub] = useState<SubSelection>(() => {
    if (settings.defaultSubtitles === 'off') return { type: 'off' };
    if (sidecars && sidecars.length > 0) {
      const en = sidecars.findIndex((s) => /english/i.test(s.langLabel) || trackMatchesLang({ name: s.name }, 'en'));
      return { type: 'sidecar', index: en >= 0 ? en : 0 };
    }
    return { type: 'off' };
  });
  const selectedSubRef = useRef(selectedSub);
  selectedSubRef.current = selectedSub;
  const chooseSub = (s: SubSelection) => {
    subManualRef.current = true;
    setSelectedSub(s);
  };
  const [statsTick, setStatsTick] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const bookmarks = bookmarksAll[file.key] ?? [];
  const siblingIndex = (siblings ?? []).findIndex((f) => f.key === file.key);
  const prevFile = siblingIndex > 0 ? siblings![siblingIndex - 1] : undefined;
  const nextFile = siblingIndex >= 0 && siblingIndex < (siblings?.length ?? 0) - 1 ? siblings![siblingIndex + 1] : undefined;

  const showToast = (msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 4200);
  };
  const showFeedback = (fkind: 'play' | 'pause' | 'back' | 'forward', text?: string) => {
    const id = Date.now();
    setFeedback({ id, kind: fkind, text });
    window.setTimeout(() => setFeedback((f) => (f && f.id === id ? null : f)), 550);
  };

  const readBuffered = (): BufferedRange[] => {
    const v = videoRef.current;
    if (!v || v.buffered.length === 0) return [];
    const ranges: BufferedRange[] = [];
    for (let i = 0; i < v.buffered.length; i++) {
      ranges.push({ start: v.buffered.start(i), end: v.buffered.end(i) });
    }
    return ranges;
  };

  const readMoviBuffered = (): BufferedRange[] => {
    const p = playerRef.current;
    if (!p) return [];
    try {
      const raw = (p as unknown as { getCachedTimeRanges?: () => unknown }).getCachedTimeRanges?.();
      if (!Array.isArray(raw)) return [];
      const out: BufferedRange[] = [];
      for (const r of raw as Array<unknown>) {
        if (Array.isArray(r) && typeof r[0] === 'number' && typeof r[1] === 'number') {
          out.push({ start: r[0], end: r[1] });
        } else if (r && typeof r === 'object') {
          const o = r as { start?: unknown; end?: unknown };
          if (typeof o.start === 'number' && typeof o.end === 'number') out.push({ start: o.start, end: o.end });
        }
      }
      return out;
    } catch {
      return [];
    }
  };

  // ---------- Engine control ----------

  const enginePlay = () => {
    userPausedRef.current = false;
    if (kindRef.current === 'movi') {
      try { void playerRef.current?.play().catch(() => undefined); } catch { /* noop */ }
    } else {
      void videoRef.current?.play().catch(() => undefined);
    }
  };
  const enginePause = () => {
    userPausedRef.current = true;
    if (kindRef.current === 'movi') {
      try { playerRef.current?.pause(); } catch { /* noop */ }
    } else {
      videoRef.current?.pause();
    }
  };

  const destroyMovi = () => {
    window.clearTimeout(startupTimerRef.current);
    window.clearInterval(stallIntervalRef.current);
    const p = playerRef.current;
    playerRef.current = null;
    if (p) {
      try { p.pause(); } catch { /* noop */ }
      try { p.destroy(); } catch { /* noop */ }
    }
  };

  const refreshMoviTracks = (tracks: MoviTrack[]): { audios: MoviTrack[]; subs: MoviTrack[] } => {
    const audios = tracks.filter((t) => t.type === 'audio');
    const subs = tracks.filter((t) => t.type === 'subtitle');
    setMoviAudios(audios.map((t) => ({ id: t.id, label: moviTrackLabel(t, 'Track'), lang: t.language ?? '', codec: t.codec })));
    setMoviSubs(subs.map((t) => ({ id: t.id, label: moviTrackLabel(t, 'Subtitle'), lang: t.language ?? '', codec: t.codec })));
    const vt = tracks.find((t) => t.type === 'video' && !isCoverArtCodec(t.codec)) ?? tracks.find((t) => t.type === 'video');
    if (vt) {
      setMoviVideo({ codec: vt.codec, width: vt.width ?? 0, height: vt.height ?? 0 });
      const canvas = canvasRef.current;
      if (canvas && vt.width && vt.height) {
        canvas.width = vt.width;
        canvas.height = vt.height;
      }
    }
    return { audios, subs };
  };

  const selectAudioMovi = (player: MoviPlayer, id: number) => {
    try { player.selectAudioTrack(id); } catch { /* noop */ }
    selectedAudioIdRef.current = id;
    setSelectedAudioId(id);
  };

  const selectSubMovi = (player: MoviPlayer, id: number | null) => {
    const next: SubSelection = id == null ? { type: 'off' } : { type: 'movi', id };
    selectedSubRef.current = next;
    setSelectedSub(next);
    try { void player.selectSubtitleTrack(id).catch(() => undefined); } catch { /* noop */ }
  };

  /** Apply the saved Hindi-audio / English-subtitle preferences after a fresh Movi load. */
  const applyMoviTrackPrefs = (player: MoviPlayer, tracks: MoviTrack[]) => {
    const audios = tracks.filter((t) => t.type === 'audio');
    // Audio
    if (!audioManualRef.current) {
      const pref = settingsRef.current.preferredAudio;
      const match = audios.find((t) => trackMatchesLang({ language: t.language, name: t.label }, pref));
      const chosen = match ?? audios[0];
      if (chosen) selectAudioMovi(player, chosen.id);
    } else if (selectedAudioIdRef.current != null && audios.some((t) => t.id === selectedAudioIdRef.current)) {
      selectAudioMovi(player, selectedAudioIdRef.current);
    }
    // Subtitles
    if (!subManualRef.current) {
      if (settingsRef.current.defaultSubtitles === 'en') {
        const subs = tracks.filter((t) => t.type === 'subtitle');
        const en = subs.find((t) => trackMatchesLang({ language: t.language, name: t.label }, 'en'));
        if (en) {
          selectSubMovi(player, en.id);
          return;
        }
        // English sidecars (if any) are applied by the sidecar-sync effect once loaded.
      } else {
        selectSubMovi(player, null);
      }
    } else if (selectedSubRef.current.type === 'movi') {
      selectSubMovi(player, selectedSubRef.current.id);
    }
  };

  const handleMoviFailure = (err: Error, decoder: DecoderPref, at: number, session: number) => {
    if (sessionRef.current !== session) return;
    window.clearTimeout(startupTimerRef.current);
    window.clearInterval(stallIntervalRef.current);
    if (decoder === 'auto' && !softwareTriedRef.current) {
      softwareTriedRef.current = true;
      showToast(`Hardware decoding failed (${err.message.slice(0, 80)}) — switching to software decoding…`);
      void startMovi('software', at);
      return;
    }
    setBuffering(false);
    setPlaying(false);
    setError(
      `The Movi engine could not play this file: ${err.message}\n\n` +
      'Hardware and software decoding both failed. The file may be corrupted, or the Drive link may have expired. ' +
      'You can also try native streaming below, or open the file in Google Drive.',
    );
  };

  const startMovi = async (decoder: DecoderPref, at: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !url) return;
    const session = ++sessionRef.current;
    destroyMovi();
    // Stop the hidden native element so it does not keep downloading.
    const v = videoRef.current;
    if (v) {
      try { v.pause(); v.removeAttribute('src'); v.load(); } catch { /* noop */ }
    }
    setKind('movi');
    setError(null);
    setEnded(false);
    endedRef.current = false;
    setBuffering(true);
    setPlaying(false);
    setDecoderActive(decoder);
    if (decoder === 'software') softwareTriedRef.current = true;
    readyRef.current = false;
    displayRef.current = at;
    setCurrentTime(at);
    lastAdvanceRef.current = Date.now();
    stallArmPosRef.current = at;
    const wantPlay = !userPausedRef.current;

    let Ctor: MoviPlayerCtor;
    try {
      setMoviEngineLoading(true);
      Ctor = await loadMoviPlayer();
    } catch (e) {
      setMoviEngineLoading(false);
      if (sessionRef.current !== session) return;
      setBuffering(false);
      setError(
        'Could not load the Movi playback engine (network error while downloading it — about 12 MB, cached after first load).\n\n' +
        `Details: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    setMoviEngineLoading(false);
    if (sessionRef.current !== session || !canvasRef.current) return;

    let player: MoviPlayer;
    try {
      player = new Ctor({
        source: { type: 'url', url },
        canvas: canvasRef.current,
        renderer: 'canvas',
        decoder,
      });
    } catch (e) {
      handleMoviFailure(e instanceof Error ? e : new Error(String(e)), decoder, at, session);
      return;
    }
    playerRef.current = player;
    try { if (subsOverlayRef.current) player.setSubtitleOverlay(subsOverlayRef.current); } catch { /* noop */ }
    try { player.setVolume(volumeRef.current); } catch { /* noop */ }
    try { player.setMuted(mutedRef.current); } catch { /* noop */ }
    try { player.setPlaybackRate(rateRef.current); } catch { /* noop */ }
    try { player.setLoop(loopRef.current); } catch { /* noop */ }

    const on = (ev: string, fn: (p: never) => void) => {
      try {
        (player as unknown as { on: (e: string, f: (p: never) => void) => void }).on(ev, fn);
      } catch { /* noop */ }
    };
    on('timeUpdate', (t: number) => {
      if (sessionRef.current !== session) return;
      const now = Date.now();
      if (t > displayRef.current + 0.01) {
        lastAdvanceRef.current = now;
        if (t > stallArmPosRef.current + 15) stallRetriedRef.current = false;
      }
      displayRef.current = t;
      setCurrentTime(t);
      readyRef.current = true;
      if (now - lastSaveRef.current > 5000 && durationRef.current > 0) {
        lastSaveRef.current = now;
        saveProgress(file, t, durationRef.current);
      }
      if (now - lastBufferedReadRef.current > 2000) {
        lastBufferedReadRef.current = now;
        setBufferedRanges(readMoviBuffered());
      }
    });
    on('durationChange', (d: number) => {
      if (sessionRef.current !== session) return;
      if (typeof d === 'number' && Number.isFinite(d) && d > 0) {
        durationRef.current = d;
        setDuration(d);
      }
    });
    on('stateChange', (s: string) => {
      if (sessionRef.current !== session) return;
      if (s === 'playing') {
        setPlaying(true);
        setBuffering(false);
        lastAdvanceRef.current = Date.now();
        pokeControls();
      } else if (s === 'paused' || s === 'ready') {
        setPlaying(false);
        if (s === 'ready') setBuffering(false);
        if (s === 'paused' && durationRef.current > 0 && displayRef.current > 0) {
          saveProgress(file, displayRef.current, durationRef.current);
        }
      } else if (s === 'buffering' || s === 'seeking' || s === 'loading') {
        setBuffering(true);
      } else if (s === 'ended') {
        setPlaying(false);
        setBuffering(false);
        handleEnded();
      }
    });
    on('ended', () => {
      if (sessionRef.current !== session) return;
      setPlaying(false);
      handleEnded();
    });
    on('tracksChange', () => {
      if (sessionRef.current !== session) return;
      try { refreshMoviTracks(player.getTracks()); } catch { /* noop */ }
    });
    on('audioTrackChange', () => {
      if (sessionRef.current !== session || audioManualRef.current) return;
      // Keep the menu check-mark in sync when Movi changes audio itself.
      try { setIsSoftware(player.isSoftwareDecoding()); } catch { /* noop */ }
    });
    on('subtitleTrackChange', (p: { lang?: string | null }) => {
      if (sessionRef.current !== session || subManualRef.current) return;
      if (p && p.lang == null && selectedSubRef.current.type === 'movi') {
        selectedSubRef.current = { type: 'off' };
        setSelectedSub({ type: 'off' });
      }
    });
    on('error', (e: Error) => {
      handleMoviFailure(e instanceof Error ? e : new Error(String(e)), decoder, displayRef.current, session);
    });

    // Stall watchdog: if playback makes no progress for ~8s while it should
    // be playing, retry with software decoding (Auto) or a fresh stream.
    stallArmPosRef.current = at;
    stallRetriedRef.current = false;
    window.clearInterval(stallIntervalRef.current);
    stallIntervalRef.current = window.setInterval(() => {
      if (sessionRef.current !== session) { window.clearInterval(stallIntervalRef.current); return; }
      if (userPausedRef.current || !playingRef.current) return;
      if (Date.now() - lastAdvanceRef.current < 8000) return;
      window.clearInterval(stallIntervalRef.current);
      if (decoder === 'auto' && !softwareTriedRef.current) {
        softwareTriedRef.current = true;
        showToast('Playback froze — switching to software decoding…');
        void startMovi('software', displayRef.current);
      } else if (!stallRetriedRef.current) {
        stallRetriedRef.current = true;
        showToast('Playback froze — restarting the stream…');
        void startMovi(decoder, displayRef.current);
      } else {
        setBuffering(false);
        setPlaying(false);
        setError('Playback stalled repeatedly in this browser.\n\nTry enabling Software decoding in the player settings, or open the file in Google Drive.');
      }
    }, 1000);

    try {
      await player.load();
    } catch (e) {
      handleMoviFailure(e instanceof Error ? e : new Error(String(e)), decoder, at, session);
      return;
    }
    if (sessionRef.current !== session) return;
    setMoviEngineLoading(false);
    try { setIsSoftware(player.isSoftwareDecoding()); } catch { /* noop */ }
    let tracks: MoviTrack[] = [];
    try { tracks = player.getTracks(); } catch { /* noop */ }
    if (tracks.length > 0) refreshMoviTracks(tracks);
    const dur = (() => { try { return player.getDuration(); } catch { return 0; } })();
    if (dur > 0) { durationRef.current = dur; setDuration(dur); }
    applyMoviTrackPrefs(player, tracks);
    if (at > 0.1) {
      try { player.seek(at); } catch { /* noop */ }
      displayRef.current = at;
      setCurrentTime(at);
    }
    if (wantPlay) {
      try { await player.play(); } catch { /* autoplay refused: state stays ready, big-play shows */ }
    }
    if (sessionRef.current !== session) return;

    // Startup watchdog (user-requested 3-second rule): if nothing advanced
    // shortly after pressing play with the Auto decoder, re-init in software.
    window.clearTimeout(startupTimerRef.current);
    const armPos = displayRef.current;
    const armAt = Date.now();
    startupTimerRef.current = window.setTimeout(() => {
      if (sessionRef.current !== session) return;
      if (userPausedRef.current) return;
      const advanced = displayRef.current > armPos + 0.05 || lastAdvanceRef.current > armAt;
      if (advanced) return;
      let st = '';
      try { st = playerRef.current?.getState() ?? ''; } catch { /* noop */ }
      if (st === 'ended' || st === 'error') return;
      if (decoder === 'auto' && !softwareTriedRef.current) {
        softwareTriedRef.current = true;
        showToast('Hardware decoding stalled — switching to software decoding…');
        void startMovi('software', Math.max(0, displayRef.current));
      }
    }, 3500);
  };

  const startNative = (at: number) => {
    sessionRef.current += 1;
    destroyMovi();
    const video = videoRef.current;
    if (!video) return;
    fallbackTriedRef.current = false;
    softwareTriedRef.current = false;
    setKind('native');
    setError(null);
    setEnded(false);
    endedRef.current = false;
    setBuffering(true);
    setPlaying(false);
    setBufferedRanges([]);
    readyRef.current = false;
    displayRef.current = at;
    setCurrentTime(at);
    if (at > 0) pendingSeekRef.current = at;
    video.src = url;
    video.load();
    if (!userPausedRef.current) void video.play().catch(() => undefined);
  };

  /** Switch from a dead native attempt to the Movi engine (once per manual native start). */
  const attemptMoviFallback = (toastMsg: string): boolean => {
    if (fallbackTriedRef.current) return false;
    fallbackTriedRef.current = true;
    showToast(toastMsg);
    void startMovi(settingsRef.current.decoderPref, displayRef.current > 0 ? displayRef.current : resumeAtRef.current);
    return true;
  };

  const pendingSeekRef = useRef(0);

  const seekTo = (target: number) => {
    const dur = durationRef.current;
    const t = clamp(target, 0, dur > 0 ? dur : target);
    endedRef.current = false;
    setEnded(false);
    displayRef.current = t;
    setCurrentTime(t);
    if (kindRef.current === 'movi') {
      try { playerRef.current?.seek(t); } catch { /* noop */ }
      lastAdvanceRef.current = Date.now();
    } else {
      const v = videoRef.current;
      if (v) {
        v.currentTime = t;
        if (!v.paused) void v.play().catch(() => undefined);
      }
    }
  };

  const seekBy = (delta: number) => seekTo(displayRef.current + delta);

  const togglePlay = () => {
    if (kindRef.current === 'movi') {
      if (!playerRef.current) return;
      if (playingRef.current) {
        enginePause();
        showFeedback('pause');
      } else {
        if (endedRef.current) seekTo(0);
        enginePlay();
        showFeedback('play');
      }
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (endedRef.current) seekTo(0);
      userPausedRef.current = false;
      void v.play().then(() => showFeedback('play')).catch(() => { userPausedRef.current = true; });
    } else {
      userPausedRef.current = true;
      v.pause();
      showFeedback('pause');
    }
  };

  // ---------- Mount / unmount ----------

  useEffect(() => {
    const init = async () => {
      const resume = resumeAtRef.current;
      userPausedRef.current = false;
      if (isMkvFile) {
        void startMovi(settingsRef.current.decoderPref, resume);
        return;
      }
      startNative(resume);
    };
    void init();
    return () => {
      sessionRef.current += 1;
      window.clearTimeout(nextTimerRef.current);
      destroyMovi();
      const pos = displayRef.current;
      const dur = durationRef.current;
      if (pos > 0 && dur > 0) useAppStore.getState().saveProgress(file, pos, dur);
    };
    // Mount once per file (parent keys this component by file.key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Startup watchdog: native engine that never becomes ready -> Movi (once).
  useEffect(() => {
    if (kind !== 'native') return;
    const t = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && v.readyState < 2 && !readyRef.current && displayRef.current < 1 && !error) {
        attemptMoviFallback('Native playback is unavailable for this file — switching to the Movi engine…');
      }
    }, 12000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, error]);

  // Probe metadata + capabilities (cheap Range reads).
  useEffect(() => {
    let live = true;
    probeMedia(url).then((info) => {
      if (!live || !info) return;
      setMediaInfo(info);
      if (info.durationSec && durationRef.current <= 0) {
        durationRef.current = info.durationSec;
        setDuration(info.durationSec);
      }
    }).catch(() => undefined);
    detectCapabilities().then((c) => { if (live) setCaps(c); }).catch(() => undefined);
    return () => { live = false; };
  }, [url]);

  // Media Session — Android Chrome lock-screen / notification controls.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: prettyTitle(file.name),
        artist: 'StreamDrive',
        album: file.source === 'drive' ? 'Google Drive' : 'Demo library',
        ...(file.thumbnail ? { artwork: [{ src: file.thumbnail, sizes: '640x360', type: 'image/jpeg' }] } : {}),
      });
    } catch { /* best effort */ }
    const reg = (a: MediaSessionAction, h: (d: MediaSessionActionDetails) => void) => {
      try { ms.setActionHandler(a, h); } catch { /* unsupported action */ }
    };
    reg('play', () => enginePlay());
    reg('pause', () => enginePause());
    reg('seekbackward', () => seekBy(-10));
    reg('seekforward', () => seekBy(10));
    reg('seekto', (d) => { if (d.seekTime != null) seekTo(d.seekTime); });
    return () => {
      try { ms.metadata = null; ms.playbackState = 'none'; } catch { /* noop */ }
      (['play', 'pause', 'seekbackward', 'seekforward', 'seekto'] as MediaSessionAction[]).forEach((a) => {
        try { ms.setActionHandler(a, null); } catch { /* noop */ }
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try { navigator.mediaSession.playbackState = playing ? 'playing' : 'paused'; } catch { /* noop */ }
  }, [playing]);

  // Keep the screen awake while watching (Chrome Android/desktop).
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  useEffect(() => {
    if (!playing) return;
    const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void>; addEventListener: (n: 'release', f: () => void) => void }> } }).wakeLock;
    if (!wl) return;
    let cancelled = false;
    wl.request('screen').then((s) => {
      if (cancelled) { void s.release().catch(() => undefined); return; }
      wakeLockRef.current = s;
      s.addEventListener('release', () => { if (wakeLockRef.current === s) wakeLockRef.current = null; });
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      const s = wakeLockRef.current;
      wakeLockRef.current = null;
      if (s) void s.release().catch(() => undefined);
    };
  }, [playing]);

  // Statistics refresh while open.
  useEffect(() => {
    if (!statsOpen) return;
    const id = window.setInterval(() => setStatsTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [statsOpen]);

  // Fullscreen / PiP tracking.
  useEffect(() => {
    const onFs = () => setIsFullscreen(document.fullscreenElement === containerRef.current);
    document.addEventListener('fullscreenchange', onFs);
    const v = videoRef.current;
    const pv = pipVideoRef.current;
    const onPip = () => setIsPip(document.pictureInPictureElement === v || document.pictureInPictureElement === pv);
    v?.addEventListener('enterpictureinpicture', onPip);
    v?.addEventListener('leavepictureinpicture', onPip);
    pv?.addEventListener('enterpictureinpicture', onPip);
    pv?.addEventListener('leavepictureinpicture', onPip);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      v?.removeEventListener('enterpictureinpicture', onPip);
      v?.removeEventListener('leavepictureinpicture', onPip);
      pv?.removeEventListener('enterpictureinpicture', onPip);
      pv?.removeEventListener('leavepictureinpicture', onPip);
    };
  }, []);

  // Persist rate / loop into both engines.
  const rateRef = useRef(1);
  useEffect(() => {
    rateRef.current = rate;
    if (videoRef.current) videoRef.current.playbackRate = rate;
    try { playerRef.current?.setPlaybackRate(rate); } catch { /* noop */ }
  }, [rate]);
  const loopRef = useRef(false);
  useEffect(() => {
    loopRef.current = loop;
    if (videoRef.current && kind === 'native') videoRef.current.loop = loop;
    try { playerRef.current?.setLoop(loop); } catch { /* noop */ }
  }, [loop, kind]);

  // ---------- Sidecar subtitles ----------

  const sidecarsRef = useRef(sidecars);
  sidecarsRef.current = sidecars;
  const sidecarIdsKey = (sidecars ?? []).map((s) => s.id).join(',');
  useEffect(() => {
    let cancelled = false;
    const urls: string[] = [];
    void (async () => {
      const loaded: SidecarTrack[] = [];
      for (const sc of sidecarsRef.current ?? []) {
        try {
          const text = await sc.fetchText();
          const vtt = toVtt(text, sc.ext);
          const u = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
          urls.push(u);
          loaded.push({ label: sc.langLabel, srcUrl: u, ext: sc.ext });
        } catch { /* ignore broken subtitle file */ }
      }
      if (!cancelled) setSidecarTracks(loaded);
    })();
    return () => {
      cancelled = true;
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
  }, [sidecarIdsKey]);

  // Feed sidecars into the Movi engine as external subtitle tracks.
  useEffect(() => {
    if (kind !== 'movi') return;
    const p = playerRef.current;
    if (!p || sidecarTracks.length === 0) return;
    sidecarTracks.forEach((t, i) => {
      try {
        p.addSubtitleTrack({ url: t.srcUrl, lang: `sidecar${i}`, label: t.label, format: 'vtt' });
      } catch { /* noop */ }
    });
    // Default English-subtitle preference, once sidecars become available.
    if (!subManualRef.current && settingsRef.current.defaultSubtitles === 'en' && selectedSubRef.current.type === 'off') {
      const enIdx = sidecarTracks.findIndex((t) => /english/i.test(t.label) || trackMatchesLang({ name: t.label }, 'en'));
      if (enIdx >= 0) setSelectedSub({ type: 'sidecar', index: enIdx });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidecarTracks, kind]);

  // Enumerate native (embedded) text tracks of the <video> element.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const refresh = () => {
      const list = Array.from(v.textTracks)
        .filter((t) => !t.label.startsWith('ndp-sidecar-') && (t.kind === 'subtitles' || t.kind === 'captions'))
        .map((t) => ({ label: t.label || 'Embedded track', lang: t.language || '', kind: t.kind }));
      setNativeTracks((prev) => (JSON.stringify(prev) === JSON.stringify(list) ? prev : list));
    };
    v.textTracks.addEventListener('addtrack', refresh);
    v.textTracks.addEventListener('change', refresh);
    refresh();
    return () => {
      v.textTracks.removeEventListener('addtrack', refresh);
      v.textTracks.removeEventListener('change', refresh);
    };
  }, [kind, sidecarTracks.length]);

  // Apply subtitle selection (native <video> text tracks).
  useEffect(() => {
    if (kind !== 'native') return;
    const v = videoRef.current;
    if (!v) return;
    let nativeIdx = -1;
    Array.from(v.textTracks).forEach((tr) => {
      if (tr.label.startsWith('ndp-sidecar-')) {
        const i = Number(tr.label.slice('ndp-sidecar-'.length));
        tr.mode = selectedSub.type === 'sidecar' && selectedSub.index === i ? 'showing' : 'disabled';
      } else if (tr.kind === 'subtitles' || tr.kind === 'captions') {
        nativeIdx += 1;
        tr.mode = selectedSub.type === 'native' && selectedSub.index === nativeIdx ? 'showing' : 'hidden';
      }
    });
  }, [selectedSub, sidecarTracks, nativeTracks, kind]);

  // Apply subtitle selection (Movi engine).
  useEffect(() => {
    if (kind !== 'movi') return;
    const p = playerRef.current;
    if (!p) return;
    try {
      if (selectedSub.type === 'off') {
        void p.selectSubtitleTrack(null).catch(() => undefined);
      } else if (selectedSub.type === 'movi') {
        void p.selectSubtitleTrack(selectedSub.id).catch(() => undefined);
      } else if (selectedSub.type === 'sidecar') {
        void p.selectSubtitleLang(`sidecar${selectedSub.index}`).catch(() => undefined);
      }
    } catch { /* noop */ }
  }, [selectedSub, kind, sidecarTracks]);

  // Default subtitle choice for native playback (once, unless user picked manually).
  useEffect(() => {
    if (kindRef.current !== 'native') return;
    if (subManualRef.current) return;
    if (settingsRef.current.defaultSubtitles === 'off') return;
    if (selectedSub.type !== 'off') return;
    if (sidecarTracks.length > 0) return; // sidecar default already applied at mount
    if (nativeTracks.length === 0) return;
    const enIdx = nativeTracks.findIndex((t) => trackMatchesLang({ language: t.lang, name: t.label }, 'en'));
    setSelectedSub({ type: 'native', index: enIdx >= 0 ? enIdx : 0 });
  }, [nativeTracks, sidecarTracks, selectedSub.type]);

  // ---------- Controls visibility ----------

  openMenuRef.current = openMenu;
  statsOpenRef.current = statsOpen;
  shortcutsOpenRef.current = shortcutsOpen;

  const pokeControls = () => {
    setShowControls(true);
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      // Never hide controls unprompted by default (settings.controlsAutohide
      // is opt-in), and never while any menu/overlay is open.
      if (
        playingRef.current &&
        settingsRef.current.controlsAutohide &&
        !openMenuRef.current && !statsOpenRef.current && !shortcutsOpenRef.current
      ) {
        setShowControls(false);
        setOpenMenu(null);
      }
    }, 4000);
  };
  const playingRef = useRef(false);
  useEffect(() => { playingRef.current = playing; }, [playing]);

  // ---------- Keyboard shortcuts ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      switch (e.key.toLowerCase()) {
        case ' ': case 'k':
          if (target?.tagName === 'BUTTON') break;
          e.preventDefault(); togglePlay(); break;
        case 'arrowright': seekBy(10); break;
        case 'arrowleft': seekBy(-10); break;
        case 'arrowup': e.preventDefault(); changeVolume(volumeRef.current + 0.1); break;
        case 'arrowdown': e.preventDefault(); changeVolume(volumeRef.current - 0.1); break;
        case 'j': seekBy(-10); showFeedback('back', '-10s'); break;
        case 'l': seekBy(10); showFeedback('forward', '+10s'); break;
        case 'm': toggleMute(); break;
        case 'f': toggleFullscreen(); break;
        case 'p': void togglePip(); break;
        case 'i': void captureScreenshot(); break;
        case '[': cycleRate(-1); break;
        case ']': cycleRate(1); break;
        case 'b': addBookmarkAtCurrent(); break;
        case '?': setShortcutsOpen((o) => !o); break;
        case 'escape': setOpenMenu(null); setShortcutsOpen(false); break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended, volume]);

  const volumeRef = useRef(1);
  const mutedRef = useRef(false);
  const changeVolume = (v: number) => {
    const val = clamp(v, 0, 1);
    volumeRef.current = val;
    setVolume(val);
    mutedRef.current = val === 0;
    setMuted(val === 0);
    if (videoRef.current) { videoRef.current.volume = val; videoRef.current.muted = val === 0; }
    const p = playerRef.current;
    if (p) {
      try { p.setVolume(val); } catch { /* noop */ }
      try { p.setMuted(val === 0); } catch { /* noop */ }
    }
  };
  const toggleMute = () => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (videoRef.current) videoRef.current.muted = next;
    try { playerRef.current?.setMuted(next); } catch { /* noop */ }
  };
  const cycleRate = (dir: 1 | -1) => {
    const i = SPEEDS.indexOf(rateRef.current);
    const next = SPEEDS[clamp(i + dir, 0, SPEEDS.length - 1)] ?? 1;
    setRate(next);
    showToast(`Speed ${next}×`);
  };

  const toggleFullscreen = () => {
    const container = containerRef.current;
    const v = videoRef.current;
    if (document.fullscreenElement) { void document.exitFullscreen().catch(() => undefined); return; }
    const req = container?.requestFullscreen?.();
    if (req) {
      void req.catch(() => {
        const anyVideo = v as unknown as { webkitEnterFullscreen?: () => void } | null;
        anyVideo?.webkitEnterFullscreen?.();
      });
    }
  };

  const togglePip = async () => {
    try {
      if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return; }
      if (!document.pictureInPictureEnabled) throw new Error('unavailable');
      if (kindRef.current === 'movi') {
        const canvas = canvasRef.current;
        const pv = pipVideoRef.current;
        if (!canvas || !pv) throw new Error('unavailable');
        if (!pv.srcObject) {
          const stream = (canvas as HTMLCanvasElement & { captureStream: (f: number) => MediaStream }).captureStream(30);
          pv.srcObject = stream;
        }
        await pv.play().catch(() => undefined);
        await pv.requestPictureInPicture();
        return;
      }
      const v = videoRef.current;
      if (!v) throw new Error('unavailable');
      await v.requestPictureInPicture();
    } catch {
      showToast('Picture-in-picture is not available for this stream.');
    }
  };

  const captureScreenshot = async () => {
    const saveCanvas = async (src: CanvasImageSource, w: number, h: number): Promise<boolean> => {
      const out = document.createElement('canvas');
      out.width = Math.max(1, w);
      out.height = Math.max(1, h);
      const ctx = out.getContext('2d');
      if (!ctx) return false;
      ctx.drawImage(src, 0, 0, out.width, out.height);
      const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/png'));
      if (!blob) return false;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${file.name.replace(/\.[a-z0-9]+$/i, '')}-${Math.round(displayRef.current)}s.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      return true;
    };
    try {
      if (kindRef.current === 'movi') {
        const canvas = canvasRef.current;
        const p = playerRef.current;
        let src: CanvasImageSource | null = null;
        let w = canvas?.width ?? 0;
        let h = canvas?.height ?? 0;
        try {
          const frame = p?.getCurrentVideoFrame?.() as unknown as (CanvasImageSource & { width?: number; height?: number }) | null;
          if (frame) { src = frame; w = frame.width ?? w; h = frame.height ?? h; }
        } catch { /* fall through to canvas */ }
        if (!src && canvas) src = canvas;
        if (!src || !w || !h) { showToast('No frame to capture yet.'); return; }
        const okShot = await saveCanvas(src, w, h);
        if (okShot) showToast('Screenshot saved.');
        else showToast('Screenshot blocked by the browser for this stream.');
        return;
      }
      const v = videoRef.current;
      if (!v || !v.videoWidth) { showToast('No frame to capture yet.'); return; }
      const okShot = await saveCanvas(v, v.videoWidth, v.videoHeight);
      if (!okShot) throw new Error('empty');
      showToast('Screenshot saved.');
    } catch {
      showToast('Screenshot blocked: the browser tainted the canvas (CORS). Demo videos and some Drive files allow it.');
    }
  };

  const addBookmarkAtCurrent = () => {
    addBookmark(file.key, displayRef.current);
    showToast(`Bookmark added at ${formatDuration(displayRef.current)}`);
  };

  const switchEngineManual = (k: EngineKind) => {
    setOpenMenu(null);
    userPausedRef.current = readyRef.current ? !playingRef.current : userPausedRef.current;
    if (k === 'movi') {
      void startMovi(settingsRef.current.decoderPref, displayRef.current);
    } else {
      startNative(displayRef.current);
    }
  };

  const switchDecoder = (d: DecoderPref) => {
    setSettings({ decoderPref: d });
    setOpenMenu(null);
    if (kindRef.current === 'movi') {
      userPausedRef.current = readyRef.current ? !playingRef.current : userPausedRef.current;
      showToast(d === 'software' ? 'Software decoding (FFmpeg WASM)…' : 'Auto decoder (hardware first, software fallback)…');
      void startMovi(d, displayRef.current);
    }
  };

  const toggleDecoderQuick = () => {
    if (kindRef.current !== 'movi') return;
    switchDecoder(isSoftware ? 'auto' : 'software');
  };

  const selectAudioTrack = (moviTrackId: number) => {
    audioManualRef.current = true;
    const p = playerRef.current;
    if (p) selectAudioMovi(p, moviTrackId);
    setOpenMenu(null);
  };

  // ---------- Pointer gestures ----------

  const tapRef = useRef<{ time: number; x: number } | null>(null);
  const clickTimerRef = useRef<number | undefined>(undefined);
  const ignoreClickRef = useRef(false);
  const touchRef = useRef<{
    x: number; y: number; startDisplay: number; startVol: number; startBright: number; moved: boolean;
  } | null>(null);

  const handleSurfaceClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (ignoreClickRef.current) { ignoreClickRef.current = false; return; }
    const rect = e.currentTarget.getBoundingClientRect();
    const now = Date.now();
    const prev = tapRef.current;
    if (prev && now - prev.time < 320) {
      window.clearTimeout(clickTimerRef.current);
      tapRef.current = null;
      const back = e.clientX - rect.left < rect.width / 2;
      seekBy(back ? -10 : 10);
      showFeedback(back ? 'back' : 'forward', back ? '-10s' : '+10s');
    } else {
      tapRef.current = { time: now, x: e.clientX };
      clickTimerRef.current = window.setTimeout(() => togglePlay(), 280);
    }
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    touchRef.current = {
      x: t.clientX, y: t.clientY,
      startDisplay: displayRef.current, startVol: volumeRef.current, startBright: brightness,
      moved: false,
    };
    pokeControls();
  };
  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchRef.current;
    const t = e.touches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 14) return;
    start.moved = true;
    ignoreClickRef.current = true;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    if (Math.abs(dx) >= Math.abs(dy)) {
      const target = clamp(start.startDisplay + dx * 0.06, 0, durationRef.current || start.startDisplay + dx * 0.06);
      setTouchFeedback({ icon: 'seek', text: formatDuration(target) });
      touchRef.current = { ...start, startDisplay: start.startDisplay }; // keep anchor
      (touchRef.current as unknown as { seekPreview?: number }).seekPreview = target;
    } else if (t.clientX - rect.left > rect.width / 2) {
      const val = clamp(start.startVol - dy / 220, 0, 1);
      changeVolume(val);
      setTouchFeedback({ icon: 'volume', text: `${Math.round(val * 100)}%` });
    } else {
      const val = clamp(start.startBright - dy / 260, 0.45, 1.5);
      setBrightness(val);
      setTouchFeedback({ icon: 'brightness', text: `${Math.round(val * 100)}%` });
    }
  };
  const handleTouchEnd = () => {
    const start = touchRef.current as unknown as { seekPreview?: number } | null;
    if (start && typeof start.seekPreview === 'number') seekTo(start.seekPreview);
    touchRef.current = null;
    setTouchFeedback(null);
    window.setTimeout(() => { ignoreClickRef.current = false; }, 350);
  };

  // ---------- Native <video> events ----------

  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    if (Number.isFinite(v.duration) && v.duration > 0) {
      durationRef.current = v.duration;
      setDuration(v.duration);
    }
    // Some browsers "play" an unsupported video track as audio-only with
    // videoWidth === 0 — detect and hand over to the Movi engine.
    if (v.videoWidth === 0 && v.duration > 0) {
      attemptMoviFallback('Your browser cannot decode this video track (audio-only playback detected) — switching to the Movi engine…');
      return;
    }
    if (pendingSeekRef.current > 0) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = 0;
      v.currentTime = target;
    }
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    readyRef.current = true;
    const disp = v.currentTime || 0;
    displayRef.current = disp;
    setCurrentTime(disp);
    if (Number.isFinite(v.duration) && v.duration > 0) {
      durationRef.current = v.duration;
      setDuration(v.duration);
    }
    setBufferedRanges(readBuffered());
    const now = Date.now();
    if (now - lastSaveRef.current > 5000 && durationRef.current > 0) {
      lastSaveRef.current = now;
      saveProgress(file, disp, durationRef.current);
    }
  };

  const handleEnded = () => {
    if (endedRef.current) return;
    endedRef.current = true;
    if (loopRef.current) {
      if (kindRef.current === 'native') return; // native loop handles itself
      endedRef.current = false;
      seekTo(0);
      enginePlay();
      return;
    }
    saveProgress(file, displayRef.current, durationRef.current);
    if (settingsRef.current.autoplayNext && nextFile && onPlaySibling) {
      showToast(`Up next: ${nextFile.name}`);
      nextTimerRef.current = window.setTimeout(() => onPlaySibling(nextFile), 900);
    }
    setEnded(true);
    setPlaying(false);
  };

  const handleNativeError = () => {
    if (kindRef.current !== 'native') return;
    const code = videoRef.current?.error?.code ?? 0;
    if (attemptMoviFallback('This file can\'t be played natively by your browser — switching to the Movi engine…')) {
      return;
    }
    setBuffering(false);
    setError(
      code === 4
        ? 'Your browser could not load or decode this media (unsupported container/codec — common for HEVC 10-bit MKV).\n\nThe Movi engine (software decoding) usually fixes this — try it below.'
        : code === 3
          ? 'The video stream stopped because of a decoding error.\n\nTry the Movi engine below.'
          : 'Playback failed to load this file. The Drive link may have expired or the file may not be shared.\n\nTry the Movi engine below, or open the file in Google Drive.',
    );
  };

  const cueStyle = {
    '--cue-size': `${Math.round(21 * settings.subtitles.scale)}px`,
    '--cue-color': settings.subtitles.color,
    '--cue-bg': settings.subtitles.background ? 'rgba(0,0,0,0.78)' : 'transparent',
  } as CSSProperties;

  const bufferedAhead = (() => {
    if (!duration) return 0;
    for (const r of bufferedRanges) {
      if (currentTime >= r.start && currentTime <= r.end) return Math.max(0, r.end - currentTime);
    }
    return 0;
  })();

  const controlsVisible = settings.controlsAutohide ? showControls : true;

  const currentAudioLabel = ((): string => {
    if (kind === 'movi') {
      const a = moviAudios.find((x) => x.id === selectedAudioId) ?? moviAudios[0];
      return a ? `${a.label} (${a.lang || 'und'}${a.codec ? ` · ${a.codec.toUpperCase()}` : ''})` : '—';
    }
    const a = mediaInfo?.audios[0];
    return a ? `${a.name ?? `Track ${a.number}`} (${a.language ?? 'und'}${a.codec ? ` · ${a.codec.toUpperCase()}` : ''})` : '—';
  })();
  const currentSubLabel =
    selectedSub.type === 'sidecar' ? (sidecarTracks[selectedSub.index]?.label ?? 'Sidecar') :
    selectedSub.type === 'native' ? (nativeTracks[selectedSub.index]?.label ?? 'Embedded') :
    selectedSub.type === 'movi' ? (moviSubs.find((s) => s.id === selectedSub.id)?.label ?? 'Embedded') : 'Off';

  const videoLabel = moviVideo && kind === 'movi'
    ? `${moviVideo.codec.toUpperCase()}${moviVideo.width ? ` ${moviVideo.width}×${moviVideo.height}` : ''}`
    : mediaInfo?.video?.codec
      ? `${mediaInfo.video.codec.toUpperCase()} ${mediaInfo.video.width ?? ''}×${mediaInfo.video.height ?? ''}`
      : null;

  const q = (() => { void statsTick; try { const v = videoRef.current as unknown as { getVideoPlaybackQuality?: () => { droppedVideoFrames: number; totalVideoFrames: number } } | null; return v?.getVideoPlaybackQuality?.(); } catch { return undefined; } })();

  const mediaFilter = brightness !== 1 ? `brightness(${brightness})` : undefined;

  return (
    <div
      ref={containerRef}
      className={cx(
        'ndp-no-select group/player relative aspect-video w-full overflow-hidden bg-black',
        controlsVisible ? 'cursor-auto' : 'cursor-none',
      )}
      style={cueStyle}
      onPointerMove={pokeControls}
      onClickCapture={(e) => {
        const b = (e.target as HTMLElement).closest('button');
        if (b) setTimeout(() => b.blur(), 0);
      }}
    >
      {/* Movi engine surface (MKV files) */}
      <canvas
        ref={canvasRef}
        width={1280}
        height={720}
        className={cx('absolute inset-0 h-full w-full object-contain', kind !== 'movi' && 'hidden')}
        style={{ filter: mediaFilter }}
      />
      {/* Movi subtitle overlay */}
      <div
        ref={subsOverlayRef}
        className={cx('ndp-movi-subs absolute inset-x-0 bottom-[15%] z-[6] px-6', kind !== 'movi' && 'hidden')}
      />
      {/* Native engine surface (MP4/WebM) */}
      <video
        ref={videoRef}
        className={cx('ndp-captions absolute inset-0 h-full w-full object-contain', kind === 'movi' && 'hidden')}
        style={{ filter: mediaFilter }}
        playsInline
        preload="auto"
        crossOrigin={file.source === 'demo' ? 'anonymous' : undefined}
        onClick={(e) => e.stopPropagation()}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onProgress={() => setBufferedRanges(readBuffered())}
        onPlay={() => {
          setPlaying(true);
          setBuffering(false);
          readyRef.current = true;
          pokeControls();
        }}
        onPause={() => {
          setPlaying(false);
          if (durationRef.current > 0) saveProgress(file, displayRef.current, durationRef.current);
        }}
        onWaiting={() => setBuffering(true)}
        onStalled={() => setBuffering(true)}
        onCanPlay={() => { setBuffering(false); readyRef.current = true; setBufferedRanges(readBuffered()); }}
        onPlaying={() => setBuffering(false)}
        onSeeking={() => setBuffering(true)}
        onSeeked={() => { setBuffering(false); setBufferedRanges(readBuffered()); }}
        onError={handleNativeError}
        onEnded={handleEnded}
      >
        {sidecarTracks.map((t, i) => (
          <track key={`${t.srcUrl}-${i}`} kind="subtitles" label={`ndp-sidecar-${i}`} srcLang="und" src={t.srcUrl} />
        ))}
      </video>
      {/* Hidden video used only as the Picture-in-Picture source for canvas (Movi) playback */}
      <video ref={pipVideoRef} className="hidden" muted playsInline />

      {/* Gesture surface */}
      <div
        className="absolute inset-0"
        onClick={handleSurfaceClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        style={{ touchAction: 'none' }}
      >
        <div
          className="pointer-events-none absolute inset-y-0 left-0 w-1/3"
          onDoubleClick={(e) => e.stopPropagation()}
        />
      </div>

      {/* Center feedback */}
      {feedback && (
        <div key={feedback.id} className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="flex h-20 w-20 flex-col items-center justify-center rounded-full bg-black/60 text-white animate-fade-in">
            {feedback.kind === 'play' && <Play className="h-9 w-9 fill-current" />}
            {feedback.kind === 'pause' && <Pause className="h-9 w-9 fill-current" />}
            {feedback.kind === 'back' && <RotateCcw className="h-8 w-8" />}
            {feedback.kind === 'forward' && <RotateCcw className="h-8 w-8 -scale-x-100" />}
            {feedback.text && <span className="mt-0.5 text-xs font-semibold">{feedback.text}</span>}
          </div>
        </div>
      )}
      {touchFeedback && (
        <div className="pointer-events-none absolute inset-x-0 top-16 flex justify-center">
          <div className="rounded-full bg-black/75 px-4 py-1.5 text-sm font-semibold text-white">
            {touchFeedback.icon === 'seek' ? `Seek to ${touchFeedback.text}` : touchFeedback.icon === 'volume' ? `Volume ${touchFeedback.text}` : `Brightness ${touchFeedback.text}`}
          </div>
        </div>
      )}

      {/* Buffering */}
      {buffering && !error && !ended && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/30">
          <Loader2 className="h-12 w-12 animate-spin text-rose-500" />
          <p className="text-sm font-medium text-zinc-200">
            {kind === 'movi'
              ? moviEngineLoading
                ? 'Loading the Movi engine…'
                : decoderActive === 'software'
                  ? 'Starting software decoder…'
                  : 'Streaming via Movi engine…'
              : 'Loading…'}
          </p>
          <p className="max-w-sm px-4 text-center text-xs text-zinc-400">
            {kind === 'movi'
              ? moviEngineLoading
                ? 'The engine (~12 MB) downloads once and is then cached. Playback itself streams only the parts being played (HTTP Range).'
                : 'Reading only the pieces being played (HTTP Range) — the whole file is never downloaded.'
              : 'Reading only the pieces being played (HTTP Range).'}
          </p>
        </div>
      )}

      {/* Big play (paused at start) */}
      {!playing && !buffering && !error && !ended && currentTime < 1 && (
        <button
          type="button"
          aria-label="Play"
          onClick={togglePlay}
          className="absolute inset-0 flex items-center justify-center"
        >
          <span className="flex h-20 w-20 items-center justify-center rounded-full bg-rose-600 text-white shadow-2xl transition hover:scale-105 hover:bg-rose-500">
            <Play className="ml-1 h-10 w-10 fill-current" />
          </span>
        </button>
      )}

      {/* Toast */}
      {toast && (
        <div className="pointer-events-none absolute inset-x-0 top-14 flex justify-center px-4">
          <div className="max-w-lg rounded-full bg-zinc-900/95 px-4 py-2 text-center text-sm text-zinc-100 shadow-xl ring-1 ring-white/15 animate-fade-in">
            {toast}
          </div>
        </div>
      )}

      {/* Top bar */}
      <div
        className={cx(
          'absolute inset-x-0 top-0 flex items-center gap-2 bg-black/55 px-3 py-2 backdrop-blur-sm transition-opacity duration-200',
          controlsVisible || openMenu ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        {onBack && (
          <IconBtn title="Back to library" onClick={onBack}>
            <span className="text-lg leading-none">←</span>
          </IconBtn>
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-white">{file.name}</p>
          <p className="truncate text-xs text-zinc-300">
            {kind === 'native'
              ? 'Native streaming (Range)'
              : `Movi engine · Range streaming${isSoftware ? ' · software decoding' : ' · hardware decoding'}`}
            {videoLabel ? ` · ${videoLabel}` : ''}
          </p>
        </div>
        {kind === 'movi' && (
          <button
            type="button"
            title={`Decoder: ${isSoftware ? 'Software (FFmpeg WASM)' : 'Hardware (WebCodecs)'}. Click to switch to ${isSoftware ? 'Auto (hardware first)' : 'Software'} decoding.`}
            onClick={toggleDecoderQuick}
            className={cx(
              'flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold ring-1 transition',
              isSoftware
                ? 'bg-amber-500/20 text-amber-200 ring-amber-400/40 hover:bg-amber-500/30'
                : 'bg-white/10 text-zinc-100 ring-white/15 hover:bg-white/20',
            )}
          >
            <Cpu className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{isSoftware ? 'Software decode' : 'Hardware decode'}</span>
            <span className="sm:hidden">{isSoftware ? 'SW' : 'HW'}</span>
          </button>
        )}
        <IconBtn title="Add bookmark here (B)" active={bookmarks.length > 0} onClick={addBookmarkAtCurrent}>
          <Bookmark className="h-5 w-5" />
        </IconBtn>
        <IconBtn title="Capture screenshot (I)" onClick={() => void captureScreenshot()}>
          <Camera className="h-5 w-5" />
        </IconBtn>
        <IconBtn title="Statistics" active={statsOpen} onClick={() => setStatsOpen((o) => !o)}>
          <Activity className="h-5 w-5" />
        </IconBtn>
      </div>

      {/* Stats overlay */}
      {statsOpen && (
        <div className="absolute left-3 top-16 z-20 w-72 max-w-[calc(100vw-24px)] rounded-xl bg-black/80 p-3 font-mono text-[11px] leading-5 text-zinc-200 ring-1 ring-white/15 backdrop-blur">
          <div className="mb-1 flex items-center justify-between font-sans text-xs font-bold text-white">
            <span>Playback stats</span>
            <button type="button" aria-label="Close stats" onClick={() => setStatsOpen(false)}><X className="h-4 w-4" /></button>
          </div>
          <p>Engine: {kind === 'movi' ? `Movi (${decoderActive}${kind === 'movi' ? ` · ${isSoftware ? 'software decode' : 'hardware decode'}` : ''})` : 'Native'}</p>
          <p>Source codec: {videoLabel ?? 'probing…'}</p>
          <p>Source bitrate: {formatBitrate(mediaInfo?.video?.bitrate ?? undefined)}</p>
          <p>Audio: {currentAudioLabel}</p>
          <p>Subtitles: {currentSubLabel}</p>
          <p>Position: {formatDuration(currentTime)} / {formatDuration(duration)}</p>
          <p>Buffered ahead: {formatDuration(bufferedAhead)}</p>
          {q && <p>Frames dropped: {q.droppedVideoFrames} / {q.totalVideoFrames}</p>}
          <p className="mt-1 border-t border-white/10 pt-1 text-zinc-400">
            MSE HEVC: {caps ? (caps.mseHevc || caps.mseHevc10 ? 'yes' : 'no') : '…'} · WebCodecs HEVC-HW: {caps ? (caps.decodeHevc10 || caps.decodeHevc ? 'yes' : 'no') : '…'}
          </p>
        </div>
      )}

      {/* Menus */}
      {openMenu === 'settings' && (
        <div className="absolute bottom-24 right-3 z-20 w-80 max-w-[calc(100vw-24px)] rounded-2xl bg-zinc-950/95 p-4 shadow-2xl ring-1 ring-white/15 backdrop-blur animate-fade-in max-h-[70%] overflow-y-auto">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Player settings</h3>
            <button type="button" aria-label="Close settings" onClick={() => setOpenMenu(null)}><X className="h-4 w-4 text-zinc-300" /></button>
          </div>

          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Engine</p>
          <div className="mb-3 grid grid-cols-2 gap-1.5">
            {(['movi', 'native'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => switchEngineManual(k)}
                className={cx('rounded-lg px-2 py-2 text-xs font-semibold ring-1 transition',
                  kind === k ? 'bg-rose-600 text-white ring-rose-500' : 'bg-white/5 text-zinc-200 ring-white/10 hover:bg-white/10')}
              >
                {k === 'movi' ? 'Movi engine' : 'Native stream'}
              </button>
            ))}
          </div>

          {kind === 'movi' && (
            <>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Decoder</p>
              <div className="mb-1 grid grid-cols-2 gap-1.5">
                {(['auto', 'software'] as const).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => switchDecoder(d)}
                    className={cx('rounded-lg px-2 py-2 text-xs font-semibold ring-1 transition',
                      decoderActive === d ? 'bg-rose-600 text-white ring-rose-500' : 'bg-white/5 text-zinc-200 ring-white/10 hover:bg-white/10')}
                  >
                    {d === 'auto' ? 'Auto · hardware first' : 'Software (WASM)'}
                  </button>
                ))}
              </div>
              <p className="mb-3 text-[11px] leading-relaxed text-zinc-500">
                {isSoftware
                  ? 'Software decoding is active for this file (FFmpeg WebAssembly).'
                  : 'Hardware decoding (WebCodecs) is active. If playback stalls, the player retries with software decoding automatically.'}
              </p>
              {moviAudios.length > 1 && (
                <>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Audio track</p>
                  <div className="mb-3 space-y-1">
                    {moviAudios.map((a) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => selectAudioTrack(a.id)}
                        className="flex w-full items-center justify-between rounded-lg bg-white/5 px-2.5 py-1.5 text-left text-xs text-zinc-200 ring-1 ring-white/10 hover:bg-white/10"
                      >
                        <span>{a.label} <span className="text-zinc-400">· {a.lang || 'und'} · {a.codec.toUpperCase()}</span></span>
                        {selectedAudioId === a.id && <Check className="h-3.5 w-3.5 text-rose-400" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {kind === 'native' && mediaInfo && mediaInfo.audios.length > 1 && (
            <div className="mb-3">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Audio track</p>
              <p className="rounded-lg bg-white/5 px-3 py-2 text-xs leading-relaxed text-zinc-300 ring-1 ring-white/10">
                Native playback can&apos;t switch audio tracks. Switch to the <b>Movi engine</b> above to choose tracks —
                your preferred language ({settings.preferredAudio}) is applied automatically there.
                Tracks in this file: {mediaInfo.audios.map((a) => `${a.name ?? `Track ${a.number}`} (${a.language ?? 'und'})`).join(', ')}.
              </p>
            </div>
          )}

          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Speed</p>
          <div className="mb-3 flex flex-wrap gap-1.5">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setRate(s)}
                className={cx('rounded-lg px-2.5 py-1.5 text-xs font-semibold ring-1',
                  rate === s ? 'bg-rose-600 text-white ring-rose-500' : 'bg-white/5 text-zinc-200 ring-white/10 hover:bg-white/10')}
              >
                {s}×
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between rounded-lg bg-white/5 px-3 py-2 ring-1 ring-white/10">
            <span className="text-xs font-medium text-zinc-200">Ambient glow</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.ambient}
              onClick={() => setSettings({ ambient: !settings.ambient })}
              className={cx('h-5 w-9 rounded-full p-0.5 transition', settings.ambient ? 'bg-rose-600' : 'bg-zinc-600')}
            >
              <span className={cx('block h-4 w-4 rounded-full bg-white transition-transform', settings.ambient && 'translate-x-4')} />
            </button>
          </div>
          <div className="mt-2 flex items-center justify-between rounded-lg bg-white/5 px-3 py-2 ring-1 ring-white/10">
            <span className="text-xs font-medium text-zinc-200">Auto-hide controls while playing</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.controlsAutohide}
              onClick={() => setSettings({ controlsAutohide: !settings.controlsAutohide })}
              className={cx('h-5 w-9 rounded-full p-0.5 transition', settings.controlsAutohide ? 'bg-rose-600' : 'bg-zinc-600')}
            >
              <span className={cx('block h-4 w-4 rounded-full bg-white transition-transform', settings.controlsAutohide && 'translate-x-4')} />
            </button>
          </div>
          <p className="mt-3 text-[11px] leading-relaxed text-zinc-500">
            Both engines stream from Google Drive with HTTP Range requests and only read the parts being played —
            the whole MKV is never downloaded. The Movi engine demuxes and decodes in your browser (hardware
            WebCodecs where possible, FFmpeg WASM software otherwise) and renders embedded subtitles including ASS.
          </p>
        </div>
      )}

      {openMenu === 'subs' && (
        <div className="absolute bottom-24 right-3 z-20 w-72 max-w-[calc(100vw-24px)] rounded-2xl bg-zinc-950/95 p-3 shadow-2xl ring-1 ring-white/15 backdrop-blur animate-fade-in max-h-[70%] overflow-y-auto">
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="text-sm font-bold text-white">Subtitles</h3>
            <button type="button" aria-label="Close subtitles" onClick={() => setOpenMenu(null)}><X className="h-4 w-4 text-zinc-300" /></button>
          </div>
          <button
            type="button"
            onClick={() => { chooseSub({ type: 'off' }); setOpenMenu(null); }}
            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm text-zinc-200 hover:bg-white/10"
          >
            <span>Off</span>
            {selectedSub.type === 'off' && <Check className="h-4 w-4 text-rose-400" />}
          </button>
          {kind === 'movi' && moviSubs.map((t) => (
            <button
              key={`m-${t.id}`}
              type="button"
              onClick={() => { chooseSub({ type: 'movi', id: t.id }); setOpenMenu(null); }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm text-zinc-200 hover:bg-white/10"
            >
              <span>{t.label || 'Embedded'} <span className="text-xs text-zinc-500">({t.lang || 'und'} · {t.codec.toUpperCase()})</span></span>
              {selectedSub.type === 'movi' && selectedSub.id === t.id && <Check className="h-4 w-4 text-rose-400" />}
            </button>
          ))}
          {sidecarTracks.map((t, i) => (
            <button
              key={i}
              type="button"
              onClick={() => { chooseSub({ type: 'sidecar', index: i }); setOpenMenu(null); }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm text-zinc-200 hover:bg-white/10"
            >
              <span>{t.label} <span className="text-xs text-zinc-500">(.{t.ext} sidecar)</span></span>
              {selectedSub.type === 'sidecar' && selectedSub.index === i && <Check className="h-4 w-4 text-rose-400" />}
            </button>
          ))}
          {kind === 'native' && nativeTracks.map((t, i) => (
            <button
              key={`n-${i}`}
              type="button"
              onClick={() => { chooseSub({ type: 'native', index: i }); setOpenMenu(null); }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-sm text-zinc-200 hover:bg-white/10"
            >
              <span>{t.label || 'Embedded'} <span className="text-xs text-zinc-500">({t.lang || 'embedded'})</span></span>
              {selectedSub.type === 'native' && selectedSub.index === i && <Check className="h-4 w-4 text-rose-400" />}
            </button>
          ))}
          {kind === 'native' && mediaInfo && mediaInfo.subtitles.length > nativeTracks.length && (
            <div className="mt-2 px-2.5">
              <p className="text-xs leading-relaxed text-zinc-400">
                This file also contains {mediaInfo.subtitles.length - nativeTracks.length} embedded subtitle track(s)
                {mediaInfo.subtitles.slice(nativeTracks.length).map((s) => ` (${s.language ?? 'und'}${s.codec ? ` · ${s.codec}` : ''})`).join(',')}
                {' '}that native playback can&apos;t render. The <span className="text-zinc-200">Movi engine</span> above renders them (including ASS).
              </p>
            </div>
          )}
          {sidecarTracks.length === 0 && moviSubs.length === 0 && nativeTracks.length === 0 && (
            <p className="px-2.5 py-2 text-xs leading-relaxed text-zinc-400">
              No subtitles found. Put a matching <span className="text-zinc-200">.srt / .vtt / .ass</span> file with the same name next to the video in Drive.
              Embedded MKV subtitle tracks are rendered automatically by the Movi engine.
            </p>
          )}
          {selectedSub.type !== 'off' && (
            <p className="mt-2 px-2.5 text-[11px] text-zinc-500">Style, size &amp; color: Settings → Subtitles.</p>
          )}
        </div>
      )}

      {openMenu === 'bookmarks' && (
        <div className="absolute bottom-24 right-3 z-20 w-72 max-w-[calc(100vw-24px)] rounded-2xl bg-zinc-950/95 p-3 shadow-2xl ring-1 ring-white/15 backdrop-blur animate-fade-in max-h-[70%] overflow-y-auto">
          <div className="mb-2 flex items-center justify-between px-1">
            <h3 className="text-sm font-bold text-white">Bookmarks</h3>
            <button type="button" aria-label="Close bookmarks" onClick={() => setOpenMenu(null)}><X className="h-4 w-4 text-zinc-300" /></button>
          </div>
          <button
            type="button"
            onClick={addBookmarkAtCurrent}
            className="mb-1 flex w-full items-center gap-2 rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-500"
          >
            <Bookmark className="h-4 w-4" /> Bookmark at {formatDuration(displayRef.current)}
          </button>
          {bookmarks.length === 0 && <p className="px-2 py-2 text-xs text-zinc-400">No bookmarks yet. Press <b>B</b> while watching to save moments.</p>}
          {bookmarks.map((b) => (
            <div key={b} className="flex items-center gap-1 rounded-lg px-1.5 py-1 hover:bg-white/5">
              <button type="button" className="flex-1 text-left text-sm text-zinc-200" onClick={() => { seekTo(b); setOpenMenu(null); }}>
                {formatDuration(b)}
              </button>
              <button
                type="button"
                aria-label={`Delete bookmark ${formatDuration(b)}`}
                onClick={() => removeBookmark(file.key, b)}
                className="rounded p-1 text-zinc-400 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {shortcutsOpen && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/70 p-4" onClick={() => setShortcutsOpen(false)}>
          <div className="w-full max-w-sm rounded-2xl bg-zinc-950 p-5 ring-1 ring-white/15" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold text-white">Keyboard shortcuts</h3>
              <button type="button" aria-label="Close shortcuts" onClick={() => setShortcutsOpen(false)}><X className="h-4 w-4 text-zinc-300" /></button>
            </div>
            <dl className="space-y-1.5 text-sm text-zinc-300">
              {[
                ['Space / K', 'Play / pause'], ['← →', 'Seek ∓10s'], ['J / L', 'Seek ∓10s'],
                ['↑ ↓', 'Volume'], ['M', 'Mute'], ['F', 'Fullscreen'], ['P', 'Picture-in-picture'],
                ['I', 'Screenshot'], ['B', 'Bookmark now'], ['[ ]', 'Slower / faster'], ['?', 'This panel'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-3">
                  <dt className="rounded bg-white/10 px-2 py-0.5 font-mono text-xs text-white">{k}</dt>
                  <dd className="text-right">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}

      {/* Error overlay */}
      {error && (
        <div className="absolute inset-0 z-30 flex overflow-y-auto bg-black/85 p-4">
          <div className="m-auto w-full max-w-xl rounded-2xl bg-zinc-950 p-6 text-center ring-1 ring-white/15">
            <AlertTriangle className="mx-auto h-10 w-10 text-amber-400" />
            <h3 className="mt-3 text-base font-bold text-white">Playback problem</h3>
            <p className="mt-2 whitespace-pre-line text-left text-sm leading-relaxed text-zinc-300">{error}</p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              {kind === 'native' && (
                <button type="button" onClick={() => { setError(null); switchEngineManual('movi'); }} className="rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500">
                  Try the Movi engine
                </button>
              )}
              {kind === 'movi' && decoderActive === 'auto' && (
                <button type="button" onClick={() => { setError(null); void startMovi('software', displayRef.current); }} className="rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500">
                  Try software decoding
                </button>
              )}
              {kind === 'movi' && !isMkvFile && (
                <button type="button" onClick={() => { setError(null); switchEngineManual('native'); }} className="rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/20 hover:bg-white/20">
                  Try Native streaming
                </button>
              )}
              {file.webViewLink && (
                <a href={file.webViewLink} target="_blank" rel="noreferrer" className="rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/20 hover:bg-white/20">
                  Open in Google Drive
                </a>
              )}
              {onOpenInDrive && (
                <button type="button" onClick={onOpenInDrive} className="rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/20 hover:bg-white/20">
                  Open in Google Drive
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Ended overlay */}
      {ended && !error && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/70 p-4 text-center">
          <p className="text-lg font-bold text-white">Finished</p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => { endedRef.current = false; setEnded(false); seekTo(0); enginePlay(); }}
              className="flex items-center gap-2 rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500"
            >
              <RotateCcw className="h-4 w-4" /> Replay
            </button>
            {nextFile && onPlaySibling && (
              <button
                type="button"
                onClick={() => onPlaySibling(nextFile)}
                className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/20 hover:bg-white/20"
              >
                <SkipForward className="h-4 w-4" /> Next: {nextFile.name}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bottom controls */}
      <div
        className={cx(
          'absolute inset-x-0 bottom-0 bg-black/55 px-3 pb-2 pt-1 backdrop-blur-sm transition-opacity duration-200',
          controlsVisible || openMenu || pausedUi() ? 'opacity-100' : 'pointer-events-none opacity-0',
        )}
      >
        <SeekBar duration={duration} current={currentTime} buffered={bufferedRanges} bookmarks={bookmarks} onSeek={seekTo} />
        <div className="flex items-center gap-1">
          <IconBtn title={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={togglePlay}>
            {playing ? <Pause className="h-6 w-6 fill-current" /> : <Play className="h-6 w-6 fill-current" />}
          </IconBtn>
          <IconBtn title="Previous" disabled={!prevFile || !onPlaySibling} onClick={() => prevFile && onPlaySibling?.(prevFile)}>
            <SkipBack className="h-5 w-5" />
          </IconBtn>
          <IconBtn title="Next" disabled={!nextFile || !onPlaySibling} onClick={() => nextFile && onPlaySibling?.(nextFile)}>
            <SkipForward className="h-5 w-5" />
          </IconBtn>

          <div className="group/vol flex items-center">
            <IconBtn title={muted ? 'Unmute (M)' : 'Mute (M)'} onClick={toggleMute}>
              {muted || volume === 0 ? <VolumeX className="h-5 w-5" /> : volume < 0.5 ? <Volume1 className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </IconBtn>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => changeVolume(Number(e.target.value))}
              className="ndp-range w-0 opacity-0 transition-all duration-200 group-hover/vol:w-20 group-hover/vol:opacity-100"
              aria-label="Volume"
            />
          </div>

          <div className="ml-1 whitespace-nowrap text-xs font-medium text-zinc-200 sm:text-sm">
            {formatDuration(currentTime)} <span className="text-zinc-500">/</span> {formatDuration(duration)}
            {rate !== 1 && <span className="ml-1.5 rounded bg-white/15 px-1 py-0.5 text-[10px] font-bold">{rate}×</span>}
          </div>

          <div className="flex-1" />

          <IconBtn title={`Loop ${loop ? 'on' : 'off'}`} active={loop} onClick={() => setLoop((o) => !o)}>
            <Repeat className="h-5 w-5" />
          </IconBtn>
          <IconBtn
            title="Subtitles"
            active={selectedSub.type !== 'off'}
            onClick={() => setOpenMenu((m) => (m === 'subs' ? null : 'subs'))}
          >
            <Captions className="h-5 w-5" />
          </IconBtn>
          <IconBtn title="Bookmarks (B)" active={openMenu === 'bookmarks'} onClick={() => setOpenMenu((m) => (m === 'bookmarks' ? null : 'bookmarks'))}>
            <Bookmark className="h-5 w-5" />
          </IconBtn>
          <IconBtn title="Settings" active={openMenu === 'settings'} onClick={() => setOpenMenu((m) => (m === 'settings' ? null : 'settings'))}>
            <SettingsIcon className="h-5 w-5" />
          </IconBtn>
          <IconBtn title="Picture-in-picture (P)" active={isPip} onClick={() => void togglePip()}>
            <PictureInPicture2 className="h-5 w-5" />
          </IconBtn>
          <IconBtn title="Fullscreen (F)" onClick={toggleFullscreen}>
            {isFullscreen ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
          </IconBtn>
        </div>
      </div>
    </div>
  );

  function pausedUi(): boolean {
    return !playing && !buffering;
  }
}
