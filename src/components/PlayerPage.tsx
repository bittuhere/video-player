import { useEffect, useMemo, useState } from 'react';
import {
  Activity, ArrowLeft, Captions, Check, ChevronDown, Clapperboard, Code, Copy, Download,
  ExternalLink, Film, Link2, MoreHorizontal, Play, Share2, Star,
} from 'lucide-react';
import PreviewPlayer from './PreviewPlayer';
import { useAppStore } from '../lib/store';
import { previewEmbedUrl, streamUrl, webViewUrl } from '../lib/drive';
import { baseNameKey } from '../lib/subtitles';
import type { MediaInfo, PlayableFile, SidecarSubtitle } from '../lib/types';
import { cx, extOf, formatBitrate, formatBytes, formatDateShort, formatDuration, isLocalHost, prettyTitle } from '../lib/utils';

interface PlayerPageProps {
  file: PlayableFile;
  siblings: PlayableFile[];
  sidecars: SidecarSubtitle[];
  onBack: () => void;
  onPlayFile: (f: PlayableFile) => void;
  onOpenDiagnostics: () => void;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-zinc-400">{label}</span>
      <span className="min-w-0 text-right text-sm text-zinc-100">{value}</span>
    </div>
  );
}

type QueueFilter = 'all' | 'next' | 'prev';

const pillCls =
  'flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-white/10 px-3.5 text-sm font-medium text-white transition hover:bg-white/20';

