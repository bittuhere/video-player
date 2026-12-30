import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Captions, Check, Copy, Download, ExternalLink, Film, ListVideo, Play } from 'lucide-react';
const VideoPlayer = lazy(() => import('./VideoPlayer'));
import { useAppStore } from '../lib/store';
import { streamUrl, webViewUrl } from '../lib/drive';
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
  const setSettings = useAppStore((s) => s.setSettings);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [copied, setCopied] = useState(false);

  const url = useMemo(
    () => (file.source === 'drive' && file.driveId ? streamUrl(settings.apiKey, file.driveId) : file.directUrl ?? ''),
    [file, settings.apiKey],
  );

  const matchedSidecars = useMemo(() => {
    const vk = baseNameKey(file.name);
    if (!vk) return [];
    return sidecars.filter((s) => {
      const sk = baseNameKey(s.name);
      return sk !== '' && (sk === vk || vk.startsWith(`${sk} `) || sk.startsWith(`${vk} `));
    });
  }, [file.name, sidecars]);

  useEffect(() => {
    let live = true;
    setInfo(null);
    void import('../lib/mediaProbe')
      .then((m) => m.probeMedia(url))
      .then((i) => { if (live) setInfo(i); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [url]);

  const copyLink = async () => {
    const link = file.webViewLink ?? (file.driveId ? webViewUrl(file.driveId) : url);
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  };

  const upNext = siblings.filter((s) => s.key !== file.key);
  const embeddedSubCount = info?.subtitles.length ?? 0;
  const ext = extOf(file.name).toUpperCase();

  return (
    <div className="mx-auto w-full max-w-[1600px] px-3 pb-16 pt-3 sm:px-6 sm:pt-4">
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
          <div className="relative">
            {settings.ambient && file.thumbnail && (
              <img
                src={file.thumbnail}
                alt=""
                aria-hidden
                className="pointer-events-none absolute -inset-3 h-full w-full scale-105 object-cover opacity-25 blur-2xl"
              />
            )}
            <div className="relative overflow-hidden rounded-2xl ring-1 ring-white/15">
              <Suspense
                fallback={
                  <div className="flex aspect-video w-full items-center justify-center bg-black text-sm text-zinc-400">
                    Loading player…
                  </div>
                }
              >
                <VideoPlayer
                  file={file}
                  sidecars={matchedSidecars}
                  siblings={siblings}
                  onPlaySibling={onPlayFile}
                  onBack={onBack}
                />
              </Suspense>
            </div>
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
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20"
            >
              <Download className="h-4 w-4" /> Download file
            </a>
            {(file.webViewLink ?? (file.driveId ? webViewUrl(file.driveId) : null)) && (
              <a
                href={(file.webViewLink ?? webViewUrl(file.driveId!)) as string}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20"
              >
                <ExternalLink className="h-4 w-4" /> Open in Drive
              </a>
            )}
            <button
              type="button"
              onClick={() => void copyLink()}
              className="flex items-center gap-1.5 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20"
            >
              {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy Drive link'}
            </button>
            <button
              type="button"
              onClick={onOpenDiagnostics}
              className="rounded-full bg-white/5 px-4 py-2 text-sm font-medium text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10"
            >
              Browser codec diagnostics
            </button>
          </div>

          <p className="mt-4 break-all rounded-xl bg-zinc-900 px-3.5 py-2.5 font-mono text-xs text-zinc-500 ring-1 ring-white/10">
            {file.name}
          </p>
          {matchedSidecars.length === 0 && file.source === 'drive' && (
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              {embeddedSubCount > 0 ? (
                <>
                  This file contains {embeddedSubCount} embedded subtitle track(s). Browsers can't render embedded ASS in the
                  compatibility player, so for subtitles in every mode (with your chosen styling), add a same-named sidecar next to
                  the video in Drive (e.g. <span className="text-zinc-300">Movie.2024.en.srt</span>). SRT, WebVTT and ASS sidecars are supported.
                </>
              ) : (
                <>
                  Tip: no matching subtitles found. For sidecar subtitles, upload a file with the same base name next to the video
                  (e.g. <span className="text-zinc-300">Movie.2024.mkv</span> + <span className="text-zinc-300">Movie.2024.en.srt</span>). SRT, WebVTT and ASS are supported.
                </>
              )}
            </p>
          )}
        </div>

        <aside className="min-w-0 space-y-4">
          <section className="rounded-2xl bg-zinc-900/70 p-4 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-bold text-white"><ListVideo className="h-4 w-4 text-rose-500" /> Up next</h2>
              <label className="flex items-center gap-2 text-xs text-zinc-400">
                Autoplay
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoplayNext}
                  aria-label="Autoplay next"
                  onClick={() => setSettings({ autoplayNext: !settings.autoplayNext })}
                  className={cx('h-5 w-9 rounded-full p-0.5 transition', settings.autoplayNext ? 'bg-rose-600' : 'bg-zinc-600')}
                >
                  <span className={cx('block h-4 w-4 rounded-full bg-white transition-transform', settings.autoplayNext && 'translate-x-4')} />
                </button>
              </label>
            </div>
            {upNext.length === 0 ? (
              <p className="mt-3 text-sm text-zinc-500">No other videos in this folder.</p>
            ) : (
              <div className="mt-3 space-y-1.5">
                {upNext.slice(0, 30).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => onPlayFile(f)}
                    className="group flex w-full items-center gap-3 rounded-xl p-2 text-left transition hover:bg-white/5"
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
                      <span className="line-clamp-2 text-sm font-medium leading-snug text-zinc-100">{prettyTitle(f.name)}</span>
                      <span className="text-xs text-zinc-500">
                        {[f.sizeBytes ? formatBytes(f.sizeBytes) : null, f.width && f.height ? `${f.width}×${f.height}` : null].filter(Boolean).join(' · ')}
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
              <DetailRow label="Bitrate" value={info?.video?.bitrate ? formatBitrate(info.video.bitrate) : '—'} />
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
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              Details are read with a few HTTP Range requests (Mediabunny demuxer) — the file itself is never downloaded in full.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
