import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  Activity, AlertTriangle, Bookmark, Camera, Captions, Check, Loader2, Maximize, Minimize,
  Pause, PictureInPicture2, Play, Repeat, RotateCcw, Settings as SettingsIcon, SkipBack,
  SkipForward, Trash2, Volume1, Volume2, VolumeX, X,
} from 'lucide-react';
import type { MediaInfo, PlayableFile, SidecarSubtitle, TranscodeMode } from '../lib/types';
import { useAppStore } from '../lib/store';
import { streamUrl } from '../lib/drive';
import { TranscodeEngine, UnsupportedMimeError } from '../lib/transcodeEngine';
import { probeMedia } from '../lib/mediaProbe';
import { detectCapabilities, explainHevc, getCapabilities } from '../lib/capabilities';
import type { Capabilities } from '../lib/capabilities';
import { toVtt } from '../lib/subtitles';
import { clamp, cx, extOf, formatBitrate, formatDuration, prettyTitle } from '../lib/utils';
import { pickPreferredAudio, trackMatchesLang } from '../lib/trackPrefs';

type SubSelection = { type: 'off' } | { type: 'sidecar'; index: number } | { type: 'native'; index: number };

interface VideoPlayerProps {
  file: PlayableFile;
  sidecars?: SidecarSubtitle[];
  siblings?: PlayableFile[];
  onPlaySibling?: (f: PlayableFile) => void;
  onOpenInDrive?: () => void;
  onBack?: () => void;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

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

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const engineRef = useRef<TranscodeEngine | null>(null);
  const sessionRef = useRef(0);
  const offsetRef = useRef(0);
  const durationRef = useRef(file.durationSec ?? 0);
  const displayRef = useRef(0);
  const readyRef = useRef(false);
  const userPausedRef = useRef(false);
  const fallbackTriedRef = useRef(false);
  const triedModesRef = useRef<Set<TranscodeMode>>(new Set());
  const stallTimerRef = useRef<number | undefined>(undefined);
  const endedRef = useRef(false);
  const frameFailRef = useRef(false);
  const conversionDoneRef = useRef(false);
  const lastSaveRef = useRef(0);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const openMenuRef = useRef<string | null>(null);
  const statsOpenRef = useRef(false);
  const shortcutsOpenRef = useRef(false);
  const subManualRef = useRef(false);
  const toastTimerRef = useRef<number | undefined>(undefined);
  const nextTimerRef = useRef<number | undefined>(undefined);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const transcodeModeRef = useRef<TranscodeMode>(settings.transcodeMode);
  const selectedAudioRef = useRef<number | undefined>(undefined);
  const resumeAtRef = useRef(0);

