export interface Capabilities {
  browser: string;
  platform: string;
  mediaSource: boolean;
  mseAvc: boolean;
  mseHevc: boolean;
  mseHevc10: boolean;
  mseAv1: boolean;
  mseVp9: boolean;
  webCodecs: boolean;
  decodeAvc: boolean;
  decodeHevc: boolean;
  decodeHevc10: boolean;
  decodeAv1: boolean;
  encodeAvc: boolean;
  nativeMatroska: string; // 'probably' | 'maybe' | ''
  nativeHevcInMp4: string;
  nativeAv1InMp4: string;
}

let cachedCaps: Promise<Capabilities> | null = null;

/** Cached capability probe — safe to call repeatedly (one detection per session). */
export function getCapabilities(): Promise<Capabilities> {
  if (!cachedCaps) {
    cachedCaps = detectCapabilities().catch((e) => {
      cachedCaps = null;
      throw e;
    });
  }
  return cachedCaps;
}

function mseSupported(mime: string): boolean {
  try {
    return typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(mime);
  } catch {
    return false;
  }
}

function canPlay(mime: string): string {
  try {
    const v = document.createElement('video');
    return v.canPlayType(mime);
  } catch {
    return '';
  }
}

async function decoderSupported(codecs: string[], width = 1920, height = 1080): Promise<boolean> {
  const VD = (window as unknown as { VideoDecoder?: typeof VideoDecoder }).VideoDecoder;
  if (!VD) return false;
  for (const codec of codecs) {
    try {
      const r = await VD.isConfigSupported({ codec, codedWidth: width, codedHeight: height });
      if (r.supported) return true;
    } catch { /* try next */ }
  }
  return false;
}

async function encoderSupportedAvc(): Promise<boolean> {
  const VE = (window as unknown as { VideoEncoder?: typeof VideoEncoder }).VideoEncoder;
  if (!VE) return false;
  try {
    const r = await VE.isConfigSupported({
      codec: 'avc1.640028',
      width: 1280,
      height: 720,
      bitrate: 2_500_000,
      framerate: 30,
    });
    return !!r.supported;
  } catch {
    return false;
  }
}

function browserName(): string {
  const ua = navigator.userAgent;
  if (/Edg\//.test(ua)) return 'Microsoft Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/SamsungBrowser\//.test(ua)) return 'Samsung Internet';
  if (/CriOS\//.test(ua)) return 'Chrome (iOS)';
  if (/FxiOS\//.test(ua)) return 'Firefox (iOS)';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'Unknown browser';
}

export async function detectCapabilities(): Promise<Capabilities> {
  const hasWebCodecs = 'VideoDecoder' in window && 'VideoEncoder' in window;
  const [decAvc, decHevc, decHevc10, decAv1, encAvc] = await Promise.all([
    decoderSupported(['avc1.640028', 'avc1.42001f']),
    decoderSupported(['hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0', 'hvc1.1.6.L120.B0', 'hev1.1.6.L120.B0']),
    decoderSupported(['hvc1.2.4.L93.B0', 'hev1.2.4.L93.B0', 'hvc1.2.4.L120.B0', 'hev1.2.4.L120.B0', 'hvc1.2.4.L150.B0']),
    decoderSupported(['av01.0.15M.08']),
    encoderSupportedAvc(),
  ]);
  return {
    browser: browserName(),
    platform: navigator.platform || '—',
    mediaSource: typeof MediaSource !== 'undefined',
    mseAvc: mseSupported('video/mp4; codecs="avc1.640028,mp4a.40.2"'),
    mseHevc: ['hvc1.1.6.L93.B0', 'hvc1.1.6.L120.B0', 'hev1.1.6.L93.B0'].some((c) => mseSupported(`video/mp4; codecs="${c},mp4a.40.2"`)),
    mseHevc10: ['hvc1.2.4.L93.B0', 'hvc1.2.4.L120.B0', 'hev1.2.4.L93.B0', 'hev1.2.4.L120.B0'].some((c) => mseSupported(`video/mp4; codecs="${c},mp4a.40.2"`)),
    mseAv1: mseSupported('video/mp4; codecs="av01.0.15M.08,mp4a.40.2"'),
    mseVp9: mseSupported('video/webm; codecs="vp9,opus"'),
    webCodecs: hasWebCodecs,
    decodeAvc: decAvc,
    decodeHevc: decHevc,
    decodeHevc10: decHevc10,
    decodeAv1: decAv1,
    encodeAvc: encAvc,
    nativeMatroska: canPlay('video/x-matroska'),
    nativeHevcInMp4: canPlay('video/mp4; codecs="hvc1.2.4.L120.B0"'),
    nativeAv1InMp4: canPlay('video/mp4; codecs="av01.0.15M.08"'),
  };
}

/** One-line explanation used in the player error panel. */
export function explainHevc(): string {
  return (
    'HEVC/H.265 10-bit MKV is the hardest format for browsers: Chrome/Firefox on many systems cannot decode 10-bit HEVC in a ' +
    '<video> element at all (Firefox has no HEVC decoder on most platforms; Chrome needs HEVC hardware/OS support). This player ' +
    'handles it two ways: (1) native Range streaming when the browser can play it, and (2) a WebCodecs compatibility mode that ' +
    'demuxes the MKV over HTTP Range and re-encodes on the fly to H.264 fragmented MP4 for MediaSource — playback starts after ' +
    'a few seconds instead of downloading the whole file. The player automatically retries both paths (packet-copy remux and decode to H.264) if one produces no video frames, and reports clearly if neither works. To see exactly what your browser supports, open Settings → Browser codec diagnostics and look at the MSE HEVC / WebCodecs HEVC lines. For the smoothest experience use Chrome/Edge on desktop, or Safari (best native HEVC support).'
  );
}
