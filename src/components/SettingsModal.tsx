import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle, Check, Copy, Eye, EyeOff, Loader2, RefreshCw, Trash2, X,
} from 'lucide-react';
import { DEFAULT_SETTINGS, useAppStore } from '../lib/store';
import { listFolder, parseDriveId } from '../lib/drive';
import { detectCapabilities } from '../lib/capabilities';
import type { Capabilities } from '../lib/capabilities';
import type { EnginePref, TranscodeMode } from '../lib/types';
import { cx } from '../lib/utils';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialSection?: 'connection' | 'playback' | 'subtitles' | 'diagnostics';
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between rounded-xl bg-zinc-900 px-3.5 py-2.5 ring-1 ring-white/10">
      <span className="text-sm font-medium text-zinc-200">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={cx('h-6 w-11 shrink-0 rounded-full p-0.5 transition', checked ? 'bg-rose-600' : 'bg-zinc-600')}
      >
        <span className={cx('block h-5 w-5 rounded-full bg-white transition-transform', checked && 'translate-x-5')} />
      </button>
    </div>
  );
}

function Seg<T extends string | number>({ options, value, onChange }: {
  options: Array<{ value: T; label: string }>;
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="flex gap-1.5">
      {options.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          onClick={() => onChange(o.value)}
          className={cx(
            'flex-1 rounded-lg px-2 py-2 text-xs font-semibold ring-1 transition',
            value === o.value ? 'bg-rose-600 text-white ring-rose-500' : 'bg-zinc-900 text-zinc-300 ring-white/10 hover:bg-zinc-800',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const SUB_COLORS = ['#ffffff', '#fde047', '#67e8f9', '#a3e635', '#f9a8d4', '#fdba74'];

export default function SettingsModal({ open, onClose, initialSection }: SettingsModalProps) {
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const setSubtitlePrefs = useAppStore((s) => s.setSubtitlePrefs);
  const clearHistory = useAppStore((s) => s.clearHistory);
  const historyCount = useAppStore((s) => Object.keys(s.progress).length);

  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [proxyDraft, setProxyDraft] = useState('');
  const [folderDraft, setFolderDraft] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [caps, setCaps] = useState<Capabilities | null>(null);
  const [capsLoading, setCapsLoading] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [copied, setCopied] = useState(false);

  const refs = {
    connection: useRef<HTMLElement>(null),
    playback: useRef<HTMLElement>(null),
    subtitles: useRef<HTMLElement>(null),
    diagnostics: useRef<HTMLElement>(null),
  };

  const runCaps = () => {
    setCapsLoading(true);
    void detectCapabilities().then((c) => { setCaps(c); setCapsLoading(false); }).catch(() => setCapsLoading(false));
  };

  useEffect(() => {
    if (!open) return;
    // Credential fields always start empty — saved API key / folder ID are
    // never displayed back. Typing replaces the active value; leaving a
    // field empty keeps the currently active (built-in or saved) value.
    setApiKeyDraft('');
    setFolderDraft('');
    setProxyDraft(settings.proxyUrl);
    setTestResult(null);
    setConfirmClear(false);
    setConfirmReset(false);
    runCaps();
    if (initialSection) {
      const t = setTimeout(() => refs[initialSection].current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
      return () => clearTimeout(t);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const parsedFolder = parseDriveId(folderDraft);
  const folderValid = folderDraft.trim() === '' || parsedFolder !== null;

  const testConnection = async () => {
    const key = apiKeyDraft.trim() || settings.apiKey;
    const folderId = parsedFolder ?? settings.folderId;
    if (!key && !(proxyDraft.trim() || settings.proxyUrl)) { setTestResult({ ok: false, msg: 'Enter an API key (or a proxy URL) first.' }); return; }
    setTesting(true);
    setTestResult(null);
    try {
      const r = await listFolder(key, folderId, { pageSize: 5 });
      const names = r.files.slice(0, 3).map((f) => f.name).join(', ');
      setTestResult({
        ok: true,
        msg: `Connected. The folder is readable${names ? ` — first items: ${names}` : ' (folder appears empty)'}.`,
      });
    } catch (e) {
      setTestResult({ ok: false, msg: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  const saveConnection = () => {
    const key = apiKeyDraft.trim() || settings.apiKey;
    const folderId = parsedFolder ?? (folderDraft.trim() || settings.folderId);
    setSettings({ apiKey: key, folderId, proxyUrl: proxyDraft.trim() });
    onClose();
  };

  const copyReport = async () => {
    if (!caps) return;
    const lines = [
      `StreamDrive diagnostics`,
      `Browser: ${caps.browser} (${caps.platform})`,
      `MediaSource: ${caps.mediaSource ? 'yes' : 'no'}`,
      `MSE AVC/HEVC(10)/AV1/VP9: ${caps.mseAvc}/${caps.mseHevc || caps.mseHevc10}/${caps.mseAv1}/${caps.mseVp9}`,
      `WebCodecs decode AVC/HEVC/HEVC10/AV1: ${caps.decodeAvc}/${caps.decodeHevc}/${caps.decodeHevc10}/${caps.decodeAv1}`,
      `WebCodecs encode AVC: ${caps.encodeAvc}`,
      `Platform: ${navigator.platform} · UA: ${navigator.userAgent}`,
      `Native canPlayType: matroska="${caps.nativeMatroska}" hevc-mp4="${caps.nativeHevcInMp4}" av1-mp4="${caps.nativeAv1InMp4}"`,
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard unavailable */ }
  };

  const capRow = (label: string, value: boolean | string) => (
    <div className="flex items-center justify-between rounded-lg bg-zinc-900 px-3 py-2 ring-1 ring-white/10">
      <span className="text-sm text-zinc-300">{label}</span>
      {typeof value === 'boolean' ? (
        <span className={cx('flex items-center gap-1 text-xs font-bold', value ? 'text-emerald-400' : 'text-zinc-500')}>
          {value ? <Check className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
          {value ? 'YES' : 'NO'}
        </span>
      ) : (
        <span className="text-xs font-semibold text-zinc-200">{value}</span>
      )}
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-3 backdrop-blur-sm sm:p-6" onClick={onClose}>
      <div
        className="my-auto w-full max-w-2xl rounded-3xl bg-zinc-950 shadow-2xl ring-1 ring-white/15 animate-fade-in"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Settings"
      >
        <div className="sticky top-0 flex items-center justify-between rounded-t-3xl bg-zinc-950 px-6 py-4 ring-1 ring-white/10">
          <h2 className="text-lg font-bold text-white">Settings</h2>
          <button type="button" aria-label="Close settings" onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/5 text-zinc-300 ring-1 ring-white/10 transition hover:bg-white/10">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-8 px-6 py-6">
          {/* Connection */}
          <section ref={refs.connection} className="scroll-mt-24">
            <h3 className="text-base font-bold text-white">Google Drive connection</h3>
            <p className="mt-1 text-sm leading-relaxed text-zinc-400">
              {'Free key: Google Cloud Console → enable the Drive API → create an API key → restrict it to Drive API + your HTTP referrers.'}{' '}
              <a className="text-rose-400 underline hover:text-rose-300" href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">
                console.cloud.google.com/apis/credentials
              </a>
            </p>
            <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-zinc-500" htmlFor="ndp-apikey">API key</label>
            <div className="relative mt-1.5">
              <input
                id="ndp-apikey"
                type={showKey ? 'text' : 'password'}
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
                placeholder={settings.apiKey ? '••••••••••••••••' : 'Paste your Google Drive API key'}
                autoComplete="off"
                className="h-11 w-full rounded-xl bg-zinc-900 pl-3.5 pr-11 font-mono text-sm text-zinc-100 ring-1 ring-white/10 outline-none placeholder:text-zinc-600 focus:ring-rose-500"
              />
              <button
                type="button"
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                onClick={() => setShowKey((s) => !s)}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-zinc-400 hover:text-white"
              >
                {showKey ? <EyeOff className="h-4.5 w-4.5" /> : <Eye className="h-4.5 w-4.5" />}
              </button>
            </div>

            <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-zinc-500" htmlFor="ndp-folder">Root folder link or ID</label>
            <input
              id="ndp-folder"
              type="text"
              value={folderDraft}
              onChange={(e) => setFolderDraft(e.target.value)}
              placeholder={settings.folderId ? '••••••••••••••••' : 'Paste a Drive folder link or ID'}
              className={cx('mt-1.5 h-11 w-full rounded-xl bg-zinc-900 px-3.5 text-sm text-zinc-100 ring-1 outline-none placeholder:text-zinc-600 focus:ring-rose-500',
                folderValid ? 'ring-white/10' : 'ring-red-500')}
            />
            {!folderValid ? (
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-red-400"><AlertTriangle className="h-3.5 w-3.5" /> That doesn&apos;t look like a Drive folder link or ID.</p>
            ) : folderDraft.trim() ? (
              <p className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-400"><Check className="h-3.5 w-3.5" /> Folder ID detected: <span className="font-mono">{parsedFolder}</span></p>
            ) : null}

            <label className="mt-4 block text-xs font-semibold uppercase tracking-wide text-zinc-500" htmlFor="ndp-proxy">Proxy URL (optional — Cloudflare Worker)</label>
            <input
              id="ndp-proxy"
              type="text"
              value={proxyDraft}
              onChange={(e) => setProxyDraft(e.target.value)}
              placeholder="https://your-worker.example.workers.dev"
              autoComplete="off"
              spellCheck={false}
              className="mt-1.5 h-11 w-full rounded-xl bg-zinc-900 px-3.5 font-mono text-sm text-zinc-100 ring-1 ring-white/10 outline-none placeholder:text-zinc-600 focus:ring-rose-500"
            />
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
              Route Drive API calls through your own Cloudflare Worker so the API key stays server-side and never ships to the browser. See <span className="text-zinc-300">cloudflare-worker/README.md</span> in the project folder.
            </p>

            {testResult && (
              <div className={cx('mt-3 flex items-start gap-2 rounded-xl p-3 text-sm ring-1',
                testResult.ok ? 'bg-emerald-950/60 text-emerald-200 ring-emerald-500/30' : 'bg-red-950/60 text-red-200 ring-red-500/30')}>
                {testResult.ok ? <Check className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                <span className="whitespace-pre-line leading-relaxed">{testResult.msg}</span>
              </div>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void testConnection()}
                disabled={testing}
                className="flex items-center gap-2 rounded-full bg-white/10 px-4 py-2 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/20 disabled:opacity-60"
              >
                {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Test connection
              </button>
              <button
                type="button"
                onClick={saveConnection}
                disabled={!folderValid}
                className="rounded-full bg-rose-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50"
              >
                Save &amp; close
              </button>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-zinc-500">
              Security note: a browser API key is visible to visitors of the deployed site by design — that&apos;s why you must
              restrict it by HTTP referrer (only your <span className="text-zinc-300">*.github.io</span> domain and <span className="text-zinc-300">localhost</span>)
              and by API (Drive API only). Anyone else can&apos;t use it from another site.
            </p>
          </section>

          {/* Playback */}
          <section ref={refs.playback} className="scroll-mt-24">
            <h3 className="text-base font-bold text-white">Playback</h3>
            <p className="mt-1 text-sm text-zinc-400">Engine used for new videos. <b className="text-zinc-200">Auto</b> tries native Range streaming first and falls back automatically if your browser can&apos;t decode the file.</p>
            <div className="mt-3">
              <Seg<EnginePref>
                value={settings.enginePref}
                onChange={(v) => setSettings({ enginePref: v })}
                options={[
                  { value: 'auto', label: 'Auto' },
                  { value: 'native', label: 'Native only' },
                  { value: 'transcode', label: 'Compatibility' },
                ]}
              />
            </div>
            <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-zinc-500">Compatibility mode</p>
            <div className="mt-1.5">
              <Seg<TranscodeMode>
                value={settings.transcodeMode}
                onChange={(v) => setSettings({ transcodeMode: v })}
                options={[
                  { value: 'remux', label: 'Remux packets (fastest)' },
                  { value: 'h264', label: 'Re-encode to H.264' },
                ]}
              />
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-zinc-500">
              Remux copies the original codecs into fragmented MP4 (needs browser HEVC-in-MSE support). H.264 re-encode works almost everywhere WebCodecs exists, but uses CPU.
            </p>
            {settings.transcodeMode === 'h264' && (
              <>
                <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-zinc-500">Re-encode height</p>
                <div className="mt-1.5">
                  <Seg<number>
                    value={settings.transcodeMaxHeight}
                    onChange={(v) => setSettings({ transcodeMaxHeight: v })}
                    options={[
                      { value: 480, label: '480p · fastest' },
                      { value: 720, label: '720p · balanced' },
                      { value: 1080, label: '1080p' },
                      { value: 0, label: 'Original' },
                    ]}
                  />
                </div>
              </>
            )}
            <div className="mt-4 space-y-2">
              <Toggle label="Autoplay next video" checked={settings.autoplayNext} onChange={(v) => setSettings({ autoplayNext: v })} />
              <Toggle label="Ambient glow behind player" checked={settings.ambient} onChange={(v) => setSettings({ ambient: v })} />
              <Toggle label="Auto-hide controls while playing" checked={settings.controlsAutohide} onChange={(v) => setSettings({ controlsAutohide: v })} />
            </div>
            <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-zinc-500">Preferred audio language</p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-500">Applied automatically in Compatibility mode (native playback can't switch tracks). For multi-audio anime files, Hindi is picked when present.</p>
            <div className="mt-1.5">
              <Seg<string>
                value={settings.preferredAudio}
                onChange={(v) => setSettings({ preferredAudio: v })}
                options={[
                  { value: 'hi', label: 'Hindi first' },
                  { value: 'en', label: 'English first' },
                  { value: 'ja', label: 'Japanese first' },
                  { value: 'primary', label: 'File default' },
                ]}
              />
            </div>
            <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-zinc-500">Subtitles by default</p>
            <div className="mt-1.5">
              <Seg<'en' | 'off'>
                value={settings.defaultSubtitles}
                onChange={(v) => setSettings({ defaultSubtitles: v })}
                options={[
                  { value: 'en', label: 'English if available' },
                  { value: 'off', label: 'Always off' },
                ]}
              />
            </div>
          </section>

          {/* Subtitles */}
          <section ref={refs.subtitles} className="scroll-mt-24">
            <h3 className="text-base font-bold text-white">Subtitles</h3>
            <p className="mt-1 text-sm text-zinc-400">Applies to sidecar (.srt/.vtt/.ass) and embedded text tracks.</p>
            <div className="mt-3 rounded-xl bg-zinc-900 px-3.5 py-3 ring-1 ring-white/10">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-200">Size</span>
                <span className="text-xs font-semibold text-zinc-400">{Math.round(settings.subtitles.scale * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.7}
                max={1.7}
                step={0.1}
                value={settings.subtitles.scale}
                onChange={(e) => setSubtitlePrefs({ scale: Number(e.target.value) })}
                className="ndp-range w-full"
                aria-label="Subtitle size"
              />
              <div className="mt-3 flex items-center justify-between">
                <span className="text-sm font-medium text-zinc-200">Color</span>
                <div className="flex items-center gap-1.5">
                  {SUB_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Subtitle color ${c}`}
                      onClick={() => setSubtitlePrefs({ color: c })}
                      className={cx('h-6 w-6 rounded-full ring-2 transition', settings.subtitles.color === c ? 'ring-rose-500' : 'ring-white/20 hover:ring-white/50')}
                      style={{ backgroundColor: c }}
                    />
                  ))}
                  <input
                    type="color"
                    value={settings.subtitles.color}
                    onChange={(e) => setSubtitlePrefs({ color: e.target.value })}
                    className="h-6 w-8 cursor-pointer rounded bg-transparent"
                    aria-label="Custom subtitle color"
                  />
                </div>
              </div>
              <div className="mt-3">
                <Toggle label="Cue background" checked={settings.subtitles.background} onChange={(v) => setSubtitlePrefs({ background: v })} />
              </div>
              <div className="mt-3 rounded-lg bg-black/70 px-3 py-2 text-center">
                <span
                  className="inline-block px-1.5 py-0.5 font-medium"
                  style={{
                    color: settings.subtitles.color,
                    backgroundColor: settings.subtitles.background ? 'rgba(0,0,0,0.78)' : 'transparent',
                    fontSize: `${Math.round(17 * settings.subtitles.scale)}px`,
                  }}
                >
                  Subtitle preview text
                </span>
              </div>
            </div>
          </section>

          {/* Diagnostics */}
          <section ref={refs.diagnostics} className="scroll-mt-24">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Diagnostics</h3>
              <button type="button" onClick={runCaps} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/15 hover:bg-white/20">
                <RefreshCw className={cx('h-3.5 w-3.5', capsLoading && 'animate-spin')} /> Re-check
              </button>
            </div>
            <p className="mt-1 text-sm text-zinc-400">What this browser can actually decode — the reason HEVC 10-bit files do or don&apos;t play natively.</p>
            {capsLoading && !caps ? (
              <p className="mt-3 flex items-center gap-2 text-sm text-zinc-400"><Loader2 className="h-4 w-4 animate-spin" /> Probing codecs…</p>
            ) : caps ? (
              <div className="mt-3 space-y-1.5">
                {capRow('Browser', `${caps.browser} · ${caps.platform}`)}
                {capRow('MediaSource (MSE)', caps.mediaSource)}
                {capRow('MSE H.264', caps.mseAvc)}
                {capRow('MSE HEVC / HEVC 10-bit', caps.mseHevc || caps.mseHevc10 ? `HEVC${caps.mseHevc10 ? ' 10-bit' : ''} yes` : false)}
                {capRow('MSE AV1 / VP9', caps.mseAv1 || caps.mseVp9)}
                {capRow('WebCodecs present', caps.webCodecs)}
                {capRow('Hardware decode H.264', caps.decodeAvc)}
                {capRow('Hardware decode HEVC', caps.decodeHevc)}
                {capRow('Hardware decode HEVC 10-bit', caps.decodeHevc10)}
                {capRow('Hardware decode AV1', caps.decodeAv1)}
                {capRow('Hardware encode H.264 (transcode)', caps.encodeAvc)}
                {capRow('Native <video> Matroska MKV', caps.nativeMatroska || '"" (no)')}
                {capRow('Native <video> HEVC in MP4', caps.nativeHevcInMp4 || '"" (no)')}
              </div>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => void copyReport()} disabled={!caps} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20 disabled:opacity-50">
                {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy report'}
              </button>
              {confirmClear ? (
                <span className="flex items-center gap-2">
                  <button type="button" onClick={() => { clearHistory(); setConfirmClear(false); }} className="rounded-full bg-red-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-red-500">
                    Confirm clear ({historyCount})
                  </button>
                  <button type="button" onClick={() => setConfirmClear(false)} className="rounded-full bg-white/10 px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20">Cancel</button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirmClear(true)} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20">
                  <Trash2 className="h-4 w-4" /> Clear watch history
                </button>
              )}
              {confirmReset ? (
                <span className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { setSettings({ ...DEFAULT_SETTINGS, apiKey: settings.apiKey, folderId: settings.folderId }); setConfirmReset(false); }}
                    className="rounded-full bg-red-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-red-500"
                  >
                    Confirm reset
                  </button>
                  <button type="button" onClick={() => setConfirmReset(false)} className="rounded-full bg-white/10 px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20">Cancel</button>
                </span>
              ) : (
                <button type="button" onClick={() => setConfirmReset(true)} className="rounded-full bg-white/10 px-3.5 py-2 text-sm font-semibold text-white ring-1 ring-white/15 hover:bg-white/20">
                  Reset preferences
                </button>
              )}
            </div>
            <p className="mt-2 text-xs text-zinc-500">Reset keeps your API key &amp; folder. Watch history/bookmarks live only in this browser.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
