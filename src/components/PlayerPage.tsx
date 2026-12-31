import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Captions, Check, Code, Copy, Download, ExternalLink, Film, Link2, ListVideo, Play, Share2, Star } from 'lucide-react';
import PreviewPlayer from './PreviewPlayer';
import { useAppStore } from '../lib/store';
import { previewEmbedUrl, streamUrl, webViewUrl } from '../lib/drive';
import { baseNameKey } from '../lib/subtitles';
import type { MediaInfo, PlayableFile, SidecarSubtitle } from '../lib/types';
import { cx, extOf, formatBitrate, formatBytes, formatDateShort, formatDuration, prettyTitle } from '../lib/utils';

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
      <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-zinc-500">{label}</span>
      <span className="min-w-0 text-right text-sm text-zinc-200">{value}</span>
    </div>
  );
}

export default function PlayerPage({ file, siblings, sidecars, onBack, onPlayFile, onOpenDiagnostics }: PlayerPageProps) {
  const settings = useAppStore((s) => s.settings);
  const favorites = useAppStore((s) => s.favorites);
  const toggleFavorite = useAppStore((s) => s.toggleFavorite);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [lightsOff, setLightsOff] = useState(false);
  const isFavorite = favorites.some((f) => f.key === file.key);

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

  useEffect(() => {
    let live = true;
    setInfo(null);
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
  const upNext = siblingIndex >= 0
    ? [...siblings.slice(siblingIndex + 1), ...siblings.slice(0, siblingIndex)]
    : siblings.filter((s) => s.key !== file.key);
  const prevFile = siblingIndex > 0 ? siblings[siblingIndex - 1] : undefined;
  const nextFile = siblingIndex >= 0 && siblingIndex < siblings.length - 1 ? siblings[siblingIndex + 1] : undefined;
  const queueLabel = siblingIndex >= 0 ? `${siblingIndex + 1} of ${siblings.length}` : undefined;
  const probeDuration = info?.durationSec ?? file.durationSec;
  const overallBitrate = info?.video?.bitrate
    ?? (file.sizeBytes && probeDuration ? (file.sizeBytes * 8) / probeDuration : undefined);
  const embeddedSubCount = info?.subtitles.length ?? 0;
  const ext = extOf(file.name).toUpperCase();

  const actionBtn =
    'flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20';

  return (
    <div className="mx-auto w-full max-w-[1600px] px-3 pb-16 pt-3 sm:px-6 sm:pt-4">
      {lightsOff && (
        <button
          type="button"
          aria-label="Turn lights back on"
          title="Lights on (Esc)"
          onClick={() => setLightsOff(false)}
          className="fixed inset-0 z-[60] cursor-default bg-black/88 backdrop-blur-[2px]"
        />
      )}
      <div className="mb-3 flex items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 rounded-full bg-white/5 px-3.5 py-2 text-sm font-medium text-zinc-200 ring-1 ring-white/10 transition hover:bg-white/10"
        >
          <ArrowLeft className="h-4 w-4" /> Library
        </button>
        <span className="hidden min-w-0 truncate text-sm text-zinc-500 sm:block">{file.name}</span>
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0">
          <div className={cx('relative', lightsOff && 'z-[70]')}>
            {settings.ambient && file.thumbnail && (
              <img
                src={file.thumbnail}
                alt=""
                aria-hidden
                className="pointer-events-none absolute -inset-3 h-full w-full scale-105 object-cover opacity-25 blur-2xl"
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

          <h1 className="mt-4 text-xl font-bold leading-snug text-white sm:text-2xl">{prettyTitle(file.name)}</h1>

          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span className="rounded-md bg-rose-600/20 px-2 py-1 font-bold text-rose-300 ring-1 ring-rose-500/40">
              {file.source === 'drive' ? 'GOOGLE DRIVE' : 'DEMO'}
            </span>
            {ext && <span className="rounded-md bg-white/5 px-2 py-1 font-semibold text-zinc-300 ring-1 ring-white/10">{ext}</span>}
            {file.durationSec ? <span>{formatDuration(file.durationSec)}</span> : null}
            {file.sizeBytes ? <span>{formatBytes(file.sizeBytes)}</span> : null}
            {file.width && file.height ? <span>{file.width}×{file.height}</span> : null}
            {file.modifiedTime ? <span>· {formatDateShort(file.modifiedTime)}</span> : null}
            {matchedSidecars.length > 0 && (
              <span className="flex items-center gap-1 text-emerald-300"><Captions className="h-3.5 w-3.5" /> {matchedSidecars.length} subtitle{matchedSidecars.length === 1 ? '' : 's'}</span>
            )}
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => toggleFavorite(file)}
              aria-pressed={isFavorite}
              className={isFavorite
                ? 'flex items-center gap-1.5 rounded-full bg-amber-400 px-4 py-2 text-sm font-semibold text-zinc-950 ring-1 ring-amber-200/70 transition hover:bg-amber-300'
                : actionBtn}
            >
              <Star className={cx('h-4 w-4', isFavorite && 'fill-current')} />
              {isFavorite ? 'Favourited' : 'Favourite'}
            </button>
            <a href={url} target="_blank" rel="noreferrer" className={actionBtn}>
              <Download className="h-4 w-4" /> Download file
            </a>
            {(file.webViewLink ?? (file.driveId ? webViewUrl(file.driveId) : null)) && (
              <a
                href={(file.webViewLink ?? webViewUrl(file.driveId!)) as string}
                target="_blank"
                rel="noreferrer"
                className={actionBtn}
              >
                <ExternalLink className="h-4 w-4" /> Open in Drive
              </a>
            )}
            {previewUrl && (
              <>
                <button type="button" onClick={() => void copyText('preview-link', previewUrl)} className={actionBtn}>
                  {copied === 'preview-link' ? <Check className="h-4 w-4 text-emerald-400" /> : <Link2 className="h-4 w-4" />} {copied === 'preview-link' ? 'Copied' : 'Copy preview link'}
                </button>
                <button type="button" onClick={copyEmbed} className={actionBtn}>
                  {copied === 'embed' ? <Check className="h-4 w-4 text-emerald-400" /> : <Code className="h-4 w-4" />} {copied === 'embed' ? 'Copied' : 'Copy embed code'}
                </button>
              </>
            )}
            <button type="button" onClick={copyLink} className={actionBtn}>
              {copied === 'drive-link' ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />} {copied === 'drive-link' ? 'Copied' : 'Copy Drive link'}
            </button>
            {appLink && (
              <button type="button" onClick={() => void copyText('app-link', appLink)} className={actionBtn}>
                {copied === 'app-link' ? <Check className="h-4 w-4 text-emerald-400" /> : <Share2 className="h-4 w-4" />} {copied === 'app-link' ? 'Copied' : 'Copy app link'}
              </button>
            )}
            <button
              type="button"
              onClick={onOpenDiagnostics}
              className="rounded-full bg-white/5 px-4 py-2 text-sm font-medium text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              Browser codec diagnostics
            </button>
          </div>

          {siblings.length > 1 && (
            <section className="mt-6 xl:hidden">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white">
                <ListVideo className="h-4 w-4 text-rose-500" /> In this folder
                <span className="text-xs font-medium text-zinc-500">{queueLabel}</span>
              </h2>
              <div className="ndp-scroll-x mt-3 flex gap-3 overflow-x-auto pb-2">
                {siblings.map((f) => {
                  const active = f.key === file.key;
                  return (
                    <button
                      key={f.key}
                      type="button"
                      disabled={active}
                      onClick={() => onPlayFile(f)}
                      className={cx(
                        'group w-40 shrink-0 text-left disabled:cursor-default sm:w-48',
                      )}
                    >
                      <span className={cx(
                        'relative flex aspect-video items-center justify-center overflow-hidden rounded-xl bg-zinc-900 ring-1 transition',
                        active ? 'ring-2 ring-rose-500' : 'ring-white/10 group-hover:ring-rose-500/60',
                      )}>
                        {f.thumbnail ? <img src={f.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Film className="h-6 w-6 text-zinc-700" />}
                        {active && <span className="absolute left-2 top-2 rounded-md bg-rose-600 px-1.5 py-0.5 text-[10px] font-bold text-white">NOW</span>}
                        {!active && (
                          <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100">
                            <Play className="h-5 w-5 fill-white text-white" />
                          </span>
                        )}
                      </span>
                      <span className={cx('mt-1.5 line-clamp-1 block text-xs font-medium', active ? 'text-rose-300' : 'text-zinc-200')}>
                        {prettyTitle(f.name)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          <p className="mt-4 break-all rounded-xl bg-zinc-900 px-3.5 py-2.5 font-mono text-xs text-zinc-500 ring-1 ring-white/10">
            {file.name}
          </p>
          {matchedSidecars.length === 0 && file.source === 'drive' && (
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              {embeddedSubCount > 0 ? (
                <>
                  This file contains {embeddedSubCount} embedded subtitle track(s). Google Drive&apos;s preview player renders them
                  (including ASS) and lets you switch audio/subtitle tracks from its gear menu — no extra files needed.
                </>
              ) : (
                <>
                  Tip: Drive&apos;s preview picks up a same-named <span className="text-zinc-300">.srt</span> file next to the video automatically.
                  Embedded MKV subtitle tracks also appear in the preview&apos;s gear menu when present.
                </>
              )}
            </p>
          )}
          {matchedSidecars.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="flex items-center gap-1 text-xs font-semibold text-emerald-300"><Captions className="h-3.5 w-3.5" /> Subtitle files in folder:</span>
              {matchedSidecars.map((s) => (
                <span key={s.id} title={s.name} className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 ring-1 ring-emerald-400/25">
                  {s.langLabel} · .{s.ext}
                </span>
              ))}
            </div>
          )}
        </div>

        <aside className="min-w-0 space-y-4">
          <section className="rounded-2xl bg-zinc-900/70 p-4 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white"><ListVideo className="h-4 w-4 text-rose-500" /> Up next</h2>
              <span className="text-xs text-zinc-500">{upNext.length} more</span>
            </div>
            {upNext.length === 0 ? (
              <p className="mt-3 text-sm text-zinc-500">No other videos in this folder.</p>
            ) : (
              <div className="ndp-scroll-y mt-3 max-h-[540px] space-y-1.5 overflow-y-auto pr-1">
                {upNext.slice(0, 30).map((f, i) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => onPlayFile(f)}
                    className={cx(
                      'group flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-white/5',
                      i === 0 && 'bg-rose-600/10 ring-1 ring-rose-500/30',
                    )}
                  >
                    <span className="relative flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-zinc-800 ring-1 ring-white/10">
                      {f.thumbnail ? <img src={f.thumbnail} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Film className="h-5 w-5 text-zinc-600" />}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition group-hover:opacity-100">
                        <Play className="h-4 w-4 fill-white text-white" />
                      </span>
                      {f.durationSec ? (
                        <span className="absolute bottom-1 right-1 rounded bg-black/80 px-1 py-px text-[9px] font-semibold text-white">{formatDuration(f.durationSec)}</span>
                      ) : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-2">
                        {i === 0 && <span className="shrink-0 rounded-md bg-rose-600 px-1.5 py-px text-[9px] font-bold uppercase tracking-wide text-white">Next</span>}
                        <span className="line-clamp-2 text-sm font-medium leading-snug text-zinc-100">{prettyTitle(f.name)}</span>
                      </span>
                      <span className="text-xs text-zinc-500">
                        {[f.sizeBytes ? formatBytes(f.sizeBytes) : null, f.width && f.height ? `${f.width}×${f.height}` : null].filter(Boolean).join(' · ') || 'Video'}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl bg-zinc-900/70 p-4 ring-1 ring-white/10">
            <h2 className="text-sm font-bold text-white">File details</h2>
            <div className="mt-2 divide-y divide-white/5">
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
              <DetailRow label="Duration" value={formatDuration(info?.durationSec ?? file.durationSec)} />
              <DetailRow
                label="Audio"
                value={info ? (info.audios.length ? info.audios.map((a) => `${a.name ?? `Track ${a.number}`}${a.language ? ` (${a.language})` : ''}`).join(', ') : 'None detected') : 'probing…'}
              />
              <DetailRow label="Embedded subs" value={info ? String(info.subtitles.length) : '—'} />
              <DetailRow label="Sidecar subs" value={String(matchedSidecars.length)} />
              <DetailRow label="Size" value={formatBytes(file.sizeBytes)} />
              <DetailRow label="Modified" value={formatDateShort(file.modifiedTime)} />
            </div>
            {info && (info.audios.length > 0 || info.subtitles.length > 0) && (
              <div className="mt-4 space-y-3 border-t border-white/5 pt-3">
                {info.audios.length > 0 && (
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Audio tracks</p>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {info.audios.map((a) => (
                        <span key={a.number} className="rounded-full bg-white/5 px-2.5 py-1 text-[11px] font-medium text-zinc-200 ring-1 ring-white/10">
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
                        <span key={a.number} className="rounded-full bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 ring-1 ring-emerald-400/25">
                          {a.name || a.language || `Track ${a.number}`}{a.language && a.name ? ` (${a.language})` : ''}{a.codec ? ` · ${a.codec.toUpperCase()}` : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              Details are read with a few HTTP Range requests (Mediabunny demuxer) — the file itself is never downloaded in full.
            </p>
          </section>

          <section className="rounded-2xl bg-zinc-900/70 p-4 ring-1 ring-white/10">
            <h2 className="text-sm font-bold text-white">Shortcuts</h2>
            <div className="mt-2 space-y-1.5 text-xs text-zinc-400">
              {[
                ['F', 'Fullscreen'], ['T', 'Theater width'], ['R', 'Reload preview'],
                ['← →', 'Previous / next video'], ['N / P', 'Next / previous video'],
                ['M', 'Minimal ↔ full Drive chrome'], ['L', 'Lights-off cinema mode'],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-3">
                  <span>{v}</span>
                  <kbd className="rounded bg-white/10 px-2 py-0.5 font-mono text-[11px] text-zinc-200">{k}</kbd>
                </div>
              ))}
              <p className="pt-1 leading-relaxed text-zinc-500">
                Playback controls (play, seek, volume, tracks, quality) live inside Google&apos;s preview player itself.
              </p>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
