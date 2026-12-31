import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  ArrowLeft, Expand, ExternalLink, Lightbulb, Loader2, Maximize, Minimize, MoreVertical,
  RefreshCw, SkipBack, SkipForward, Sparkles,
} from 'lucide-react';
import type { PlayableFile } from '../lib/types';
import { useAppStore } from '../lib/store';
import { previewEmbedUrl, webViewUrl } from '../lib/drive';
import { cx, prettyTitle } from '../lib/utils';

interface PreviewPlayerProps {
  file: PlayableFile;
  onBack?: () => void;
  prevFile?: PlayableFile;
  nextFile?: PlayableFile;
  onPlayFile?: (f: PlayableFile) => void;
  queueLabel?: string;
  lightsOff?: boolean;
  onToggleLightsOff?: () => void;
}

function IconBtn(props: {
  title: string; onClick?: () => void; active?: boolean; disabled?: boolean; href?: string; children: ReactNode;
}) {
  const cls = cx(
    'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-100 transition hover:bg-white/15 hover:text-white disabled:opacity-35 disabled:hover:bg-transparent sm:h-9 sm:w-9',
    props.active && 'bg-rose-600 text-white hover:bg-rose-500',
  );
  if (props.href) {
    return (
      <a href={props.href} target="_blank" rel="noreferrer" title={props.title} aria-label={props.title} className={cls}>
        {props.children}
      </a>
    );
  }
  return (
    <button
      type="button"
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      onClick={(e) => { props.onClick?.(); e.currentTarget.blur(); }}
      className={cls}
    >
      {props.children}
    </button>
  );
}

type WakeLockSentinelLike = { release: () => Promise<void> };

/**
 * Google Drive's own preview player (`/preview` embed), wrapped with
 * theater/fullscreen/pop-out/reload controls, prev/next navigation and
 * recently-opened tracking. Demo files (no Drive id) play in a native
 * <video> element instead.
 *
 * Google's iframe is cross-origin, so playback itself (seek/volume/tracks)
 * stays inside Drive's player; everything here is wrapper chrome around it.
 */