export default function PlayerPage({ file, siblings, sidecars, onBack, onPlayFile, onOpenDiagnostics }: PlayerPageProps) {
  const settings = useAppStore((s) => s.settings);
  const favorites = useAppStore((s) => s.favorites);
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [lightsOff, setLightsOff] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const isFavorite = favorites.some((f) => f.key === file.key);
  const showSettings = isLocalHost();

  const url = useMemo(
    () => (file.source === 'drive' && file.driveId ? streamUrl(settings.apiKey, file.driveId) : file.directUrl ?? ''),
    [file, settings.apiKey],
  );
  const isDrive = file.source === 'drive' && Boolean(file.driveId);
  const previewUrl = isDrive ? previewEmbedUrl(file.driveId as string, settings.previewMinimal) : null;

  const matchedSidecars = useMemo(() => {
    const vk = baseNameKey(file.name);
    if (!vk) return [];
    return sidecars.filter((s) => {
      const sk = baseNameKey(s.name);
      return sk !== '' && (sk === vk || vk.startsWith(`${sk} `) || sk.startsWith(`${vk} `));
    });
  }, [file.name, sidecars]);

  useEffect(() => {
    if (!lightsOff) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setLightsOff(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightsOff]);

  // Close the "more actions" menu on outside clicks/taps.
  useEffect(() => {
    if (!actionsOpen) return;
    const onDown = (e: Event) => {
      if (!(e.target as HTMLElement).closest('[data-watch-actions]')) setActionsOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [actionsOpen]);

  useEffect(() => {
    let live = true;
    setInfo(null);
    setDescOpen(false);
    setActionsOpen(false);
    void import('../lib/mediaProbe')
      .then((m) => m.probeMedia(url))
      .then((i) => { if (live) setInfo(i); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [url]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000);
    } catch { /* clipboard unavailable */ }
  };

  const copyLink = () => {
    const link = file.webViewLink ?? (file.driveId ? webViewUrl(file.driveId) : url);
    void copyText('drive-link', link);
  };

  const copyEmbed = () => {
    if (!previewUrl) return;
    const code = `<iframe src="${previewUrl}" style="width:100%;aspect-ratio:16/9;border:0" allowfullscreen title="Google Drive preview"></iframe>`;
    void copyText('embed', code);
  };

  const appLink = isDrive && file.driveId
    ? `${window.location.origin}${window.location.pathname}?id=${encodeURIComponent(file.driveId)}&name=${encodeURIComponent(file.name)}`
    : null;

  const siblingIndex = siblings.findIndex((s) => s.key === file.key);
  const nextList = siblingIndex >= 0 ? siblings.slice(siblingIndex + 1) : [];
  const prevList = siblingIndex > 0 ? siblings.slice(0, siblingIndex) : [];
  // A–Z order everywhere (siblings arrive A–Z sorted from the library).
  const upNext = siblings.filter((s) => s.key !== file.key);
  const queueShown = queueFilter === 'next' ? nextList : queueFilter === 'prev' ? prevList : upNext;
  const prevFile = siblingIndex > 0 ? siblings[siblingIndex - 1] : undefined;
  const nextFile = siblingIndex >= 0 && siblingIndex < siblings.length - 1 ? siblings[siblingIndex + 1] : undefined;
  const queueLabel = siblingIndex >= 0 ? `${siblingIndex + 1} of ${siblings.length}` : undefined;
  const embeddedSubCount = info?.subtitles.length ?? 0;
  const ext = extOf(file.name).toUpperCase();
  const probeDuration = info?.durationSec ?? file.durationSec;
  const overallBitrate = info?.video?.bitrate
    ?? (file.sizeBytes && probeDuration ? (file.sizeBytes * 8) / probeDuration : undefined);
  const driveHref = file.webViewLink ?? (file.driveId ? webViewUrl(file.driveId) : undefined);

  const descSnippet = matchedSidecars.length > 0
    ? `${matchedSidecars.length} subtitle file${matchedSidecars.length === 1 ? '' : 's'} in this folder (${matchedSidecars.map((s) => s.langLabel).join(', ')}). Drive's preview picks up a same-named .srt automatically; embedded tracks are in the player's gear menu.`
    : embeddedSubCount > 0
      ? `This file contains ${embeddedSubCount} embedded subtitle track${embeddedSubCount === 1 ? '' : 's'} — Google Drive's preview renders them (including ASS) and lets you switch audio/subtitles from its gear menu.`
      : isDrive
        ? 'Tip: Drive\'s preview picks up a same-named .srt file next to the video automatically, and embedded MKV subtitle tracks appear in the preview\'s gear menu when present.'
        : 'Demo stream playing in the built-in native player.';

  const copyBtnCls =
    'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium text-zinc-100 transition hover:bg-white/10';
  const chipBtn = (active: boolean) => cx(
    'shrink-0 rounded-lg px-3 py-1.5 text-sm font-medium transition',
    active ? 'bg-white text-black' : 'bg-white/10 text-zinc-100 hover:bg-white/20',
  );

  return (
    <div className="w-full px-3 pb-24 pt-3 sm:px-6 sm:pt-4 md:pb-10">
      {lightsOff && (
        <button
          type="button"
          aria-label="Turn lights back on"
          title="Lights on (Esc)"
          onClick={() => setLightsOff(false)}
          className="fixed inset-0 z-[60] cursor-default bg-black/88 backdrop-blur-[2px]"
        />
      )}

      <button
        type="button"
        onClick={onBack}
        className="mb-3 flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-zinc-300 transition hover:bg-white/10 hover:text-white"
      >
        <ArrowLeft className="h-5 w-5" /> <span className="hidden sm:inline">Back to library</span>
      </button>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_402px]">
        {/* Primary column (watch) */}
        <div className="min-w-0">
          <div className={cx('relative -mx-3 sm:mx-0', lightsOff && 'z-[70]')}>
            {settings.ambient && file.thumbnail && (
              <img
                src={file.thumbnail}
                alt=""
                aria-hidden
                className="pointer-events-none absolute -inset-3 hidden h-full w-full scale-105 object-cover opacity-25 blur-2xl sm:block"
              />
            )}
            <PreviewPlayer
              file={file}
              onBack={onBack}
              prevFile={prevFile}
              nextFile={nextFile}
              onPlayFile={onPlayFile}
              queueLabel={queueLabel}
              lightsOff={lightsOff}
              onToggleLightsOff={() => setLightsOff((v) => !v)}
            />
          </div>

          <h1 className="mt-4 text-lg font-bold leading-snug text-white sm:text-xl">{prettyTitle(file.name)}</h1>

          {/* Channel row + actions (YouTube watch layout) */}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-rose-500 to-rose-800 text-white ring-1 ring-white/10">
                <Clapperboard className="h-5 w-5" />
              </span>
              <span className="min-w-0 leading-tight">
                <span className="block truncate text-[15px] font-medium text-white">Your Google Drive</span>
                <span className="block text-xs text-zinc-400">
                  {siblings.length > 1 ? `${siblings.length} videos in queue${queueLabel ? ` · ${queueLabel}` : ''}` : 'Single video'}
                </span>
              </span>
            </div>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => toggleFavorite(file)}
                aria-pressed={isFavorite}
                className={isFavorite
                  ? 'flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-amber-400 px-3.5 text-sm font-medium text-zinc-950 transition hover:bg-amber-300'
                  : pillCls}
              >
                <Star className={cx('h-4.5 w-4.5', isFavorite && 'fill-current')} />
                {isFavorite ? 'Favourited' : 'Favourite'}
              </button>
              <a href={url} target="_blank" rel="noreferrer" className={pillCls}>
                <Download className="h-4.5 w-4.5" /> Download
              </a>
              <button
                type="button"
                onClick={() => void copyText('app-link', appLink ?? previewUrl ?? url)}
                className={pillCls}
              >
                {copied === 'app-link' ? <Check className="h-4.5 w-4.5 text-emerald-400" /> : <Share2 className="h-4.5 w-4.5" />}
                {copied === 'app-link' ? 'Link copied' : 'Share'}
              </button>
              {driveHref && (
                <a href={driveHref} target="_blank" rel="noreferrer" className={cx(pillCls, 'hidden 2xl:flex')}>
                  <ExternalLink className="h-4.5 w-4.5" /> Open in Drive
                </a>
              )}
              <div className="relative" data-watch-actions>
                <button
                  type="button"
                  aria-label="More actions"
                  aria-haspopup="menu"
                  aria-expanded={actionsOpen}
                  onClick={() => setActionsOpen((v) => !v)}
                  className={cx(pillCls, 'w-9 justify-center px-0')}
                >
                  <MoreHorizontal className="h-5 w-5" />
                </button>
                {actionsOpen && (
                  <div role="menu" className="absolute right-0 top-11 z-40 w-72 rounded-xl bg-[#212121] p-1.5 shadow-2xl ring-1 ring-white/10 animate-fade-in">
                    {driveHref && (
                      <a href={driveHref} target="_blank" rel="noreferrer" role="menuitem" className={copyBtnCls}>
                        <ExternalLink className="h-4.5 w-4.5 text-zinc-400" /> Open in Drive
                      </a>
                    )}
                    {previewUrl && (
                      <>
                        <button type="button" role="menuitem" className={copyBtnCls} onClick={() => void copyText('preview-link', previewUrl)}>
                          {copied === 'preview-link' ? <Check className="h-4.5 w-4.5 text-emerald-400" /> : <Link2 className="h-4.5 w-4.5 text-zinc-400" />} Copy preview link
                        </button>
                        <button type="button" role="menuitem" className={copyBtnCls} onClick={copyEmbed}>
                          {copied === 'embed' ? <Check className="h-4.5 w-4.5 text-emerald-400" /> : <Code className="h-4.5 w-4.5 text-zinc-400" />} Copy embed code
                        </button>
                      </>
                    )}
                    <button type="button" role="menuitem" className={copyBtnCls} onClick={copyLink}>
                      {copied === 'drive-link' ? <Check className="h-4.5 w-4.5 text-emerald-400" /> : <Copy className="h-4.5 w-4.5 text-zinc-400" />} Copy Drive link
                    </button>
                    {showSettings && (
                      <button type="button" role="menuitem" className={copyBtnCls} onClick={() => { setActionsOpen(false); onOpenDiagnostics(); }}>
                        <Activity className="h-4.5 w-4.5 text-zinc-400" /> Browser codec diagnostics
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Description box */}
          <section className="mt-4 rounded-xl bg-white/10 p-3 text-sm leading-relaxed text-zinc-100 transition hover:bg-white/[0.12]">
            <p className="font-medium text-white">
              {[
                file.sizeBytes ? formatBytes(file.sizeBytes) : null,
                probeDuration ? formatDuration(probeDuration) : null,
                file.modifiedTime ? formatDateShort(file.modifiedTime) : null,
                ext || null,
              ].filter(Boolean).join(' · ')}
              {matchedSidecars.length > 0 && (
                <span className="ml-2 inline-flex items-center gap-1 text-emerald-300">
                  <Captions className="h-3.5 w-3.5" /> {matchedSidecars.length} subtitle{matchedSidecars.length === 1 ? '' : 's'}
                </span>
              )}
            </p>
            {!descOpen ? (
              <>
                <p className="mt-1 line-clamp-2 text-zinc-200">{descSnippet}</p>
                <button type="button" onClick={() => setDescOpen(true)} className="mt-1 font-medium text-white hover:underline">
                  ...more
                </button>
              </>
            ) : (
              <>
                <div className="mt-3 grid gap-x-8 sm:grid-cols-2">
                  <DetailRow label="Container" value={info?.format ?? file.mimeType ?? '—'} />
                  <DetailRow
                    label="Video"
                    value={info?.video ? `${(info.video.codec ?? '?').toUpperCase()} ${info.video.width ?? ''}${info.video.height ? `×${info.video.height}` : ''}`.trim() : 'probing…'}
                  />
                  <DetailRow
                    label="Resolution"
                    value={info?.video?.width || info?.video?.height ? `${info.video.width ?? ''}${info.video.height ? `×${info.video.height}` : ''}`.trim() : (file.width && file.height ? `${file.width}×${file.height}` : '—')}
                  />
                  <DetailRow label="Bitrate" value={overallBitrate ? `${formatBitrate(overallBitrate)}${info?.video?.bitrate ? '' : ' (overall)'}` : '—'} />
                  <DetailRow label="Duration" value={formatDuration(probeDuration ?? undefined)} />
                  <DetailRow label="Size" value={formatBytes(file.sizeBytes)} />
                </div>

                {info && (info.audios.length > 0 || info.subtitles.length > 0) && (
                  <div className="mt-3 space-y-3 border-t border-white/10 pt-3">
                    {info.audios.length > 0 && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Audio tracks</p>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {info.audios.map((a) => (
                            <span key={a.number} className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-medium text-zinc-100 ring-1 ring-white/10">
                              {a.name || a.language || `Track ${a.number}`}{a.language && a.name ? ` (${a.language})` : ''}{a.codec ? ` · ${a.codec.toUpperCase()}` : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                    {info.subtitles.length > 0 && (
                      <div>
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Embedded subtitles</p>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {info.subtitles.map((a) => (
                            <span key={a.number} className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 ring-1 ring-emerald-400/25">
                              {a.name || a.language || `Track ${a.number}`}{a.language && a.name ? ` (${a.language})` : ''}{a.codec ? ` · ${a.codec.toUpperCase()}` : ''}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {matchedSidecars.length > 0 && (
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-white/10 pt-3">
                    <span className="flex items-center gap-1 text-xs font-semibold text-emerald-300"><Captions className="h-3.5 w-3.5" /> Subtitle files in folder:</span>
                    {matchedSidecars.map((s) => (
                      <span key={s.id} title={s.name} className="rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 ring-1 ring-emerald-400/25">
                        {s.langLabel} · .{s.ext}
                      </span>
                    ))}
                  </div>
                )}

                <p className="mt-3 break-all rounded-lg bg-black/30 px-3 py-2 font-mono text-xs text-zinc-400 ring-1 ring-white/10">
                  {prettyTitle(file.name)}
                </p>
                <p className="mt-2 text-xs leading-relaxed text-zinc-400">{descSnippet}</p>

                <div className="mt-3 border-t border-white/10 pt-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Shortcuts</p>
                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-zinc-300">
                    {[
                      ['F', 'Fullscreen'], ['T', 'Theater'], ['R', 'Reload'], ['← →', 'Prev / next'],
                      ['N / P', 'Next / prev'], ['M', 'Minimal chrome'], ['L', 'Lights-off'],
                    ].map(([k, v]) => (
                      <span key={k} className="flex items-center gap-1.5">
                        <kbd className="rounded bg-white/15 px-1.5 py-0.5 font-mono text-[11px] text-white">{k}</kbd> {v}
                      </span>
                    ))}
                  </div>
                  <p className="mt-2 text-xs text-zinc-500">
                    Track details are read with a few HTTP Range requests — the file is never downloaded in full. Playback controls live inside Google&apos;s preview player.
                  </p>
                </div>

                <button type="button" onClick={() => setDescOpen(false)} className="mt-3 flex items-center gap-1 font-medium text-white hover:underline">
                  Show less <ChevronDown className="h-4 w-4 rotate-180" />
                </button>
              </>
            )}
          </section>

          {/* In-folder strip on smaller screens (sidebar rail below covers xl) */}
          {siblings.length > 1 && (
            <section className="mt-6 xl:hidden">
              <h2 className="text-base font-bold text-white">In this folder</h2>
              <div className="ndp-scroll-x mt-3 flex gap-3 overflow-x-auto pb-2">
                {siblings.map((f) => {
                  const active = f.key === file.key;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      disabled={active}
                      onClick={() => onPlayFile(f)}
                      className="group w-44 shrink-0 text-left disabled:cursor-default sm:w-52"
                    >
                      <span className={cx(
                        'relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-zinc-900 ring-1 transition',
                        active ? 'ring-2 ring-white' : 'ring-white/10 group-hover:ring-white/30',
                      )}>
                        {f.thumbnail ? <img src={f.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Film className="h-6 w-6 text-zinc-700" />}
                        {active && <span className="absolute bottom-2 left-2 rounded-md bg-white px-1.5 py-0.5 text-[10px] font-bold text-black">NOW PLAYING</span>}
                        {!active && (
                          <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100">
                            <Play className="h-5 w-5 fill-white text-white" />
                          </span>
                        )}
                      </span>
                      <span className={cx('mt-2 line-clamp-2 block text-sm font-medium leading-snug', active ? 'text-white' : 'text-zinc-200')}>
                        {prettyTitle(f.name)}
                      </span>
                      <span className="text-xs text-zinc-500">
                        {[f.sizeBytes ? formatBytes(f.sizeBytes) : null, f.durationSec ? formatDuration(f.durationSec) : null].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>

        {/* Secondary column (Up Next rail) */}
        <aside className="min-w-0">
          <div className="ndp-scroll-x flex items-center gap-2 overflow-x-auto pb-1" aria-label="Up next filters">
            <button type="button" aria-pressed={queueFilter === 'all'} onClick={() => setQueueFilter('all')} className={chipBtn(queueFilter === 'all')}>All</button>
            <button type="button" aria-pressed={queueFilter === 'next'} onClick={() => setQueueFilter('next')} className={chipBtn(queueFilter === 'next')}>Up next</button>
            <button type="button" aria-pressed={queueFilter === 'prev'} onClick={() => setQueueFilter('prev')} className={chipBtn(queueFilter === 'prev')}>Earlier</button>
            <span className="ml-auto shrink-0 text-xs text-zinc-500">{upNext.length} videos</span>
          </div>

          {queueShown.length === 0 ? (
            <p className="mt-6 text-sm text-zinc-500">
              {queueFilter === 'next' ? 'No videos after this one in the queue.' : queueFilter === 'prev' ? 'No earlier videos in this folder.' : 'No other videos in this folder.'}
            </p>
          ) : (
            <div className="ndp-scroll-y mt-3 flex max-h-[calc(100vh-220px)] flex-col gap-2.5 overflow-y-auto pr-1">
              {queueShown.slice(0, 30).map((f, i) => {
                const isNext = queueFilter !== 'prev' && i === 0 && Boolean(nextFile) && f.key === nextFile?.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => onPlayFile(f)}
                    className="group flex w-full items-start gap-2.5 rounded-xl p-1.5 text-left transition hover:bg-white/10"
                  >
                    <span className="relative aspect-video w-[168px] shrink-0 overflow-hidden rounded-lg bg-zinc-900">
                      {f.thumbnail ? <img src={f.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" /> : <span className="flex h-full w-full items-center justify-center"><Film className="h-5 w-5 text-zinc-600" /></span>}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100">
                        <Play className="h-5 w-5 fill-white text-white" />
                      </span>
                      {f.durationSec ? (
                        <span className="absolute bottom-1 right-1 rounded bg-black/85 px-1 py-px text-[10px] font-medium text-white">{formatDuration(f.durationSec)}</span>
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1 py-0.5">
                      <span className="line-clamp-2 text-sm font-medium leading-snug text-zinc-100">{prettyTitle(f.name)}</span>
                      {isNext && <span className="mt-1 inline-block rounded bg-white px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-black">Next</span>}
                      <span className="mt-1 block text-xs text-zinc-400">
                        {[f.sizeBytes ? formatBytes(f.sizeBytes) : null, extOf(f.name).toUpperCase() || null, f.width && f.height ? `${f.width}×${f.height}` : null].filter(Boolean).join(' · ') || 'Video'}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