  // Initial resume position (read once).
  useMemo(() => {
    const entry = useAppStore.getState().progress[file.key];
    if (entry && entry.position > 10 && entry.duration > 0 && entry.position < entry.duration - 20) {
      resumeAtRef.current = entry.position;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.key]);

  const [engineKind, setEngineKind] = useState<'native' | 'transcode'>('native');
  const [transcodeMode, setTranscodeMode] = useState<TranscodeMode>(settings.transcodeMode);
  const [offset, setOffset] = useState(0);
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
  const [transcodeProcessed, setTranscodeProcessed] = useState(0);
  const [conversionDone, setConversionDone] = useState(false);
  const [mediaInfo, setMediaInfo] = useState<MediaInfo | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [sidecarTracks, setSidecarTracks] = useState<SidecarTrack[]>([]);
  const [nativeTracks, setNativeTracks] = useState<Array<{ label: string; lang: string; kind: string }>>([]);
  const [selectedSub, setSelectedSub] = useState<SubSelection>(() => {
    if (settings.defaultSubtitles === 'off') return { type: 'off' };
    if (sidecars && sidecars.length > 0) {
      const en = sidecars.findIndex((s) => /english/i.test(s.langLabel) || trackMatchesLang({ name: s.name }, 'en'));
      return { type: 'sidecar', index: en >= 0 ? en : 0 };
    }
    return { type: 'off' };
  });
  const chooseSub = (s: SubSelection) => {
    subManualRef.current = true;
    setSelectedSub(s);
  };
  const [selectedAudio, setSelectedAudio] = useState<number | undefined>(undefined);
  const [chosenAudioLabel, setChosenAudioLabel] = useState<string | undefined>(undefined);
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
  const showFeedback = (kind: 'play' | 'pause' | 'back' | 'forward', text?: string) => {
    const id = Date.now();
    setFeedback({ id, kind, text });
    window.setTimeout(() => setFeedback((f) => (f && f.id === id ? null : f)), 550);
  };

  const readBuffered = (): BufferedRange[] => {
    const v = videoRef.current;
    if (!v || v.buffered.length === 0) return [];
    const off = offsetRef.current;
    const ranges: BufferedRange[] = [];
    for (let i = 0; i < v.buffered.length; i++) {
      ranges.push({ start: v.buffered.start(i) + off, end: v.buffered.end(i) + off });
    }
    return ranges;
  };

  // ---------- Engine control ----------

  const handleTranscodeFailure = (err: Error, mode: TranscodeMode, at: number, session: number) => {
    if (sessionRef.current !== session) return;
    window.clearInterval(stallTimerRef.current);
    const other: TranscodeMode = mode === 'remux' ? 'h264' : 'remux';
    if (!triedModesRef.current.has(other)) {
      triedModesRef.current.add(other);
      showToast(
        mode === 'remux'
          ? 'Packet-copy streaming did not produce video in this browser — switching to H.264 transcode…'
          : 'H.264 transcode did not produce video in this browser — trying packet-copy remux…',
      );
      startTranscode(other, at);
      return;
    }
    setBuffering(false);
    const isUnsupported = err instanceof UnsupportedMimeError;
    setError(
      (isUnsupported
        ? 'Your browser cannot play the transcoded stream. Try the H.264 transcode mode, or open the file in Google Drive / download it.\n\n'
        : `Compatibility streaming failed: ${err.message}\n\n`) + explainHevc(),
    );
  };

  const startTranscode = (mode: TranscodeMode, at: number) => {
    const video = videoRef.current;
    if (!video) return;
    const session = ++sessionRef.current;
    transcodeModeRef.current = mode;
    setTranscodeMode(mode);
    setEngineKind('transcode');
    setError(null);
    setEnded(false);
    endedRef.current = false;
    setBuffering(true);
    setConversionDone(false);
    conversionDoneRef.current = false;
    setTranscodeProcessed(at);
    setChosenAudioLabel(undefined);
    setOffset(at);
    offsetRef.current = at;
    frameFailRef.current = false;
    triedModesRef.current.add(mode);
    window.clearInterval(stallTimerRef.current);
    readyRef.current = false;
    setBufferedRanges([]);

    if (!engineRef.current) engineRef.current = new TranscodeEngine(url);
    const engine = engineRef.current;
    engine.attachVideo(video);
    const wasPaused = userPausedRef.current;
    const startupWatchdog = window.setTimeout(() => {
      if (sessionRef.current === session) {
        handleTranscodeFailure(new Error('Timed out starting the compatibility stream.'), mode, at, session);
      }
    }, 30_000);

    // Stall watchdog: some browsers accept the transcoded stream (or keep
    // the transcoder busy reading input) yet never produce a single video
    // frame — e.g. MSE reports a codec as supported but has no decoder
    // behind it (common for HEVC on Linux Chrome). Detect "no frames" and
    // "frozen playback" and fail over to the other transcode mode instead
    // of hanging forever.
    const stallStartedAt = Date.now();
    let firstFrameSeen = false;
    let lastCt = -1;
    let lastCtAt = Date.now();
    let lastProc = -1;
    let lastProcAt = Date.now();
    const stallTimer = window.setInterval(() => {
      if (sessionRef.current !== session) { window.clearInterval(stallTimer); return; }
      const v = videoRef.current;
      if (!v) return;
      const proc = (engineRef.current as unknown as { processedTime?: number } | null)?.processedTime ?? 0;
      if (proc > lastProc + 0.25) { lastProc = proc; lastProcAt = Date.now(); }
      const hasFrame = v.videoWidth > 0 && v.readyState >= 2;
      if (hasFrame) {
        if (!firstFrameSeen) { firstFrameSeen = true; lastCt = v.currentTime; lastCtAt = Date.now(); return; }
        if (v.currentTime > lastCt + 0.05) { lastCt = v.currentTime; lastCtAt = Date.now(); return; }
        if (!v.paused && !userPausedRef.current && Date.now() - lastCtAt > 7000 && Date.now() - lastProcAt > 7000) {
          window.clearInterval(stallTimer);
          handleTranscodeFailure(new Error('Video playback froze (no frames decoded) in this browser.'), mode, at, session);
        }
        return;
      }
      if (v.paused && userPausedRef.current) return; // user paused before first frame
      if (Date.now() - stallStartedAt > 12000) {
        window.clearInterval(stallTimer);
        handleTranscodeFailure(new Error('No video frames are being decoded by this browser.'), mode, at, session);
      }
    }, 1000);
    stallTimerRef.current = stallTimer;

    void engine
      .start(
        {
          startAt: at,
          mode,
          maxHeight: settingsRef.current.transcodeMaxHeight,
          audioTrackNumber: selectedAudioRef.current,
          preferredAudioLang: settingsRef.current.preferredAudio,
          durationSec: durationRef.current > 0 ? durationRef.current : undefined,
        },
        {
          onProgress: (t) => {
            if (sessionRef.current !== session) return;
            setTranscodeProcessed(t);
          },
          onTracksChosen: (t) => {
            if (sessionRef.current !== session) return;
            if (t.audioNumber !== undefined) {
              setSelectedAudio(t.audioNumber);
              selectedAudioRef.current = t.audioNumber;
            }
            if (t.audioLabel) setChosenAudioLabel(t.audioLabel);
          },
          onComplete: () => {
            if (sessionRef.current !== session) return;
            conversionDoneRef.current = true;
            setConversionDone(true);
          },
          onError: (e) => handleTranscodeFailure(e, mode, at, session),
        },
      )
      .then(async (objectUrl) => {
        window.clearTimeout(startupWatchdog);
        if (sessionRef.current !== session || !videoRef.current) return;
        // The engine attaches its MediaSource to the <video> itself (needed
        // for 'sourceopen'); only assign here if it hasn't happened.
        if (video.src !== objectUrl) {
          video.src = objectUrl;
          video.load();
        }
        if (wasPaused) {
          await engine.pause();
        } else {
          void video.play().catch(() => undefined);
        }
      })
      .catch((e: unknown) => {
        window.clearTimeout(startupWatchdog);
        if (sessionRef.current !== session) return;
        handleTranscodeFailure(e instanceof Error ? e : new Error(String(e)), mode, at, session);
      });
  };

  const startNative = (at: number) => {
    const video = videoRef.current;
    if (!video) return;
    sessionRef.current += 1;
    triedModesRef.current.clear();
    window.clearInterval(stallTimerRef.current);
    engineRef.current?.stop();
    setEngineKind('native');
    setError(null);
    setEnded(false);
    endedRef.current = false;
    setBuffering(true);
    setOffset(0);
    offsetRef.current = 0;
    readyRef.current = false;
    if (at > 0) pendingSeekRef.current = at;
    video.src = url;
    video.load();
    if (!userPausedRef.current) void video.play().catch(() => undefined);
  };

  /** Switch from a dead native attempt to the compatibility engine (once). */
  const fallbackToTranscode = (toastMsg: string): boolean => {
    if (fallbackTriedRef.current || settingsRef.current.enginePref === 'native') return false;
    fallbackTriedRef.current = true;
    showToast(toastMsg);
    triedModesRef.current.clear();
    startTranscode(settingsRef.current.transcodeMode, displayRef.current > 0 ? displayRef.current : resumeAtRef.current);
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
    if (engineKind === 'transcode') {
      userPausedRef.current = videoRef.current?.paused ?? false;
      startTranscode(transcodeModeRef.current, t);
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
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (ended) { seekTo(0); }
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
    let cancelled = false;
    const init = async () => {
      const pref = settingsRef.current.enginePref;
      const resume = resumeAtRef.current;
      if (pref === 'transcode') {
        userPausedRef.current = false;
        startTranscode(settingsRef.current.transcodeMode, resume);
        return;
      }
      if (pref === 'native') { startNative(resume); return; }
      // Auto: for MKV files, spend ~a few hundred ms probing codec +
      // capabilities first — on browsers with no HEVC/AV1 decoder this
      // skips the slow native-failure cycle and starts Compatibility
      // immediately (biggest first-start saving for anime libraries).
      const ext = extOf(file.name);
      const isMkv = ext === 'mkv' || (file.mimeType ?? '').includes('matroska');
      if (isMkv) {
        try {
          const [caps, info] = await Promise.all([
            getCapabilities().catch(() => null),
            probeMedia(url).catch(() => null),
          ]);
          if (cancelled || !videoRef.current) return;
          if (info) {
            setMediaInfo(info);
            if (info.durationSec) { durationRef.current = info.durationSec; setDuration(info.durationSec); }
          }
          if (caps) setCaps(caps);
          const codec = info?.video?.codec ?? null;
          // Chrome (Linux/Android/Windows) cannot demux Matroska in a
          // <video> element at all, so for MKV files there the native
          // attempt would only burn ~12s before the watchdog fallback.
          // Skip it and start the Compatibility stream immediately with
          // the best mode for this codec (copy/remux when MSE supports
          // the codec, H.264 encode otherwise).
          if (caps && !caps.nativeMatroska) {
            let mode: TranscodeMode = settingsRef.current.transcodeMode;
            if (codec === 'avc') mode = 'remux';
            else if (codec === 'hevc' && (caps.mseHevc || caps.mseHevc10)) mode = 'remux';
            else if (codec === 'av1' && caps.mseAv1) mode = 'remux';
            else if (codec === 'hevc' || codec === 'av1') mode = 'h264';
            fallbackTriedRef.current = true; // native skipped deliberately
            userPausedRef.current = false;
            showToast('This browser cannot play MKV files directly — starting the Compatibility stream.');
            startTranscode(mode, resume);
            return;
          }
          // Honor the preferred audio language: native playback always
          // uses the file's default track, so when the preferred-language
          // track exists but is not the first/default one, use the
          // Compatibility stream where the language choice can be applied
          // (still a zero-cost packet copy for AVC/HEVC/AV1 on Chrome).
          if (info && caps) {
            const preferred = pickPreferredAudio(info.audios, settingsRef.current.preferredAudio);
            const first = info.audios[0];
            if (preferred && first && preferred.number !== first.number) {
              let mode: TranscodeMode = settingsRef.current.transcodeMode;
              if (codec === 'avc') mode = 'remux';
              else if (codec === 'hevc' && (caps.mseHevc || caps.mseHevc10)) mode = 'remux';
              else if (codec === 'av1' && caps.mseAv1) mode = 'remux';
              else if (codec === 'hevc' || codec === 'av1') mode = 'h264';
              fallbackTriedRef.current = true; // native skipped deliberately
              userPausedRef.current = false;
              showToast(`Starting Compatibility stream so your preferred audio language is used.`);
              startTranscode(mode, resume);
              return;
            }
          }
          let nativeOk: boolean;
          if (codec === 'hevc') {
            nativeOk = !!(caps && (caps.decodeHevc || caps.decodeHevc10 || caps.nativeHevcInMp4 || caps.mseHevc || caps.mseHevc10));
          } else if (codec === 'av1') {
            nativeOk = !!(caps && (caps.decodeAv1 || caps.nativeAv1InMp4 || caps.mseAv1));
          } else if (codec === 'avc') {
            nativeOk = !!(caps && (caps.nativeMatroska || caps.mseAvc));
          } else {
            nativeOk = !!(caps && caps.nativeMatroska);
          }
          if (!nativeOk) {
            let mode: TranscodeMode = settingsRef.current.transcodeMode;
            if (codec === 'avc') mode = 'remux';
            else if (codec === 'hevc' && caps?.mseHevc) mode = 'remux';
            else if (codec === 'av1' && caps?.mseAv1) mode = 'remux';
            else if (codec === 'hevc' || codec === 'av1') mode = 'h264';
            fallbackTriedRef.current = true; // native skipped deliberately
            userPausedRef.current = false;
            showToast('Your browser lacks a decoder for this codec — starting the Compatibility stream directly.');
            startTranscode(mode, resume);
            return;
          }
        } catch { /* fall through to native */ }
      }
      if (!cancelled) startNative(resume);
    };
    void init();
    return () => {
      cancelled = true;
      sessionRef.current += 1;
      window.clearTimeout(nextTimerRef.current);
      window.clearInterval(stallTimerRef.current);
      engineRef.current?.stop();
      engineRef.current = null;
      const pos = displayRef.current;
      const dur = durationRef.current;
      if (pos > 0 && dur > 0) useAppStore.getState().saveProgress(file, pos, dur);
    };
    // Mount once per file (parent keys this component by file.key).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Startup watchdog: native engine that never becomes ready -> transcode.
  useEffect(() => {
    if (engineKind !== 'native') return;
    const t = window.setTimeout(() => {
      const v = videoRef.current;
      if (v && v.readyState < 2 && !readyRef.current && displayRef.current < 1 && !error) {
        if (!error) {
          fallbackToTranscode('Native playback is unavailable for this file — switching to Compatibility Transcode…');
        }
      }
    }, 12000);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engineKind, error]);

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
    reg('play', () => { void videoRef.current?.play().catch(() => undefined); });
    reg('pause', () => { videoRef.current?.pause(); });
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
    const onPip = () => setIsPip(document.pictureInPictureElement === v);
    v?.addEventListener('enterpictureinpicture', onPip);
    v?.addEventListener('leavepictureinpicture', onPip);
    return () => {
      document.removeEventListener('fullscreenchange', onFs);
      v?.removeEventListener('enterpictureinpicture', onPip);
      v?.removeEventListener('leavepictureinpicture', onPip);
    };
  }, []);

  // Persist rate / loop into the <video>.
  useEffect(() => { if (videoRef.current) videoRef.current.playbackRate = rate; }, [rate]);
  useEffect(() => { if (videoRef.current && engineKind === 'native') videoRef.current.loop = loop; }, [loop, engineKind]);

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

  // Enumerate native (embedded) text tracks.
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
  }, [engineKind, sidecarTracks.length]);

  // Apply subtitle selection.
  useEffect(() => {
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
  }, [selectedSub, sidecarTracks, nativeTracks, engineKind]);

  // Default subtitle choice (once, unless the user picked manually):
  // English embedded/sidecar track when the setting asks for it.
  useEffect(() => {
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
  const changeVolume = (v: number) => {
    const val = clamp(v, 0, 1);
    volumeRef.current = val;
    setVolume(val);
    setMuted(val === 0);
    if (videoRef.current) { videoRef.current.volume = val; videoRef.current.muted = val === 0; }
  };
  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    const next = !v.muted;
    v.muted = next;
    setMuted(next);
  };
  const cycleRate = (dir: 1 | -1) => {
    const i = SPEEDS.indexOf(rateRef.current);
    const next = SPEEDS[clamp(i + dir, 0, SPEEDS.length - 1)] ?? 1;
    setRate(next);
    showToast(`Speed ${next}×`);
  };
  const rateRef = useRef(1);
  useEffect(() => { rateRef.current = rate; }, [rate]);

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
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled) await v.requestPictureInPicture();
    } catch { showToast('Picture-in-picture is not available for this stream.'); }
  };

  const captureScreenshot = async () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) { showToast('No frame to capture yet.'); return; }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = v.videoWidth;
      canvas.height = v.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(v, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      if (!blob) throw new Error('empty');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${file.name.replace(/\.[a-z0-9]+$/i, '')}-${Math.round(displayRef.current)}s.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      showToast('Screenshot saved.');
    } catch {
      showToast('Screenshot blocked: the browser tainted the canvas (CORS). Demo videos and some Drive files allow it.');
    }
  };

  const addBookmarkAtCurrent = () => {
    addBookmark(file.key, displayRef.current);
    showToast(`Bookmark added at ${formatDuration(displayRef.current)}`);
  };

  const switchTranscodeMode = (mode: TranscodeMode) => {
    transcodeModeRef.current = mode;
    setOpenMenu(null);
    if (engineKind !== 'transcode') { switchEngineManual('transcode', mode); return; }
    userPausedRef.current = videoRef.current?.paused ?? false;
    startTranscode(mode, displayRef.current);
  };
  const switchEngineManual = (kind: 'native' | 'transcode', mode?: TranscodeMode) => {
    triedModesRef.current.clear();
    if (mode) transcodeModeRef.current = mode;
    setOpenMenu(null);
    if (kind === 'transcode') {
      userPausedRef.current = videoRef.current?.paused ?? false;
      startTranscode(mode ?? transcodeModeRef.current, displayRef.current);
    } else startNative(displayRef.current);
  };

  const selectAudioTrack = (trackNumber: number | undefined) => {
    selectedAudioRef.current = trackNumber;
    setSelectedAudio(trackNumber);
    setOpenMenu(null);
    if (engineKind === 'transcode') {
      userPausedRef.current = videoRef.current?.paused ?? false;
      startTranscode(transcodeModeRef.current, displayRef.current);
    } else {
      showToast('Audio track switching works in Compatibility Transcode mode.');
    }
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

  // ---------- Video element events ----------

  const handleLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    if (Number.isFinite(v.duration) && v.duration > 0) {
      if (engineKind === 'native') { durationRef.current = v.duration; setDuration(v.duration); }
    }
    // Some browsers (and headless Chromium) "play" an unsupported video
    // track as audio-only with videoWidth === 0 — detect and fall back.
    if (engineKind === 'native' && v.videoWidth === 0 && v.duration > 0) {
      fallbackToTranscode('Your browser cannot decode this video track (audio-only playback detected) — switching to Compatibility Transcode…');
      return;
    }
    if (pendingSeekRef.current > 0) {
      const target = pendingSeekRef.current;
      pendingSeekRef.current = 0;
      if (engineKind === 'native') v.currentTime = target;
    }
  };

  const handleTimeUpdate = () => {
    const v = videoRef.current;
    if (!v) return;
    readyRef.current = true;
    const disp = offsetRef.current + (v.currentTime || 0);
    displayRef.current = disp;
    setCurrentTime(disp);
    if (engineKind === 'native' && Number.isFinite(v.duration) && v.duration > 0) {
      durationRef.current = v.duration;
      setDuration(v.duration);
    }
    setBufferedRanges(readBuffered());
    const now = Date.now();
    if (now - lastSaveRef.current > 5000 && durationRef.current > 0) {
      lastSaveRef.current = now;
      saveProgress(file, disp, durationRef.current);
    }
    // Compatibility stream advancing with zero-size video = audio-only /
    // undecodable video frames. Fail loudly (remux retries as H.264).
    if (
      engineKind === 'transcode' && !frameFailRef.current &&
      v.videoWidth === 0 && (v.currentTime || 0) > 8
    ) {
      frameFailRef.current = true;
      handleTranscodeFailure(
        new Error('No video frames are being decoded by this browser (the timeline advances as audio only).'),
        transcodeModeRef.current,
        displayRef.current,
        sessionRef.current,
      );
      return;
    }
    const dur = durationRef.current;
    if (dur > 0 && disp >= dur - 0.35 && !endedRef.current) {
      if (v.ended || (engineKind === 'transcode' && conversionDoneRef.current)) handleEnded();
    }
  };

  const handleEnded = () => {
    if (endedRef.current) return;
    endedRef.current = true;
    if (loop && engineKind === 'transcode') {
      userPausedRef.current = false;
      startTranscode(transcodeModeRef.current, 0);
      return;
    }
    if (loop) return; // native loop handles itself
    saveProgress(file, displayRef.current, durationRef.current);
    if (settingsRef.current.autoplayNext && nextFile && onPlaySibling) {
      showToast(`Up next: ${nextFile.name}`);
      nextTimerRef.current = window.setTimeout(() => onPlaySibling(nextFile), 900);
    }
    setEnded(true);
    setPlaying(false);
  };

  const handleNativeError = () => {
    if (engineKind !== 'native') return;
    const code = videoRef.current?.error?.code ?? 0;
    if (fallbackToTranscode('This file can\'t be played natively by your browser — switching to Compatibility Transcode…')) {
      return;
    }
    setBuffering(false);
    setError(
      (code === 4
        ? 'Your browser could not load or decode this media (unsupported container/codec — common for HEVC 10-bit MKV).\n\n'
        : code === 3
          ? 'The video stream stopped because of a decoding error.\n\n'
          : 'Playback failed to load this file. The Drive link may have expired or the file may not be shared.\n\n') + explainHevc(),
    );
  };

  const cueStyle = {
    '--cue-size': `${Math.round(21 * settings.subtitles.scale)}px`,
    '--cue-color': settings.subtitles.color,
    '--cue-bg': settings.subtitles.background ? 'rgba(0,0,0,0.78)' : 'transparent',
  } as CSSProperties;

  const bufferedAhead =
    engineKind === 'transcode'
      ? Math.max(0, transcodeProcessed - currentTime)
      : (() => {
          const v = videoRef.current;
          if (!v || !duration) return 0;
          for (let i = 0; i < v.buffered.length; i++) {
            if (v.currentTime >= v.buffered.start(i) && v.currentTime <= v.buffered.end(i)) {
              return Math.max(0, v.buffered.end(i) - v.currentTime);
            }
          }
          return 0;
        })();

  const controlsVisible = settings.controlsAutohide ? showControls : true;

  const currentAudioLabel = ((): string => {
    if (chosenAudioLabel) return chosenAudioLabel;
    const a = mediaInfo?.audios.find((x) => x.number === selectedAudio) ?? mediaInfo?.audios[0];
    return a ? `${a.name ?? `Track ${a.number}`} (${a.language ?? 'und'}${a.codec ? ` · ${a.codec.toUpperCase()}` : ''})` : '—';
  })();
  const currentSubLabel =
    selectedSub.type === 'sidecar' ? (sidecarTracks[selectedSub.index]?.label ?? 'Sidecar') :
    selectedSub.type === 'native' ? (nativeTracks[selectedSub.index]?.label ?? 'Embedded') : 'Off';

  const q = (() => { void statsTick; try { const v = videoRef.current as unknown as { getVideoPlaybackQuality?: () => { droppedVideoFrames: number; totalVideoFrames: number } } | null; return v?.getVideoPlaybackQuality?.(); } catch { return undefined; } })();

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
      <video
        ref={videoRef}
        className="ndp-captions absolute inset-0 h-full w-full object-contain"
        style={{ filter: brightness !== 1 ? `brightness(${brightness})` : undefined }}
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
          engineRef.current?.resume();
          pokeControls();
        }}
        onPause={() => {
          setPlaying(false);
          void engineRef.current?.pause();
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
            {engineKind === 'transcode'
              ? transcodeProcessed > offset + 1
                ? `Transcoding from Drive… ${Math.round(bufferedAhead)}s ahead`
                : 'Starting compatibility stream…'
              : 'Loading…'}
          </p>
          {engineKind === 'transcode' && (
            <p className="max-w-sm px-4 text-center text-xs text-zinc-400">
              Reading only the pieces being played (HTTP Range). This can take a few seconds for HEVC files.
            </p>
          )}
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
            {engineKind === 'native' ? 'Native streaming (Range)' : `Compatibility Transcode · ${transcodeMode === 'remux' ? 'remux' : 'H.264 re-encode'}`}
            {mediaInfo?.video?.codec ? ` · ${mediaInfo.video.codec.toUpperCase()} ${mediaInfo.video.width ?? ''}×${mediaInfo.video.height ?? ''}` : ''}
          </p>
        </div>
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
          <p>Engine: {engineKind}{engineKind === 'transcode' ? ` (${transcodeMode})` : ''}</p>
          <p>Source codec: {mediaInfo?.video?.codec ?? 'probing…'} {mediaInfo?.video?.width ?? ''}{mediaInfo?.video?.height ? `×${mediaInfo.video.height}` : ''}</p>
          <p>Source bitrate: {formatBitrate(mediaInfo?.video?.bitrate ?? undefined)}</p>
          <p>Audio: {currentAudioLabel}</p>
          <p>Subtitles: {currentSubLabel}</p>
          <p>Position: {formatDuration(currentTime)} / {formatDuration(duration)}</p>
          <p>Buffered ahead: {formatDuration(bufferedAhead)}</p>
          {engineKind === 'transcode' && <p>Stream offset: {formatDuration(offset)}</p>}
          {engineKind === 'transcode' && <p>Transcoder read: {formatDuration(transcodeProcessed)}{conversionDone ? ' (complete)' : ''}</p>}
          {q && <p>Frames dropped: {q.droppedVideoFrames} / {q.totalVideoFrames}</p>}
          <p className="mt-1 border-t border-white/10 pt-1 text-zinc-400">
            MSE HEVC: {caps ? (caps.mseHevc || caps.mseHevc10 ? 'yes' : 'no') : '…'} · WebCodecs HEVC-HW: {caps ? (caps.decodeHevc10 || caps.decodeHevc ? 'yes' : 'no') : '…'} · H.264 encode: {caps ? (caps.encodeAvc ? 'yes' : 'no') : '…'}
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
            {(['native', 'transcode'] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => switchEngineManual(k)}
                className={cx('rounded-lg px-2 py-2 text-xs font-semibold ring-1 transition',
                  engineKind === k ? 'bg-rose-600 text-white ring-rose-500' : 'bg-white/5 text-zinc-200 ring-white/10 hover:bg-white/10')}
              >
                {k === 'native' ? 'Native stream' : 'Compatibility'}
              </button>
            ))}
          </div>
          {engineKind === 'transcode' && (
            <>
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Transcode mode</p>
              <div className="mb-3 grid grid-cols-2 gap-1.5">
                {(['remux', 'h264'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => switchTranscodeMode(m)}
                    className={cx('rounded-lg px-2 py-2 text-xs font-semibold ring-1 transition',
                      transcodeMode === m ? 'bg-rose-600 text-white ring-rose-500' : 'bg-white/5 text-zinc-200 ring-white/10 hover:bg-white/10')}
                  >
                    {m === 'remux' ? 'Remux (fast)' : 'H.264 re-encode'}
                  </button>
                ))}
              </div>
              {transcodeMode === 'h264' && (
                <>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Output height (re-encode)</p>
                  <div className="mb-3 flex gap-1.5">
                    {[480, 720, 1080, 0].map((h) => (
                      <button
                        key={h}
                        type="button"
                        onClick={() => { setSettings({ transcodeMaxHeight: h }); setOpenMenu(null); userPausedRef.current = videoRef.current?.paused ?? false; startTranscode(transcodeModeRef.current, displayRef.current); }}
                        className={cx('flex-1 rounded-lg px-1 py-1.5 text-xs font-semibold ring-1',
                          settings.transcodeMaxHeight === h ? 'bg-rose-600 text-white ring-rose-500' : 'bg-white/5 text-zinc-200 ring-white/10 hover:bg-white/10')}
                      >
                        {h === 0 ? 'Orig' : `${h}p`}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {mediaInfo && mediaInfo.audios.length > 1 && (
                <>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Audio track</p>
                  <div className="mb-3 space-y-1">
                    {mediaInfo.audios.map((a) => (
                      <button
                        key={a.number}
                        type="button"
                        onClick={() => selectAudioTrack(a.number)}
                        className="flex w-full items-center justify-between rounded-lg bg-white/5 px-2.5 py-1.5 text-left text-xs text-zinc-200 ring-1 ring-white/10 hover:bg-white/10"
                      >
                        <span>{a.name || `Track ${a.number}`} <span className="text-zinc-400">· {a.language ?? '?'} · {(a.codec ?? '').toUpperCase()}</span></span>
                        {selectedAudio === a.number && <Check className="h-3.5 w-3.5 text-rose-400" />}
                      </button>
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {engineKind === 'native' && mediaInfo && mediaInfo.audios.length > 1 && (
            <div className="mb-3">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-400">Audio track</p>
              <p className="rounded-lg bg-white/5 px-3 py-2 text-xs leading-relaxed text-zinc-300 ring-1 ring-white/10">
                Native playback can&apos;t switch audio tracks. Your preferred audio language is applied automatically in
                Compatibility mode. Tracks in this file: {mediaInfo.audios.map((a) => `${a.name ?? `Track ${a.number}`} (${a.language ?? 'und'})`).join(', ')}.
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
            Compatibility mode demuxes the file over HTTP Range and feeds MediaSource live — it never downloads the whole MKV.
            Re-encoding to H.264 is CPU-heavy; 720p is a good balance.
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
          {nativeTracks.map((t, i) => (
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
          {mediaInfo && mediaInfo.subtitles.length > nativeTracks.length && (
            <div className="mt-2 px-2.5">
              <p className="text-xs leading-relaxed text-zinc-400">
                This file also contains {mediaInfo.subtitles.length - nativeTracks.length} embedded subtitle track(s)
                {mediaInfo.subtitles.slice(nativeTracks.length).map((s) => ` (${s.language ?? 'und'}${s.codec ? ` · ${s.codec}` : ''})`).join(',')}
                {' '}that this browser can&apos;t render in the player
                {engineKind === 'transcode' ? ' (compatibility mode cannot carry embedded ASS)' : ''}.
                A same-named <span className="text-zinc-200">.srt / .vtt / .ass</span> sidecar in Drive works in every mode.
              </p>
            </div>
          )}
          {sidecarTracks.length === 0 && nativeTracks.length === 0 && (
            <p className="px-2.5 py-2 text-xs leading-relaxed text-zinc-400">
              No subtitles found. Put a matching <span className="text-zinc-200">.srt / .vtt / .ass</span> file with the same name next to the video in Drive.
              Embedded MKV subtitle tracks only appear in native playback (and only if your browser supports the container).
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
              {engineKind === 'native' && (
                <button type="button" onClick={() => switchEngineManual('transcode', 'h264')} className="rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500">
                  Try H.264 Compatibility mode
                </button>
              )}
              {engineKind === 'transcode' && (
                <button type="button" onClick={() => switchEngineManual('native')} className="rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white hover:bg-rose-500">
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
              onClick={() => { endedRef.current = false; setEnded(false); if (engineKind === 'transcode') { userPausedRef.current = false; startTranscode(transcodeModeRef.current, 0); } else { seekTo(0); videoRef.current?.play().catch(() => undefined); } }}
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