export default function PreviewPlayer({
  file, onBack, prevFile, nextFile, onPlayFile, queueLabel, lightsOff = false, onToggleLightsOff,
}: PreviewPlayerProps) {
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const addRecent = useAppStore((s) => s.addRecent);
  const isDrive = file.source === 'drive' && Boolean(file.driveId);
  const isTouchMode = useRef((() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    const mq = (q: string) => window.matchMedia(q).matches;
    if (mq('(pointer: coarse)') || mq('(hover: none)')) return true;
    // "Desktop site" on a phone reports a fine pointer + hover — catch it via
    // touch capability + phone signals (touchscreen laptops have big screens).
    if ((navigator.maxTouchPoints || 0) > 0) {
      const uaMobile = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile === true;
      if (uaMobile) return true;
      const minScreen = Math.min(window.screen?.width || 9999, window.screen?.height || 9999);
      if (minScreen <= 560) return true;
    }
    return false;
  })()).current;
  // Auto-hide is a mouse-idle behaviour: it arms only once a real mouse/pen
  // has moved (pointerType mouse/pen). Touch taps never arm it, on any phone
  // browser — so the bars can never vanish and strand themselves.
  const mouseSeenRef = useRef(false);
  const src = isDrive ? previewEmbedUrl(file.driveId as string, settings.previewMinimal, !isTouchMode) : (file.directUrl ?? '');

  const wrapRef = useRef<HTMLDivElement>(null);
  const dimTimerRef = useRef<number | undefined>(undefined);
  const [theater, setTheater] = useState(settings.defaultTheater);
  const [isFs, setIsFs] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [reloadTick, setReloadTick] = useState(0);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [barsHidden, setBarsHidden] = useState(false);
  const [showStuckChip, setShowStuckChip] = useState(false);
  const [demoError, setDemoError] = useState(false);

  // Track "recently opened" (Google's player exposes no position API).
  useEffect(() => {
    addRecent(file);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file.key]);

  // Reset the loading state whenever the source changes.
  useEffect(() => {
    setLoaded(false);
    setSlow(false);
    setElapsed(0);
    setDemoError(false);
    setOverflowOpen(false);
    setBarsHidden(false);
    setShowStuckChip(false);
    const started = Date.now();
    const tick = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 500);
    const t = window.setTimeout(() => setSlow(true), 30000);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(t);
    };
  }, [src, reloadTick]);

  // Touch-device safety net: if the preview area is still black ~10s after
  // loading (autoplay refused by the phone browser), offer a one-tap reload
  // (which loads without autoplay, so Drive's own play button appears).
  useEffect(() => {
    if (!isTouchMode || !isDrive || !loaded) return;
    const show = window.setTimeout(() => setShowStuckChip(true), 10000);
    const hide = window.setTimeout(() => setShowStuckChip(false), 22000);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [isTouchMode, isDrive, loaded, src, reloadTick]);

  // On phones/tablets, rotate to landscape automatically in fullscreen
  // (Chrome Android; iOS Safari has no orientation lock — rotation stays manual).
  const lockLandscape = useCallback(async () => {
    if (!isTouchMode) return;
    try {
      const o = screen.orientation as unknown as { lock?: (orientation: string) => Promise<void> };
      await o?.lock?.('landscape');
    } catch { /* unsupported or refused — best effort */ }
  }, [isTouchMode]);
  const unlockOrientation = useCallback(() => {
    try {
      const o = screen.orientation as unknown as { unlock?: () => void };
      o?.unlock?.();
    } catch { /* noop */ }
  }, []);

  useEffect(() => {
    const onFs = () => {
      const fsEl = document.fullscreenElement;
      setIsFs(Boolean(fsEl));
      if (fsEl) void lockLandscape();
      else unlockOrientation();
    };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, [lockLandscape, unlockOrientation]);

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement) {
      unlockOrientation();
      void document.exitFullscreen().catch(() => undefined);
      return;
    }
    const el = wrapRef.current;
    const iframe = el?.querySelector('iframe');
    try {
      if (!el?.requestFullscreen) throw new Error('wrapper fullscreen unsupported');
      await el.requestFullscreen();
      await lockLandscape();
      return;
    } catch { /* fall through to the iframe itself */ }
    try {
      if (!iframe?.requestFullscreen) throw new Error('iframe fullscreen unsupported');
      await iframe.requestFullscreen();
      await lockLandscape();
      return;
    } catch { /* fall through to pop-out */ }
    if (src) window.open(src, '_blank', 'noopener');
  }, [src, lockLandscape, unlockOrientation]);

  const reload = useCallback(() => setReloadTick((n) => n + 1), []);

  // YouTube-style: bars auto-hide after a short idle; any activity brings them back.
  const pokeBars = useCallback(() => {
    setBarsHidden(false);
    if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current);
    // Touch devices: taps land inside the cross-origin iframe and never reach
    // this wrapper, so auto-hiding would strand the controls. Keep them up.
    if (isTouchMode || !mouseSeenRef.current) return;
    if (loaded && !overflowOpen) {
      dimTimerRef.current = window.setTimeout(() => setBarsHidden(true), 2800);
    }
  }, [loaded, overflowOpen, isTouchMode]);

  // Genuine mouse/pen movement anywhere on the page arms the auto-hide timer
  // (touch pointer events and compatibility mouse events do not).
  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
        mouseSeenRef.current = true;
        pokeBars();
      }
    };
    window.addEventListener('pointermove', onPointer);
    window.addEventListener('pointerdown', onPointer);
    return () => {
      window.removeEventListener('pointermove', onPointer);
      window.removeEventListener('pointerdown', onPointer);
    };
  }, [pokeBars]);

  useEffect(() => {
    pokeBars();
    return () => { if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current); };
  }, [pokeBars]);

  // Optional screen wake lock (Android Chrome): keep the display on while watching.
  useEffect(() => {
    if (!settings.keepScreenAwake || !('wakeLock' in navigator)) return;
    const navWithWake = navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> };
    };
    let sentinel: WakeLockSentinelLike | undefined;
    let cancelled = false;
    const request = async () => {
      try {
        if (cancelled) return;
        sentinel = await navWithWake.wakeLock?.request('screen');
      } catch { /* unsupported / denied — best effort */ }
    };
    void request();
    const onVis = () => { if (document.visibilityState === 'visible') void request(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      void sentinel?.release().catch(() => undefined);
    };
  }, [settings.keepScreenAwake, file.key]);

  const toggleMinimal = useCallback(() => {
    if (!isDrive) return;
    setSettings({ previewMinimal: !settings.previewMinimal });
    setOverflowOpen(false);
  }, [isDrive, settings.previewMinimal, setSettings]);

  // Keyboard: F fullscreen, T theater, R reload, ←/P previous, →/N next,
  // M minimal/full Drive chrome, L lights-off mode.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      pokeBars();
      switch (e.key.toLowerCase()) {
        case 'f': toggleFullscreen(); break;
        case 't': setTheater((v) => !v); break;
        case 'r': reload(); break;
        case 'm': toggleMinimal(); break;
        case 'l': onToggleLightsOff?.(); break;
        case 'escape': setOverflowOpen(false); break;
        case 'arrowright':
        case 'n': if (nextFile && onPlayFile) onPlayFile(nextFile); break;
        case 'arrowleft':
        case 'p': if (prevFile && onPlayFile) onPlayFile(prevFile); break;
        default: break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [prevFile, nextFile, onPlayFile, toggleFullscreen, reload, toggleMinimal, onToggleLightsOff, pokeBars]);

  // Close the mobile overflow menu on outside clicks/taps — it must never
  // stay open covering the video.
  useEffect(() => {
    if (!overflowOpen) return;
    const onDown = (e: Event) => {
      if (!(e.target as HTMLElement).closest('[data-player-overflow]')) setOverflowOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [overflowOpen]);

  // Media Session: metadata + prev/next track actions (Android lock screen).
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: prettyTitle(file.name),
        artist: 'StreamDrive Preview',
        album: file.source === 'drive' ? 'Google Drive preview' : 'Demo library',
        ...(file.thumbnail ? { artwork: [{ src: file.thumbnail, sizes: '640x360', type: 'image/jpeg' }] } : {}),
      });
      ms.setActionHandler('previoustrack', () => { if (prevFile && onPlayFile) onPlayFile(prevFile); });
      ms.setActionHandler('nexttrack', () => { if (nextFile && onPlayFile) onPlayFile(nextFile); });
    } catch { /* best effort */ }
    return () => {
      try {
        ms.metadata = null;
        ms.setActionHandler('previoustrack', null);
        ms.setActionHandler('nexttrack', null);
      } catch { /* noop */ }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, prevFile, nextFile]);

  const popOutHref = isDrive ? previewEmbedUrl(file.driveId as string, settings.previewMinimal, !isTouchMode) : src;
  const driveViewHref = file.webViewLink ?? (file.driveId ? webViewUrl(file.driveId) : undefined);
  const barCls = cx('transition-opacity duration-300', barsHidden ? 'pointer-events-none opacity-0' : 'opacity-100');
  const loadStep = elapsed < 4 ? 0 : elapsed < 30 ? 1 : 2;
  const loadSteps = isDrive
    ? ['Contacting Google Drive', 'Preparing the preview', 'Ready to watch']
    : ['Contacting the demo host', 'Buffering the stream', 'Ready to watch'];

  const menuItemCls =
    'flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-zinc-100 transition hover:bg-white/10';

  return (
    <div
      ref={wrapRef}
      data-testid="preview-player"
      onMouseMove={pokeBars}
      onTouchStart={pokeBars}
      onFocusCapture={pokeBars}
      className={cx(
        'relative mx-auto bg-black shadow-2xl shadow-black/50',
        overflowOpen ? 'overflow-visible' : 'overflow-hidden',
        isFs
          ? 'h-full w-full'
          : theater
            ? 'aspect-video z-20 mx-auto w-full max-w-[1720px] lg:relative lg:left-1/2 lg:w-[100vw] lg:-translate-x-1/2'
            : 'aspect-video w-[min(100%,calc((100dvh-7.5rem)*16/9))]',
        !isFs && !theater ? 'rounded-none ring-1 ring-white/15 sm:rounded-xl' : '',
        lightsOff && !isFs && 'ring-white/30',
      )}
    >
      {isDrive ? (
        <iframe
          key={`${src}-${reloadTick}`}
          src={src}
          title={`Google Drive preview — ${file.name}`}
          className="absolute inset-0 h-full w-full"
          allowFullScreen
          allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
          onLoad={() => setLoaded(true)}
        />
      ) : (
        <video
          key={`${src}-${reloadTick}`}
          src={src}
          controls
          autoPlay
          playsInline
          preload="metadata"
          poster={file.thumbnail}
          className="absolute inset-0 h-full w-full bg-black"
          onLoadedMetadata={() => setLoaded(true)}
          onCanPlay={() => setLoaded(true)}
          onError={() => { setDemoError(true); setLoaded(true); }}
        />
      )}

      {/* Loading / error overlay */}
      {!loaded && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-zinc-950/85 px-6 text-center backdrop-blur-[2px]">
          {file.thumbnail && (
            <img aria-hidden src={file.thumbnail} alt="" className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 blur-md" />
          )}
          <div className="relative flex flex-col items-center gap-3">
            <span className="relative flex h-14 w-14 items-center justify-center rounded-full bg-rose-600/15 ring-1 ring-rose-500/40">
              <Loader2 className="h-7 w-7 animate-spin text-rose-500" />
            </span>
            <p className="text-sm font-semibold text-zinc-100">
              {isDrive ? 'Loading Google Drive preview…' : 'Loading demo stream…'}
            </p>
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {loadSteps.map((label, i) => (
                <span
                  key={label}
                  className={cx(
                    'rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 transition',
                    i < loadStep
                      ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-400/40'
                      : i === loadStep
                        ? 'bg-rose-600/20 text-rose-200 ring-rose-400/50'
                        : 'bg-white/5 text-zinc-500 ring-white/10',
                  )}
                >
                  {label}
                </span>
              ))}
            </div>
            {elapsed > 0 && <p className="text-[11px] tabular-nums text-zinc-500">Waiting {elapsed}s…</p>}
            {slow && (
              <>
                <p className="max-w-md text-xs leading-relaxed text-zinc-400">
                  {isDrive
                    ? 'Drive sometimes needs a moment. If this stays blank: make sure the file is shared “Anyone with the link → Viewer”, and give newly uploaded files a few minutes for Drive to generate the preview.'
                    : 'The demo stream is taking a while — check your connection and reload.'}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={reload}
                    className="flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Reload preview
                  </button>
                  {isDrive && driveViewHref && (
                    <a
                      href={driveViewHref}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Open in Drive
                    </a>
                  )}
                  {popOutHref && (
                    <a
                      href={popOutHref}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20"
                    >
                      <ExternalLink className="h-3.5 w-3.5" /> Open in new tab
                    </a>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Demo stream error */}
      {demoError && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-black/85 px-6 text-center">
          <p className="text-sm font-semibold text-white">Couldn&apos;t load this demo stream</p>
          <p className="max-w-sm text-xs leading-relaxed text-zinc-400">The sample host may be unreachable right now. Reload to try again, or open the stream directly in a new tab.</p>
          <div className="flex flex-wrap justify-center gap-2">
            <button type="button" onClick={reload} className="flex items-center gap-1.5 rounded-full bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500">
              <RefreshCw className="h-3.5 w-3.5" /> Reload
            </button>
            {src && (
              <a href={src} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-xs font-semibold text-white ring-1 ring-white/15 hover:bg-white/20">
                <ExternalLink className="h-3.5 w-3.5" /> Open stream
              </a>
            )}
          </div>
        </div>
      )}

      {/* Wake zone: mouse entering the top edge brings the bars back
          (pointer over the cross-origin iframe never reaches us). */}
      <div
        aria-hidden
        className={cx('absolute inset-x-0 top-0 z-20 h-8', isTouchMode && 'hidden')}
        onMouseEnter={pokeBars}
        onMouseMove={pokeBars}
      />

      {/* Top bar */}
      <div
        className={cx('absolute inset-x-0 top-0 z-30 bg-gradient-to-b from-black/75 via-black/35 to-transparent px-2.5 py-2 sm:px-3 sm:py-2.5', barCls)}
        onMouseEnter={() => { if (dimTimerRef.current) window.clearTimeout(dimTimerRef.current); setBarsHidden(false); }}
        onMouseLeave={pokeBars}
      >
        <div className="flex items-center gap-1.5 sm:gap-2">
          {onBack && (
            <IconBtn title="Back to library" onClick={onBack}>
              <ArrowLeft className="h-5 w-5" />
            </IconBtn>
          )}
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-white sm:text-sm">{prettyTitle(file.name)}</p>
            <p className="hidden truncate text-xs text-zinc-300 min-[1000px]:block">
              {isDrive ? 'Google Drive preview · transcoded by Google' : 'Demo stream · native player'}
              {queueLabel ? ` · ${queueLabel}` : ''}
            </p>
          </div>
          <span className="hidden sm:contents">
            <IconBtn title="Previous video (←)" disabled={!prevFile || !onPlayFile} onClick={() => prevFile && onPlayFile?.(prevFile)}>
              <SkipBack className="h-5 w-5" />
            </IconBtn>
            <IconBtn title="Next video (→)" disabled={!nextFile || !onPlayFile} onClick={() => nextFile && onPlayFile?.(nextFile)}>
              <SkipForward className="h-5 w-5" />
            </IconBtn>
          </span>

          {/* Inline secondary actions (larger non-touch screens only) */}
          <div className={cx('items-center gap-1.5 sm:gap-2', isTouchMode ? 'hidden' : 'hidden sm:flex')}>
            <IconBtn title="Reload preview (R)" onClick={reload}>
              <RefreshCw className="h-5 w-5" />
            </IconBtn>
            <IconBtn title={theater ? 'Exit theater width (T)' : 'Theater width (T)'} active={theater} onClick={() => setTheater((v) => !v)}>
              <Expand className="h-5 w-5" />
            </IconBtn>
            {onToggleLightsOff && (
              <IconBtn title={lightsOff ? 'Lights on (L)' : 'Lights-off cinema mode (L)'} active={lightsOff} onClick={onToggleLightsOff}>
                <Lightbulb className="h-5 w-5" />
              </IconBtn>
            )}
            <IconBtn title={isDrive ? 'Open preview in a new tab' : 'Open demo stream in a new tab'} href={popOutHref || undefined}>
              <ExternalLink className="h-5 w-5" />
            </IconBtn>
          </div>

          {/* Overflow menu: small screens, and always on touch devices */}
          <div className={cx('relative', !isTouchMode && 'sm:hidden')} data-player-overflow>
            <IconBtn title="More player actions" active={overflowOpen} onClick={() => setOverflowOpen((v) => !v)}>
              <MoreVertical className="h-5 w-5" />
            </IconBtn>
            {overflowOpen && (
              <div className="absolute right-0 top-11 z-40 w-60 rounded-2xl bg-zinc-950/95 p-1.5 shadow-2xl ring-1 ring-white/15 backdrop-blur animate-fade-in">
                <button type="button" disabled={!prevFile || !onPlayFile} className={cx(menuItemCls, (!prevFile || !onPlayFile) && 'opacity-40')} onClick={() => { if (prevFile && onPlayFile) { onPlayFile(prevFile); setOverflowOpen(false); } }}>
                  <SkipBack className="h-4 w-4 text-rose-400" /> Previous video
                </button>
                <button type="button" disabled={!nextFile || !onPlayFile} className={cx(menuItemCls, (!nextFile || !onPlayFile) && 'opacity-40')} onClick={() => { if (nextFile && onPlayFile) { onPlayFile(nextFile); setOverflowOpen(false); } }}>
                  <SkipForward className="h-4 w-4 text-rose-400" /> Next video
                </button>
                <button type="button" className={menuItemCls} onClick={() => { reload(); setOverflowOpen(false); }}>
                  <RefreshCw className="h-4 w-4 text-rose-400" /> Reload preview
                </button>
                <button type="button" className={menuItemCls} onClick={() => { setTheater((v) => !v); setOverflowOpen(false); }}>
                  <Expand className="h-4 w-4 text-rose-400" /> {theater ? 'Exit theater width' : 'Theater width'}
                </button>
                {onToggleLightsOff && (
                  <button type="button" className={menuItemCls} onClick={() => { onToggleLightsOff(); setOverflowOpen(false); }}>
                    <Lightbulb className="h-4 w-4 text-rose-400" /> {lightsOff ? 'Lights on' : 'Lights-off mode'}
                  </button>
                )}
                {isDrive && (
                  <button type="button" className={menuItemCls} onClick={toggleMinimal}>
                    <Sparkles className="h-4 w-4 text-rose-400" />
                    {settings.previewMinimal ? 'Switch to full Drive chrome' : 'Switch to minimal chrome'}
                  </button>
                )}
                {popOutHref && (
                  <a href={popOutHref} target="_blank" rel="noreferrer" className={menuItemCls}>
                    <ExternalLink className="h-4 w-4 text-rose-400" /> Open preview in a new tab
                  </a>
                )}
              </div>
            )}
          </div>

          <IconBtn title={isFs ? 'Exit fullscreen (F)' : 'Fullscreen (F)'} onClick={toggleFullscreen}>
            {isFs ? <Minimize className="h-5 w-5" /> : <Maximize className="h-5 w-5" />}
          </IconBtn>
        </div>
      </div>

      {/* Touch stuck-screen recovery */}
      {isTouchMode && isDrive && showStuckChip && (
        <button
          type="button"
          onClick={() => { setShowStuckChip(false); reload(); }}
          className="absolute bottom-14 left-3 z-30 flex items-center gap-1.5 rounded-full bg-black/70 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/25 backdrop-blur animate-fade-in"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Black screen? Reload player
        </button>
      )}

      {/* Bottom hint */}
      <div className={cx('pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/65 via-black/25 to-transparent px-3 pb-2 pt-8', isTouchMode && 'hidden', barCls)}>
        <p className="text-[11px] leading-snug text-zinc-300">
          {isDrive
            ? 'Audio tracks, subtitles & quality: use the gear menu inside the preview player.'
            : 'Demo files play in the built-in native player.'}
          {nextFile ? <span className="hidden sm:inline"> Press → for “{prettyTitle(nextFile.name)}”.</span> : null}
        </p>
      </div>
    </div>
  );
}
