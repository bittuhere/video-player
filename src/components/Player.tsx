import { apiUrl } from '../api.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Gauge,
  Loader2,
  Maximize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Search,
  Subtitles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { PlayerEngine, type EngineInfo } from '../engine/playerEngine';
import {
  extractSubtitleTrack,
  probeMkv,
  probeSize,
  type MkvInfo,
  type MkvTrack,
} from '../engine/mkv';
import {
  cuesToAss,
  cuesToAssFromSrt,
  pickEnglishSubtitle,
  pickHindiAudioOrdinal,
  trackKindLabel,
} from '../engine/subtitles';
import { useCinemaStore, episodeNeighbor } from '../store';
import { cleanTitle, formatTime, loadProgress, saveProgress, clearProgress } from '../types';
import type JASSUBType from 'jassub';

interface SubtitleInstance {
  destroy: () => Promise<void>;
  ready: Promise<void>;
}

export function Player() {
  const selected = useCinemaStore((s) => s.selected);
  const library = useCinemaStore((s) => s.library);
  const health = useCinemaStore((s) => s.health);
  const select = useCinemaStore((s) => s.select);
  const closePlayer = useCinemaStore((s) => s.closePlayer);

  const episode = selected?.episode ?? null;
  const season = selected?.season ?? null;

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const engineRef = useRef<PlayerEngine | null>(null);
  const jassubRef = useRef<SubtitleInstance | null>(null);
  const subAbortRef = useRef<AbortController | null>(null);
  const subCacheRef = useRef(new Map<string, string>());
  const hideTimerRef = useRef<number | null>(null);
  const episodeIdRef = useRef<string>('');

  const [engineInfo, setEngineInfo] = useState<EngineInfo | null>(null);
  const [mkvInfo, setMkvInfo] = useState<MkvInfo | null>(null);
  const [duration, setDuration] = useState(0);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [audioOrdinal, setAudioOrdinal] = useState(0);
  const [subTrackNumber, setSubTrackNumber] = useState<number | null>(null);
  const [subStatus, setSubStatus] = useState<string | null>(null);
  const [showControls, setShowControls] = useState(true);
  const [openMenu, setOpenMenu] = useState<'audio' | 'subs' | 'speed' | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const tracks = mkvInfo?.tracks ?? [];
  const audioTracks = tracks.filter((t) => t.kind === 'audio');
  const subtitleTracks = tracks.filter((t) => t.kind === 'subtitle');
  const nextEp = episodeNeighbor(library, selected, 1);
  const prevEp = episodeNeighbor(library, selected, -1);

  // -------------------------------------------------------------------------
  // Subtitles
  // -------------------------------------------------------------------------

  const destroyJassub = useCallback(async () => {
    const inst = jassubRef.current;
    jassubRef.current = null;
    if (inst) {
      try {
        await inst.destroy();
      } catch {
        /* already destroyed */
      }
    }
  }, []);

  const createJassub = useCallback(async (ass: string) => {
    const video = videoRef.current;
    if (!video) return;
    await destroyJassub();
    const mod = (await import('jassub')) as unknown as { default: typeof JASSUBType };
    const JASSUB = mod.default;
    const instance = new JASSUB({
      video,
      subContent: ass,
      workerUrl: '/jassub/worker/worker.js',
      wasmUrl: '/jassub/wasm/jassub-worker.wasm',
      wasmWorkerUrl: '/jassub/wasm/jassub-worker.js',
      modernWasmUrl: '/jassub/wasm/jassub-worker-modern.wasm',
      modernWasmWorkerUrl: '/jassub/wasm/jassub-worker-modern.js',
    });
    jassubRef.current = instance as unknown as SubtitleInstance;
    await instance.ready.catch(() => undefined);
  }, [destroyJassub]);

  const loadSubtitle = useCallback(
    async (track: MkvTrack, info: MkvInfo, epId: string, epSize: number) => {
      subAbortRef.current?.abort();
      const ac = new AbortController();
      subAbortRef.current = ac;
      const key = `${epId}:${track.number}`;
      try {
        const cached = subCacheRef.current.get(key);
        if (cached) {
          setSubStatus(null);
          await createJassub(cached);
          return;
        }
        setSubStatus('Preparing subtitles…');
        let ass: string | null = null;

        // Preferred: server-side ffmpeg extraction when enabled.
        if (health?.ffmpegSubtitles) {
          try {
            const res = await fetch(apiUrl(`/api/subtitle/${encodeURIComponent(epId)}/${track.number - 1}`), {
              signal: ac.signal,
            });
            if (res.ok) {
              const text = await res.text();
              if (text.includes('[Events]')) ass = text;
            }
          } catch {
            /* fall through to browser extraction */
          }
        }

        if (!ass) {
          setSubStatus('Extracting subtitle track from MKV…');
          const url = apiUrl(epSize > 0 ? `/api/stream/${epId}?size=${epSize}` : `/api/stream/${epId}`);
          const cues = await extractSubtitleTrack(url, info, track.number, {
            signal: ac.signal,
            onProgress: (p) => {
              const pct = Math.round((p.bytesScanned / Math.max(1, p.total)) * 100);
              setSubStatus(`Extracting subtitles… ${pct}%`);
            },
          });
          if (ac.signal.aborted) return;
          ass = track.codecId === 'S_TEXT/UTF8' ? cuesToAssFromSrt(cues, track) : cuesToAss(cues, track);
        }
        if (ac.signal.aborted) return;
        subCacheRef.current.set(key, ass);
        setSubStatus(null);
        await createJassub(ass);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        // Non-fatal: keep the video playing; the subtitle menu shows the failure.
        setSubStatus(
          `Subtitles unavailable (${err instanceof Error ? err.message : String(err)}) — re-select the track to retry.`,
        );
      }
    },
    [createJassub, health?.ffmpegSubtitles],
  );

  const selectSubtitle = useCallback(
    (track: MkvTrack | null) => {
      setOpenMenu(null);
      subAbortRef.current?.abort();
      if (!track) {
        setSubTrackNumber(null);
        setSubStatus(null);
        void destroyJassub();
        return;
      }
      setSubTrackNumber(track.number);
      if (mkvInfo && episode) {
        void loadSubtitle(track, mkvInfo, episode.id, episode.size);
      }
    },
    [destroyJassub, episode, loadSubtitle, mkvInfo],
  );

  // -------------------------------------------------------------------------
  // Engine lifecycle
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!episode) return;
    const ep = episode;
    episodeIdRef.current = ep.id;
    let cancelled = false;
    const video = videoRef.current;
    if (!video) return;

    setErrorMsg(null);
    setReady(false);
    setBusy(true);
    setEngineInfo(null);
    setMkvInfo(null);
    setDuration(0);
    setCurrentTime(0);
    setBufferedEnd(0);
    setAutoplayBlocked(false);
    setSubTrackNumber(null);
    setAudioOrdinal(0);
    setOpenMenu(null);
    setDragTime(null);
    const savedSpeed = video.playbackRate || 1;
    setSpeed(savedSpeed);
    subCacheRef.current.clear();
    void destroyJassub();

    const engine = new PlayerEngine(video, {
      onInfo: (info) => {
        if (cancelled) return;
        setEngineInfo(info);
        if (info.duration) setDuration((d) => d || info.duration || 0);
      },
      onError: (msg) => {
        if (cancelled) return;
        setBusy(false);
        setErrorMsg((prev) => (prev === msg ? prev : msg));
      },
      onReady: () => {
        if (cancelled) return;
        setReady(true);
        setBusy(false);
      },
      onAutoplayBlocked: () => {
        if (!cancelled) setAutoplayBlocked(true);
      },
    });
    engineRef.current = engine;
    (window as unknown as { __driveCinemaEngine?: PlayerEngine }).__driveCinemaEngine = engine;

    void (async () => {
      try {
        const url = apiUrl(ep.size > 0 ? `/api/stream/${ep.id}?size=${ep.size}` : `/api/stream/${ep.id}`);
        let size = ep.size;
        if (!size) size = await probeSize(url);
        if (cancelled) return;

        let info: MkvInfo | null = null;
        try {
          info = await probeMkv(url, size);
        } catch {
          info = null; // Mediabunny may still play it; UI falls back gracefully.
        }
        if (cancelled) return;
        if (info) {
          setMkvInfo(info);
          if (info.durationSeconds) setDuration(info.durationSeconds);
        }

        const hindiOrdinal = info ? pickHindiAudioOrdinal(info.tracks) : -1;
        const audioOrd = hindiOrdinal >= 0 ? hindiOrdinal : 0;
        setAudioOrdinal(audioOrd);

        const forceParam = new URLSearchParams(window.location.search).get('force');
        const forceMode =
          forceParam === 'passthrough' || forceParam === 'hevc-software' || forceParam === 'decode-encode'
            ? forceParam
            : null;
        let startAt = loadProgress(ep.id);
        if (info?.durationSeconds && startAt > info.durationSeconds - 45) startAt = 0;

        await engine.load({
          fileId: ep.id,
          size,
          audioOrdinal: audioOrd,
          startAt,
          autoplay: true,
          durationHint: info?.durationSeconds ?? null,
          forceMode,
        });
        if (cancelled) return;

        if (info) {
          const englishSub = pickEnglishSubtitle(info.tracks);
          if (englishSub) {
            setSubTrackNumber(englishSub.number);
            void loadSubtitle(englishSub, info, ep.id, size);
          }
        }
      } catch (err) {
        if (cancelled) return;
        setBusy(false);
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    })();

    return () => {
      cancelled = true;
      subAbortRef.current?.abort();
      episodeIdRef.current = ep.id;
      const v = videoRef.current;
      if (v && v.currentTime > 5 && !v.ended) saveProgress(ep.id, v.currentTime);
      engine.dispose();
      if (engineRef.current === engine) engineRef.current = null;
      void destroyJassub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode?.id, reloadTick]);

  // Video element events -> UI state
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const onPlay = () => {
      setPlaying(true);
      setAutoplayBlocked(false);
    };
    const onPause = () => setPlaying(false);
    const onWaiting = () => setBusy(true);
    const onPlaying = () => setBusy(false);
    const onCanPlay = () => setBusy(false);
    const onTime = () => {
      setCurrentTime(video.currentTime);
      try {
        if (video.buffered.length) setBufferedEnd(video.buffered.end(video.buffered.length - 1));
      } catch {
        /* no ranges yet */
      }
    };
    const onProgress = () => {
      try {
        if (video.buffered.length) setBufferedEnd(video.buffered.end(video.buffered.length - 1));
      } catch {
        /* noop */
      }
    };
    const onSeeking = () => setBusy(true);
    const onSeeked = () => setBusy(false);
    const onEnded = () => {
      if (episodeIdRef.current) clearProgress(episodeIdRef.current);
      setPlaying(false);
    };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('timeupdate', onTime);
    video.addEventListener('progress', onProgress);
    video.addEventListener('seeking', onSeeking);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('ended', onEnded);
    return () => {
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('timeupdate', onTime);
      video.removeEventListener('progress', onProgress);
      video.removeEventListener('seeking', onSeeking);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('ended', onEnded);
    };
  }, []);

  // Periodic progress saving
  useEffect(() => {
    const t = window.setInterval(() => {
      const v = videoRef.current;
      const id = episodeIdRef.current;
      if (v && id && !v.paused && !v.ended && v.currentTime > 5) saveProgress(id, v.currentTime);
    }, 5000);
    return () => window.clearInterval(t);
  }, []);

  // Fullscreen state
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const pokeControls = useCallback(() => {
    setShowControls(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setShowControls(false), 2800);
  }, []);

  useEffect(() => {
    pokeControls();
  }, [playing, pokeControls]);

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    pokeControls();
    if (v.paused || v.ended) {
      setAutoplayBlocked(false);
      void v.play().catch(() => undefined);
    } else {
      v.pause();
    }
  }, [pokeControls]);

  const doSeek = useCallback(
    (seconds: number) => {
      const v = videoRef.current;
      if (!v) return;
      setDragTime(null);
      setBusy(true);
      pokeControls();
      void engineRef.current?.seek(seconds).catch((e) => {
        setBusy(false);
        setErrorMsg(e instanceof Error ? e.message : 'Seek failed');
      });
    },
    [pokeControls],
  );

  const skipBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      void doSeek(Math.max(0, Math.min(duration || v.currentTime + delta, v.currentTime + delta)));
    },
    [doSeek, duration],
  );

  const changeAudio = useCallback(
    (ordinal: number) => {
      setOpenMenu(null);
      setAudioOrdinal(ordinal);
      setBusy(true);
      pokeControls();
      void engineRef.current?.setAudioOrdinal(ordinal).catch((e) => {
        setBusy(false);
        setErrorMsg(e instanceof Error ? e.message : 'Audio switch failed');
      });
    },
    [pokeControls],
  );

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void el.requestFullscreen().catch(() => undefined);
    }
  }, []);

  const togglePip = useCallback(() => {
    const v = videoRef.current;
    if (!v || !('requestPictureInPicture' in v)) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => undefined);
    } else {
      void (v as HTMLVideoElement & { requestPictureInPicture: () => Promise<void> })
        .requestPictureInPicture()
        .catch(() => undefined);
    }
  }, []);

  const goEpisode = useCallback(
    (dir: 1 | -1) => {
      const target = episodeNeighbor(library, selected, dir);
      if (target) {
        select(target.season, target.episode);
        window.scrollTo({ top: 0 });
      }
    },
    [library, selected, select],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const v = videoRef.current;
      if (!v) return;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowRight':
          skipBy(10);
          break;
        case 'ArrowLeft':
          skipBy(-10);
          break;
        case 'f':
          toggleFullscreen();
          break;
        case 'm':
          v.muted = !v.muted;
          setMuted(v.muted);
          break;
        case 'Escape':
          setOpenMenu(null);
          break;
        default:
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [togglePlay, skipBy, toggleFullscreen]);

  if (!episode || !season) {
    return (
      <div className="player-empty">
        <Search size={28} />
        <p>Select an episode to start watching.</p>
        <button className="btn-primary" onClick={closePlayer}>
          Browse library
        </button>
      </div>
    );
  }

  const displayTime = dragTime ?? currentTime;
  const seekMax = duration > 0 ? duration : Math.max(bufferedEnd, currentTime, 1);
  const bufferedPct = seekMax > 0 ? Math.min(100, (bufferedEnd / seekMax) * 100) : 0;
  const playedPct = seekMax > 0 ? Math.min(100, (displayTime / seekMax) * 100) : 0;
  const engineLabel = engineInfo
    ? engineInfo.mode === 'passthrough'
      ? `Native remux · ${engineInfo.videoCodec ?? ''}${engineInfo.audioCodec ? ` + ${engineInfo.audioCodec}` : ''}`
      : engineInfo.mode === 'hevc-software'
        ? 'HEVC 10-bit software decode (WASM) → H.264'
        : 'Decode → re-encode fallback'
    : 'Starting…';

  return (
    <div className="player-page">
      <div className="player-topbar">
        <button className="btn-ghost" onClick={closePlayer}>
          <ChevronLeft size={17} /> Library
        </button>
        <div className="player-title">
          <h2>{cleanTitle(episode.name)}</h2>
          <span>{season.name} · {engineLabel}</span>
        </div>
        <div className="player-top-actions">
          <button className="btn-ghost" disabled={!prevEp} onClick={() => goEpisode(-1)} title="Previous episode">
            <ChevronLeft size={16} /> Prev
          </button>
          <button className="btn-ghost" disabled={!nextEp} onClick={() => goEpisode(1)} title="Next episode">
            Next <ChevronRight size={16} />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="player-error" role="alert">
          <AlertTriangle size={17} />
          <span>{errorMsg}</span>
          <button
            className="btn-ghost btn-small"
            onClick={() => {
              setErrorMsg(null);
              setReloadTick((t) => t + 1);
            }}
          >
            Retry player
          </button>
          <button className="icon-btn" onClick={() => setErrorMsg(null)} aria-label="Dismiss">
            <X size={16} />
          </button>
        </div>
      )}

      <div
        ref={containerRef}
        className={`player-shell${showControls || !playing ? ' controls-visible' : ' controls-hidden'}`}
        onPointerMove={pokeControls}
        onTouchStart={pokeControls}
      >
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video
          ref={videoRef}
          className="player-video"
          playsInline
          preload="metadata"
          onClick={togglePlay}
          poster={undefined}
        />

        {subStatus && (
          <div className="sub-status">
            <Loader2 size={14} className="spin" /> {subStatus}
          </div>
        )}

        {busy && (
          <div className="player-spinner" aria-live="polite">
            <Loader2 size={46} className="spin" />
            <span>{ready ? 'Buffering…' : 'Starting stream…'}</span>
          </div>
        )}

        {!playing && !busy && (
          <button className="big-play" onClick={togglePlay} aria-label={autoplayBlocked ? 'Play' : 'Play'}>
            <Play size={44} />
          </button>
        )}

        <div className="player-controls">
          <div className="seek-row">
            <span className="time-label">{formatTime(displayTime)}</span>
            <div className="seek-track">
              <div className="seek-buffered" style={{ width: `${bufferedPct}%` }} />
              <div className="seek-played" style={{ width: `${playedPct}%` }} />
              <input
                type="range"
                className="seek-input"
                min={0}
                max={seekMax}
                step={0.1}
                value={displayTime}
                aria-label="Seek"
                onInput={(e) => setDragTime(Number((e.target as HTMLInputElement).value))}
                onChange={(e) => doSeek(Number((e.target as HTMLInputElement).value))}
              />
            </div>
            <span className="time-label">{formatTime(duration || seekMax)}</span>
          </div>

          <div className="controls-row">
            <div className="controls-left">
              <button className="icon-btn" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
                {playing ? <Pause size={22} /> : <Play size={22} />}
              </button>
              <button className="icon-btn" onClick={() => skipBy(-10)} aria-label="Back 10 seconds">
                <RotateCcw size={19} />
              </button>
              <button className="icon-btn" onClick={() => skipBy(10)} aria-label="Forward 10 seconds">
                <RotateCw size={19} />
              </button>
              <div className="volume-group">
                <button
                  className="icon-btn"
                  onClick={() => {
                    const v = videoRef.current;
                    if (!v) return;
                    v.muted = !v.muted;
                    setMuted(v.muted);
                  }}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                >
                  {muted || volume === 0 ? <VolumeX size={21} /> : <Volume2 size={21} />}
                </button>
                <input
                  type="range"
                  className="volume-input"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  aria-label="Volume"
                  onChange={(e) => {
                    const v = videoRef.current;
                    const val = Number(e.target.value);
                    setVolume(val);
                    if (v) {
                      v.volume = val;
                      v.muted = val === 0;
                      setMuted(val === 0);
                    }
                  }}
                />
              </div>
              <span className="engine-chip">{engineInfo?.mode ?? '…'}</span>
            </div>

            <div className="controls-right">
              {nextEp && (
                <button className="btn-ghost btn-small" onClick={() => goEpisode(1)}>
                  Next episode <ChevronRight size={15} />
                </button>
              )}
              <div className="menu-wrap">
                <button
                  className={`icon-btn text-btn${openMenu === 'audio' ? ' active' : ''}`}
                  onClick={() => setOpenMenu(openMenu === 'audio' ? null : 'audio')}
                  title="Audio track"
                >
                  <Volume2 size={18} /> <span className="btn-label">Audio</span>
                </button>
                {openMenu === 'audio' && (
                  <div className="menu-panel">
                    {audioTracks.length === 0 && <div className="menu-item muted">No audio tracks listed</div>}
                    {audioTracks.map((t, i) => (
                      <button key={t.number} className={`menu-item${i === audioOrdinal ? ' selected' : ''}`} onClick={() => changeAudio(i)}>
                        {trackKindLabel(t)}
                        {i === audioOrdinal ? ' ✓' : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="menu-wrap">
                <button
                  className={`icon-btn text-btn${openMenu === 'subs' ? ' active' : ''}`}
                  onClick={() => setOpenMenu(openMenu === 'subs' ? null : 'subs')}
                  title="Subtitles"
                >
                  <Subtitles size={18} /> <span className="btn-label">Subtitles</span>
                </button>
                {openMenu === 'subs' && (
                  <div className="menu-panel">
                    <button className={`menu-item${subTrackNumber === null ? ' selected' : ''}`} onClick={() => selectSubtitle(null)}>
                      Off{subTrackNumber === null ? ' ✓' : ''}
                    </button>
                    {subtitleTracks.length === 0 && <div className="menu-item muted">No subtitle tracks</div>}
                    {subtitleTracks.map((t) => (
                      <button
                        key={t.number}
                        className={`menu-item${t.number === subTrackNumber ? ' selected' : ''}`}
                        onClick={() => selectSubtitle(t)}
                      >
                        {trackKindLabel(t)}
                        {t.number === subTrackNumber ? ' ✓' : ''}
                      </button>
                    ))}
                    {subStatus && <div className="menu-item muted">{subStatus}</div>}
                  </div>
                )}
              </div>
              <div className="menu-wrap">
                <button
                  className={`icon-btn text-btn${openMenu === 'speed' ? ' active' : ''}`}
                  onClick={() => setOpenMenu(openMenu === 'speed' ? null : 'speed')}
                  title="Playback speed"
                >
                  <Gauge size={18} /> <span className="btn-label">{speed}x</span>
                </button>
                {openMenu === 'speed' && (
                  <div className="menu-panel">
                    {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                      <button
                        key={s}
                        className={`menu-item${s === speed ? ' selected' : ''}`}
                        onClick={() => {
                          setSpeed(s);
                          const v = videoRef.current;
                          if (v) v.playbackRate = s;
                          setOpenMenu(null);
                        }}
                      >
                        {s}x{s === speed ? ' ✓' : ''}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button className="icon-btn" onClick={togglePip} aria-label="Picture in picture" title="Picture in picture">
                <PictureInPicture2 size={19} />
              </button>
              <button className="icon-btn" onClick={toggleFullscreen} aria-label="Fullscreen" title="Fullscreen">
                <Maximize size={20} />
              </button>
            </div>
          </div>
        </div>

        {isFullscreen && !showControls && <div className="fs-cursor-none" />}
      </div>

      <p className="player-hint">
        Space play/pause · ←/→ seek 10s · F fullscreen · M mute. Playback streams in byte ranges —
        the file is never downloaded whole.
      </p>
    </div>
  );
}
