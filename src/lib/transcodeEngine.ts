import {
  ALL_FORMATS,
  Conversion,
  Input,
  Mp4OutputFormat,
  NullTarget,
  Output,
  Quality,
  UrlSource,
} from 'mediabunny';
import type { TranscodeMode } from './types';
import { pickPreferredAudio, pickPrimaryVideo } from './trackPrefs';

export class UnsupportedMimeError extends Error {
  mime: string;
  constructor(mime: string) {
    super(`This browser cannot play the transcoded stream (${mime}).`);
    this.name = 'UnsupportedMimeError';
    this.mime = mime;
  }
}

export interface TranscodeCallbacks {
  /** processedInputTime = how far into the source file conversion has read (seconds). */
  onProgress?: (processedInputTime: number, fraction: number) => void;
  onError?: (err: Error) => void;
  onComplete?: () => void;
  onTracksChosen?: (info: { audioNumber?: number; audioLabel?: string; videoNumber?: number }) => void;
}

export interface TranscodeStartOptions {
  startAt: number;
  mode: TranscodeMode;
  /** Max output height when re-encoding to H.264. 0 = original. */
  maxHeight: number;
  /** Mediabunny track number of the audio track to use; undefined = preferred language below. */
  audioTrackNumber?: number;
  /** Preferred audio language code ('hi' default, 'primary' = file's main track). */
  preferredAudioLang?: string;
  durationSec?: number;
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function waitForUpdateEnd(sb: SourceBuffer): Promise<void> {
  return new Promise((resolve) => {
    if (!sb.updating) { resolve(); return; }
    const done = () => { sb.removeEventListener('updateend', done); resolve(); };
    sb.addEventListener('updateend', done);
    setTimeout(done, 15_000); // safety net — never hang the queue forever
  });
}

function waitForSourceOpen(ms: MediaSource): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ms.readyState === 'open') { resolve(); return; }
    const timer = setTimeout(() => reject(new Error('MediaSource did not open in time.')), 8000);
    ms.addEventListener('sourceopen', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/**
 * TranscodeEngine — streams a Drive file through Mediabunny's Conversion API
 * (HTTP Range reads via UrlSource) and feeds the resulting fragmented MP4
 * straight into a MediaSource SourceBuffer. Playback starts after the first
 * fragments arrive; the file is never downloaded in full. Seeking is done by
 * restarting the conversion at the target time with a trim.
 */
export class TranscodeEngine {
  private url: string;
  private callbacks: TranscodeCallbacks = {};
  private input: Input | null = null;
  private conversion: Conversion | null = null;
  private mediaSource: MediaSource | null = null;
  private sourceBuffer: SourceBuffer | null = null;
  private objectUrl: string | null = null;
  private appendChain: Promise<void> = Promise.resolve();
  private abortController: AbortController | null = null;
  private executePromise: Promise<void> | null = null;
  private destroyed = true;
  private sourceBufferReady: Promise<void> | null = null;
  private resolveSourceBufferReady: (() => void) | null = null;
  private conversionComplete = false;
  private videoEl: HTMLVideoElement | null = null;
  /** Last processed input timestamp reported by Conversion.onProgress. */
  processedTime = 0;

  constructor(url: string) {
    this.url = url;
  }

  attachVideo(el: HTMLVideoElement | null): void {
    this.videoEl = el;
  }

  get isComplete(): boolean {
    return this.conversionComplete;
  }

  async start(opts: TranscodeStartOptions, callbacks: TranscodeCallbacks): Promise<string> {
    this.teardown(false);
    this.callbacks = callbacks;
    this.destroyed = false;
    this.conversionComplete = false;
    this.processedTime = opts.startAt;
    this.appendChain = Promise.resolve();
    this.sourceBufferReady = new Promise<void>((resolve) => { this.resolveSourceBufferReady = resolve; });

    const input = new Input({
      formats: ALL_FORMATS,
      source: new UrlSource(this.url, { maxCacheSize: 32 * 1024 * 1024, parallelism: 2 }),
    });
    this.input = input;

    const mediaSource = new MediaSource();
    this.mediaSource = mediaSource;
    this.objectUrl = URL.createObjectURL(mediaSource);
    // Attach immediately: MediaSource only fires 'sourceopen' (and only
    // accepts a SourceBuffer) once it is assigned to a media element.
    if (this.videoEl) {
      try { this.videoEl.src = this.objectUrl; } catch { /* noop */ }
    }

    let ftypData: Uint8Array | null = null;
    let moofData: Uint8Array | null = null;
    const format = new Mp4OutputFormat({
      fastStart: 'fragmented',
      minimumFragmentDuration: 1,
      onFtyp: (data) => { ftypData = Uint8Array.from(data); },
      onMoov: (data) => {
        if (!ftypData) return;
        const init = concat(ftypData, Uint8Array.from(data));
        this.enqueueAppend(init);
      },
      onMoof: (data) => { moofData = Uint8Array.from(data); },
      onMdat: (data) => {
        if (!moofData) return;
        const segment = concat(moofData, Uint8Array.from(data));
        moofData = null;
        this.enqueueAppend(segment);
      },
    });
    const output = new Output({ format, target: new NullTarget() });

    // Decide the real video track (skip mjpeg cover art) and the audio
    // track up front: preferred language first (Hindi by default), falling
    // back to the file's primary audio track.
    let audioTrackNumber = opts.audioTrackNumber;
    let audioLabel: string | undefined;
    let primaryVideoNumber: number | undefined;
    try {
      const vTracks = await input.getVideoTracks();
      const vInfos = await Promise.all(vTracks.map(async (t) => ({
        number: t.number,
        codec: await t.getCodec().catch(() => null),
        width: await t.getCodedWidth().catch(() => 0),
        height: await t.getCodedHeight().catch(() => 0),
        name: await t.getName().catch(() => null),
        bitrate: await t.getAverageBitrate().catch(() => null),
      })));
      primaryVideoNumber = pickPrimaryVideo(vInfos)?.number;
    } catch { /* leave undefined */ }
    try {
      const aTracks = await input.getAudioTracks();
      const aInfos = await Promise.all(aTracks.map(async (t) => ({
        number: t.number,
        language: await t.getLanguageCode().catch(() => null),
        name: await t.getName().catch(() => null),
        codec: await t.getCodec().catch(() => null),
      })));
      if (audioTrackNumber === undefined) {
        const chosen = pickPreferredAudio(aInfos, opts.preferredAudioLang ?? 'hi');
        if (chosen) audioTrackNumber = chosen.number;
      }
      if (audioTrackNumber === undefined) {
        const primary = await input.getPrimaryAudioTrack().catch(() => null);
        audioTrackNumber = primary?.number;
      }
      const chosenInfo = aInfos.find((a) => a.number === audioTrackNumber);
      if (chosenInfo) {
        audioLabel = `${chosenInfo.name ?? `Track ${chosenInfo.number}`} (${chosenInfo.language ?? 'und'}${chosenInfo.codec ? ` · ${chosenInfo.codec.toUpperCase()}` : ''})`;
      }
    } catch { /* leave undefined */ }

    const duration = opts.durationSec && opts.durationSec > 0 ? opts.durationSec : undefined;

    const mseOpusInMp4 = typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported('audio/mp4; codecs="opus"');
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'all',
      showWarnings: false,
      trim: opts.startAt > 0.05 ? { start: opts.startAt } : undefined,
      video: async (track) => {
        // Only the real video track — drop cover-art (mjpeg) and any extras,
        // which would otherwise create unplayable multi-video MP4 output.
        if (primaryVideoNumber !== undefined && track.number !== primaryVideoNumber) {
          return { discard: true };
        }
        const codec = await track.getCodec().catch(() => null);
        if (opts.mode === 'remux' && (codec === 'avc' || codec === 'hevc' || codec === 'av1')) {
          // Packet copy — zero re-encode cost, original quality.
          return { codec };
        }
        // Full re-encode to H.264 (plays everywhere MSE+WebCodecs exist).
        let width: number | undefined;
        let height: number | undefined;
        if (opts.maxHeight > 0) {
          try {
            const sw = await track.getCodedWidth();
            const sh = await track.getCodedHeight();
            if (sh > opts.maxHeight && sw > 0 && sh > 0) {
              height = opts.maxHeight % 2 === 0 ? opts.maxHeight : opts.maxHeight - 1;
              width = Math.round((sw * (height / sh)) / 2) * 2;
            }
          } catch { /* keep original size */ }
        }
        return {
          codec: 'avc' as const,
          forceTranscode: true,
          width,
          height,
          quality: new Quality('high'),
          keyFrameInterval: 2,
        };
      },
      audio: async (track) => {
        if (audioTrackNumber !== undefined && track.number !== audioTrackNumber) return { discard: true };
        const codec = await track.getCodec().catch(() => null);
        // Packet-copy whenever Chrome's MSE can carry the codec in MP4
        // (AAC everywhere; Opus on Chrome) — instant audio, no decode
        // cost. Otherwise decode + re-encode to AAC (universal).
        if (codec === 'aac') return { codec: 'aac' };
        if (codec === 'opus' && mseOpusInMp4) return { codec: 'opus' };
        return { codec: 'aac' as const };
      },
    });
    this.conversion = conversion;

    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks
        .map((d) => `${d.track.type} track discarded (${d.reason})`)
        .join('; ');
      throw new Error(`This file cannot be transcoded by your browser. ${reasons}`);
    }
    if (conversion.utilizedTracks.length === 0) {
      throw new Error('No playable video/audio track was found in this file.');
    }
    if (!conversion.utilizedTracks.some((t) => t.type === 'video')) {
      // e.g. the browser has no HEVC decoder: Mediabunny would happily
      // produce an audio-only MP4 — surface that as a real error instead
      // of a black screen with advancing audio.
      const reasons = conversion.discardedTracks
        .filter((d) => d.track.type === 'video')
        .map((d) => `${d.reason}`)
        .join('; ');
      throw new Error(`Your browser cannot decode the video track.${reasons ? ` (${reasons})` : ''}`);
    }
    this.callbacks.onTracksChosen?.({ audioNumber: audioTrackNumber, audioLabel, videoNumber: primaryVideoNumber });

    conversion.onProgress = (_progress, processedTime) => {
      // Mediabunny reports input time; with trim it is absolute input time.
      this.processedTime = processedTime;
      const fraction = duration ? Math.min(1, processedTime / duration) : 0;
      this.callbacks.onProgress?.(processedTime, fraction);
    };

    // Start converting FIRST: precise codec strings (output.getMimeType())
    // only become known once the output has started and encoders are
    // configured. Segments produced meanwhile queue in appendNow() until
    // the SourceBuffer exists.
    this.beginExecute();

    const mime = await Promise.race([
      output.getMimeType(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Timed out determining the transcoded stream format.')), 20_000),
      ),
    ]);
    if (this.destroyed) throw new Error('Playback was canceled.');
    if (!mime || !MediaSource.isTypeSupported(mime)) {
      throw new UnsupportedMimeError(mime || 'unknown');
    }

    await waitForSourceOpen(mediaSource);
    if (this.destroyed) throw new Error('Playback was canceled.');
    let sb: SourceBuffer;
    try {
      sb = mediaSource.addSourceBuffer(mime);
    } catch {
      throw new UnsupportedMimeError(mime);
    }
    this.sourceBuffer = sb;
    this.resolveSourceBufferReady?.();
    return this.objectUrl;
  }

  private beginExecute(): void {
    const conversion = this.conversion;
    if (!conversion || this.destroyed) return;
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    const promise = conversion.execute({ pauseSignal: signal });
    this.executePromise = promise;
    promise.then(
      () => {
        if (this.executePromise === promise) this.executePromise = null;
        this.conversionComplete = true;
        void this.appendChain.then(() => {
          try {
            if (!this.destroyed && this.mediaSource?.readyState === 'open') {
              this.mediaSource.endOfStream();
            }
          } catch { /* already closed */ }
          this.callbacks.onComplete?.();
        });
      },
      (err: unknown) => {
        if (this.executePromise === promise) this.executePromise = null;
        if (signal.aborted || this.destroyed) return; // intentional pause/cancel
        const e = err instanceof Error ? err : new Error(String(err));
        if (/ConversionCanceledError|cancel/i.test(e.name + e.message) && this.destroyed) return;
        this.callbacks.onError?.(e);
      },
    );
  }

  async pause(): Promise<void> {
    this.abortController?.abort();
    const p = this.executePromise;
    if (p) {
      try { await p; } catch { /* aborted */ }
      if (this.executePromise === p) this.executePromise = null;
    }
  }

  resume(): void {
    if (this.destroyed || this.conversionComplete) return;
    if (this.executePromise) return;
    this.beginExecute();
  }

  private enqueueAppend(data: Uint8Array<ArrayBuffer>): void {
    this.appendChain = this.appendChain
      .then(() => this.appendNow(data))
      .catch((err: unknown) => {
        if (!this.destroyed) {
          this.callbacks.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      });
  }

  private async appendNow(data: Uint8Array<ArrayBuffer>): Promise<void> {
    if (!this.sourceBuffer && this.sourceBufferReady) {
      try { await this.sourceBufferReady; } catch { /* fall through */ }
    }
    const sb = this.sourceBuffer;
    if (!sb || this.destroyed) return;
    if (sb.updating) await waitForUpdateEnd(sb);
    if (this.destroyed || this.sourceBuffer !== sb) return;
    try {
      sb.appendBuffer(data);
    } catch (e) {
      const err = e as DOMException;
      if (err && err.name === 'QuotaExceededError') {
        // Evict buffered media well behind the playhead and retry once.
        try {
          const now = this.videoEl?.currentTime ?? 0;
          if (now > 90) sb.remove(0, now - 60);
          else sb.remove(0, Math.max(0, now - 10));
          await waitForUpdateEnd(sb);
          if (!this.destroyed) sb.appendBuffer(data);
        } catch { /* give up on this segment */ }
        return;
      }
      throw e;
    }
    await waitForUpdateEnd(sb);
  }

  stop(): void {
    this.teardown(true);
  }

  private teardown(revoke: boolean): void {
    this.destroyed = true;
    try { this.abortController?.abort(); } catch { /* noop */ }
    const conv = this.conversion;
    this.conversion = null;
    if (conv) void conv.cancel().catch(() => undefined);
    const exec = this.executePromise;
    this.executePromise = null;
    if (exec) void exec.catch(() => undefined);
    try { this.input?.dispose(); } catch { /* noop */ }
    this.input = null;
    this.sourceBuffer = null;
    this.resolveSourceBufferReady?.();
    this.sourceBufferReady = null;
    this.resolveSourceBufferReady = null;
    try {
      if (this.mediaSource?.readyState === 'open') this.mediaSource.endOfStream();
    } catch { /* noop */ }
    this.mediaSource = null;
    if (revoke && this.objectUrl) {
      const url = this.objectUrl;
      this.objectUrl = null;
      // Delay revoke slightly so a <video> swapping src doesn't flash an error.
      setTimeout(() => URL.revokeObjectURL(url), 800);
    }
    this.callbacks = {};
  }
}
