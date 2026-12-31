import { apiUrl } from '../api.js';
/**
 * Playback engine: Google Drive MKV (Range proxy) -> Mediabunny demux ->
 *   a) passthrough remux to fragmented MP4 -> MSE (H.264 / AV1 / AAC / Opus
 *      whenever the browser's MediaSource accepts the codec strings), or
 *   b) HEVC Main10 -> @hevcjs/core WASM software decode -> I420 -> WebCodecs
 *      H.264 encode (Mediabunny VideoSampleSource) -> fMP4 -> MSE, or
 *   c) native WebCodecs decode -> re-encode (fallback for AV1/H.264 when
 *      MSE passthrough is unavailable).
 *
 * Seeking and audio-track switches restart the pipeline at the nearest
 * keyframe <= target with a fresh MediaSource, which is the robust way to
 * change buffered ranges/codecs in MSE. Pumps respect buffered-ahead
 * backpressure so memory and network stay bounded while playing.
 */
import {
  AudioSampleSink,
  AudioSampleSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MatroskaInputFormat,
  Mp4OutputFormat,
  NullTarget,
  Output,
  Quality,
  UrlSource,
  VideoSample,
  VideoSampleSink,
  VideoSampleSource,
  type InputAudioTrack,
  type InputVideoTrack,
} from 'mediabunny';
import { HEVCDecoder } from '@hevcjs/core/decoder';
import type { HEVCFrame } from '@hevcjs/core';
import { frameToI420, lengthPrefixedToAnnexB, parseHvcC } from './hevc.js';
import { MseSink, mseMimeSupported } from './mse.js';

export type EngineMode = 'passthrough' | 'hevc-software' | 'decode-encode';

export interface EngineInfo {
  mode: EngineMode;
  videoCodec: string | null;
  audioCodec: string | null;
  duration: number | null;
  width: number;
  height: number;
}

export interface LoadOptions {
  fileId: string;
  size: number;
  audioOrdinal?: number; // 0-based among audio tracks; -1/undefined = auto (Hindi preferred)
  startAt?: number;
  autoplay?: boolean;
  durationHint?: number | null;
  /** Diagnostic override (?force=passthrough|hevc-software|decode-encode). */
  forceMode?: EngineMode | null;
}

export interface EngineCallbacks {
  onInfo?: (info: EngineInfo) => void;
  onError?: (message: string) => void;
  onReady?: () => void;
  onAutoplayBlocked?: () => void;
}

const BUFFER_AHEAD_SECONDS = 45;
const START_BUFFER_SECONDS = 2.5;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function streamUrl(fileId: string, size: number): string {
  const base = apiUrl(`/api/stream/${encodeURIComponent(fileId)}`);
  return size > 0 ? `${base}?size=${size}` : base;
}

/**
 * The @hevcjs/core Emscripten glue is UMD: loaded via dynamic import() it
 * exposes no ESM export, but loaded as a classic script it registers
 * `globalThis.HEVCDecoderModule`, which HEVCDecoder.create() checks first.
 */
async function ensureHevcGlue(): Promise<void> {
  const g = globalThis as unknown as { HEVCDecoderModule?: unknown };
  if (typeof g.HEVCDecoderModule === 'function') return;
  await new Promise<void>((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = '/vendor/hevc/hevc-decode.js';
    sc.onload = () => resolve();
    sc.onerror = () => reject(new Error('Failed to load HEVC decoder script'));
    document.head.appendChild(sc);
  });
  if (typeof (globalThis as unknown as { HEVCDecoderModule?: unknown }).HEVCDecoderModule !== 'function') {
    throw new Error('HEVC decoder glue did not register its factory');
  }
}

function descriptionBytes(cfg: VideoDecoderConfig | AudioDecoderConfig | null): Uint8Array | undefined {
  const d = cfg?.description;
  if (!d) return undefined;
  if (d instanceof Uint8Array) return d;
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return new Uint8Array(d as unknown as ArrayLike<number>);
}

export class PlayerEngine {
  private generation = 0;
  private abort: AbortController | null = null;
  private input: Input | null = null;
  private output: Output | null = null;
  private mse: MseSink | null = null;
  private hevcDecoder: HEVCDecoder | null = null;
  private loadOpts: Required<Pick<LoadOptions, 'fileId' | 'size'>> & LoadOptions = { fileId: '', size: 0 };
  private targetTime = 0;
  private shouldPlay = true;
  private readyFired = false;
  /** Consecutive transient-fetch restarts (reset on successful play). */
  private fetchRetries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Diagnostic counters (also handy for support). */
  stats = { packetsFed: 0, framesDecoded: 0, framesEncoded: 0, lastPacketTs: 0, stage: 'idle', audioOut: 0, frags: 0 };
  private queuedUntil = 0;
  private lastEvictAt = 0;
  destroyed = false;

  constructor(
    private video: HTMLVideoElement,
    private callbacks: EngineCallbacks = {},
  ) {}

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  async load(opts: LoadOptions): Promise<void> {
    this.loadOpts = { ...opts };
    this.shouldPlay = opts.autoplay !== false;
    await this.restart(opts.startAt ?? 0);
  }

  /** Seek by restarting the pipeline at the nearest keyframe <= seconds. */
  async seek(seconds: number): Promise<void> {
    this.shouldPlay = !this.video.paused;
    await this.restart(Math.max(0, seconds));
  }

  /** Switch audio by ordinal among audio tracks (0-based). */
  async setAudioOrdinal(ordinal: number): Promise<void> {
    this.loadOpts = { ...this.loadOpts, audioOrdinal: ordinal };
    this.shouldPlay = !this.video.paused;
    const at = Math.max(0, this.video.currentTime || this.targetTime || 0);
    await this.restart(at);
  }

  get currentMode(): EngineMode | null {
    return this.mode;
  }

  private mode: EngineMode | null = null;

  dispose(): void {
    this.destroyed = true;
    void this.teardown();
  }

  // -------------------------------------------------------------------------
  // Pipeline lifecycle
  // -------------------------------------------------------------------------

  private async teardown(): Promise<void> {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.generation++;
    this.abort?.abort();
    this.abort = null;
    const output = this.output;
    this.output = null;
    if (output) {
      try {
        if (output.state === 'started' || output.state === 'pending') await output.cancel();
      } catch {
        /* already canceled/finalized */
      }
    }
    try {
      this.hevcDecoder?.destroy();
    } catch {
      /* noop */
    }
    this.hevcDecoder = null;
    try {
      this.input?.dispose();
    } catch {
      /* noop */
    }
    this.input = null;
    this.mse?.destroy();
    this.mse = null;
    this.mode = null;
    this.readyFired = false;
  }

  private isCurrent(gen: number): boolean {
    return gen === this.generation && !this.destroyed;
  }

  private async restart(startAt: number): Promise<void> {
    await this.teardown();
    const gen = ++this.generation;
    this.targetTime = startAt;
    const ac = new AbortController();
    this.abort = ac;
    try {
      await this.startGeneration(gen, startAt, ac.signal);
    } catch (err) {
      if (!this.isCurrent(gen)) return;
      if ((err as Error)?.name === 'AbortError') return;
      if (this.scheduleFetchRetry(gen, startAt, err)) return;
      this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
    }
  }

  /**
   * Transient upstream failures (Google quota bursts surface as 502s from
   * Mediabunny fetches) shouldn't kill playback: restart the generation
   * after a spaced backoff, up to 3 times. The counter resets whenever a
   * generation reaches a playable state (applyStartPosition).
   */
  private scheduleFetchRetry(gen: number, startAt: number, err: unknown): boolean {
    const msg = err instanceof Error ? err.message : String(err);
    const transient = /Error fetching|HTTP 5\d\d|HTTP 429|quota|rate.?limit|Failed to fetch|network/i.test(msg);
    if (!transient || this.destroyed) return false;
    if (this.retryTimer !== null) return true; // retry already scheduled
    if (this.fetchRetries >= 3) return false;
    const delay = [3000, 8000, 20000][this.fetchRetries] ?? 20000;
    this.fetchRetries++;
    this.stats.stage = 'retrying-after-fetch-error';
    console.warn(
      `[DriveCinema] transient fetch failure (${msg}); retrying in ${delay}ms (attempt ${this.fetchRetries}/3)`,
    );
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.isCurrent(gen) || this.destroyed) return;
      void this.restart(startAt);
    }, delay);
    return true;
  }

  private async startGeneration(gen: number, startAt: number, signal: AbortSignal): Promise<void> {
    const { fileId, size } = this.loadOpts;
    const url = streamUrl(fileId, size);
    const input = new Input({
      formats: [new MatroskaInputFormat()],
      source: new UrlSource(url, {
        maxCacheSize: 16 * 1024 * 1024,
        // One sequential stream: playback is paced, so a second parallel
        // worker only adds concurrent range bursts that trip Google's
        // anonymous-download throttling (see server/stream.ts).
        parallelism: 1,
      }),
    });
    this.input = input;

    const videoTracks = await input.getVideoTracks();
    const audioTracks = await input.getAudioTracks();
    if (!this.isCurrent(gen)) return;

    const videoTrack = await this.pickVideoTrack(videoTracks);
    if (!videoTrack) throw new Error('No playable video track found in this file.');
    let audioTrack: InputAudioTrack | null = null;
    const ordinal = this.loadOpts.audioOrdinal;
    if (audioTracks.length > 0) {
      if (ordinal !== undefined && ordinal >= 0 && ordinal < audioTracks.length) {
        audioTrack = audioTracks[ordinal];
      } else {
        audioTrack = await this.pickDefaultAudioTrack(audioTracks);
      }
    }

    const videoCodec = (await videoTrack.getCodec().catch(() => null)) as string | null;
    const audioCodec = audioTrack ? ((await audioTrack.getCodec().catch(() => null)) as string | null) : null;
    const vdec = (await videoTrack.getDecoderConfig().catch(() => null)) as VideoDecoderConfig | null;
    const adec = audioTrack ? ((await audioTrack.getDecoderConfig().catch(() => null)) as AudioDecoderConfig | null) : null;

    let duration: number | null = this.loadOpts.durationHint ?? null;
    if (!duration) {
      duration = await input.computeDuration().catch(() => null);
    }
    if (!this.isCurrent(gen)) return;

    const width = videoTrack.displayWidth || vdec?.codedWidth || 1280;
    const height = videoTrack.displayHeight || vdec?.codedHeight || 720;

    // Decide mode + audio passthrough vs transcode.
    const passthroughMime = this.buildMime(vdec?.codec, adec?.codec);
    const hevc = videoCodec === 'hevc';
    let mode: EngineMode;
    if (passthroughMime && mseMimeSupported(passthroughMime)) {
      mode = 'passthrough';
    } else if (hevc) {
      mode = 'hevc-software';
    } else {
      mode = 'decode-encode';
    }
    const forced = this.loadOpts.forceMode;
    if (forced && (forced !== 'passthrough' || videoCodec)) mode = forced;
    // Audio can be passed through in *every* mode (the remuxed file is
    // always MP4): for transcoded video we probe with a representative
    // AVC string; the exact mime is taken from output.getMimeType().
    const avcProbeMime = adec?.codec ? `video/mp4; codecs="avc1.640028, ${adec.codec}"` : null;
    const audioPassthrough =
      audioTrack !== null &&
      adec?.codec != null &&
      (mode === 'passthrough'
        ? passthroughMime !== null && mseMimeSupported(passthroughMime)
        : avcProbeMime !== null && mseMimeSupported(avcProbeMime));
    this.mode = mode;

    this.queuedUntil = startAt;
    // ---- Output (fragmented MP4 via NullTarget callbacks -> MSE queue) ----
    const pending: Uint8Array[] = [];
    let sink: MseSink | null = null;
    const emit = (data: Uint8Array) => {
      if (!this.isCurrent(gen)) return;
      if (sink) sink.push(data);
      else pending.push(data.slice());
    };
    const format = new Mp4OutputFormat({
      fastStart: 'fragmented',
      minimumFragmentDuration: 1,
      onFtyp: (d) => emit(d),
      onMoov: (d) => emit(d),
      onMoof: (d, _pos, timestamp) => {
        this.stats.frags++;
        this.queuedUntil = Math.max(this.queuedUntil, timestamp + 1);
        emit(d);
      },
      onMdat: (d) => emit(d),
    });
    const output = new Output({ format, target: new NullTarget() });
    this.output = output;

    let videoSource: EncodedVideoPacketSource | VideoSampleSource;
    if (mode === 'passthrough') {
      videoSource = new EncodedVideoPacketSource(videoCodec as never);
      output.addVideoTrack(videoSource, vdec ? { decoderConfig: vdec } : undefined);
    } else {
      videoSource = new VideoSampleSource({
        codec: 'avc',
        width,
        height,
        quality: new Quality({ bitrate: 6_000_000 }),
        keyFrameInterval: 2,
      } as never);
      output.addVideoTrack(videoSource);
    }

    const audioPassthroughCodec = audioPassthrough ? (audioCodec as 'opus' | 'aac') : null;
    let audioPacketSource: EncodedAudioPacketSource | null = null;
    let audioSampleSource: AudioSampleSource | null = null;
    if (audioTrack) {
      if (audioPassthroughCodec) {
        audioPacketSource = new EncodedAudioPacketSource(audioPassthroughCodec);
        output.addAudioTrack(audioPacketSource, adec ? { decoderConfig: adec } : undefined);
      } else {
        audioSampleSource = new AudioSampleSource({
          codec: 'opus',
          quality: new Quality({ bitrate: 160_000 }),
        });
        output.addAudioTrack(audioSampleSource);
      }
    }

    this.callbacks.onInfo?.({
      mode,
      videoCodec,
      audioCodec,
      duration,
      width,
      height,
    });

    // Create the MSE sink as soon as the exact mime type is known; buffered
    // init/media bytes are flushed in order.
    const mimePromise: Promise<string> = mode === 'passthrough' && passthroughMime
      ? Promise.resolve(passthroughMime)
      : output.getMimeType().catch(() => '');
    void mimePromise.then((mime) => {
      if (!this.isCurrent(gen) || this.destroyed || !mime) return;
      sink = new MseSink(this.video, mime);
      this.mse = sink;
      sink.onError = (e) => {
        if (this.isCurrent(gen) && !this.scheduleFetchRetry(gen, startAt, e)) {
          this.callbacks.onError?.(e.message);
        }
      };
      for (const chunk of pending.splice(0)) sink.push(chunk);
    }).catch(() => undefined);

    await output.start();
    if (!this.isCurrent(gen)) return;

    // ---- Start pumps ----
    const pumps: Promise<void>[] = [];
    if (mode === 'passthrough') {
      pumps.push(this.pumpVideoPassthrough(gen, videoTrack, videoSource as EncodedVideoPacketSource, vdec, startAt));
    } else if (mode === 'hevc-software') {
      pumps.push(this.pumpVideoHevc(gen, videoTrack, videoSource as VideoSampleSource, vdec, startAt, signal));
    } else {
      pumps.push(this.pumpVideoDecodeEncode(gen, videoTrack, videoSource as VideoSampleSource, startAt));
    }
    if (audioTrack && audioPacketSource) {
      pumps.push(this.pumpAudioPassthrough(gen, audioTrack, audioPacketSource, adec, startAt));
    } else if (audioTrack && audioSampleSource) {
      pumps.push(this.pumpAudioTranscode(gen, audioTrack, audioSampleSource, startAt));
    }

    // Apply the seek target once enough media is buffered, then play.
    void this.applyStartPosition(gen, startAt);
    void Promise.allSettled(pumps).then((results) => {
      if (!this.isCurrent(gen)) return;
      for (const r of results) {
        if (r.status === 'rejected') {
          const err = r.reason as Error;
          if (err?.name === 'AbortError') continue;
          if (this.scheduleFetchRetry(gen, startAt, err)) return;
          this.callbacks.onError?.(err instanceof Error ? err.message : String(err));
        }
      }
    });
  }

  private buildMime(videoCodecStr: string | undefined, audioCodecStr: string | undefined): string | null {
    if (!videoCodecStr) return null;
    const codecs = audioCodecStr ? `${videoCodecStr}, ${audioCodecStr}` : videoCodecStr;
    return `video/mp4; codecs="${codecs}"`;
  }

  private async pickVideoTrack(tracks: InputVideoTrack[]): Promise<InputVideoTrack | null> {
    const preferred = ['avc', 'av1', 'hevc', 'vp9', 'vp8'];
    for (const want of preferred) {
      for (const t of tracks) {
        const c = await t.getCodec().catch(() => null);
        if (c === want) return t;
      }
    }
    return tracks[0] ?? null;
  }

  private async pickDefaultAudioTrack(tracks: InputAudioTrack[]): Promise<InputAudioTrack | null> {
    let fallback: InputAudioTrack | null = null;
    for (const t of tracks) {
      const lang = (await t.getLanguageCode().catch(() => 'und')).toLowerCase();
      const name = ((await t.getName().catch(() => null)) ?? '').toLowerCase();
      if (!fallback) fallback = t;
      if (lang === 'hin' || lang === 'hi' || lang.startsWith('hi-') || name.includes('hindi')) return t;
    }
    return fallback;
  }

  // -------------------------------------------------------------------------
  // Pacing / positioning
  // -------------------------------------------------------------------------

  private bufferedRanges(): { start: number; end: number }[] {
    const out: { start: number; end: number }[] = [];
    try {
      const b = this.video.buffered;
      for (let i = 0; i < b.length; i++) out.push({ start: b.start(i), end: b.end(i) });
    } catch {
      /* video not ready */
    }
    return out;
  }

  private bufferedEndAt(time: number): number {
    let end = 0;
    for (const r of this.bufferedRanges()) {
      if (r.end > end && time <= r.end + 0.5) end = Math.max(end, r.end);
    }
    return end;
  }

  private async pace(gen: number, packetTimestamp: number): Promise<void> {
    // Hold each packet until its timestamp is within BUFFER_AHEAD_SECONDS
    // of the playhead. This bounds muxer ingestion, MSE append backlog,
    // and (via the demuxers' own pull-driven reads) network prefetch.
    // (Mediabunny's NullTarget callbacks are synchronous, so relying on
    // buffered/queued state alone lets pumps race unboundedly ahead.)
    for (;;) {
      if (!this.isCurrent(gen)) return;
      const playhead = Math.max(
        this.video.currentTime || 0,
        Math.min(this.targetTime, this.bufferedEndAt(0) || this.targetTime),
      );
      const aheadByPacket = packetTimestamp - playhead;
      const queuedAhead = Math.max(0, this.queuedUntil - playhead);
      const pending = this.mse?.pendingCount ?? 0;
      if (aheadByPacket < BUFFER_AHEAD_SECONDS && queuedAhead < BUFFER_AHEAD_SECONDS + 10 && pending < 600) {
        return;
      }
      // Free already-played data so long sessions never hit quota errors.
      const now = Date.now();
      if (this.video.currentTime > 60 && now - this.lastEvictAt > 10_000) {
        this.lastEvictAt = now;
        void this.mse?.evictBefore(this.video.currentTime - 30);
      }
      await sleep(200);
    }
  }
  private async applyStartPosition(gen: number, startAt: number): Promise<void> {
    const deadline = Date.now() + 30_000;
    while (this.isCurrent(gen) && Date.now() < deadline) {
      const ranges = this.bufferedRanges();
      const range = ranges.find((r) => r.end >= startAt) ?? ranges[0];
      if (range && range.end - Math.max(range.start, startAt) >= START_BUFFER_SECONDS) {
        break;
      }
      if (range && startAt === 0 && range.end > 0.2) break;
      await sleep(120);
    }
    if (!this.isCurrent(gen)) return;
    const ranges = this.bufferedRanges();
    const range = ranges.find((r) => r.end >= startAt) ?? ranges[0];
    const target = range ? Math.max(startAt, range.start) : startAt;
    try {
      if (Math.abs(this.video.currentTime - target) > 0.05 || startAt > 0) {
        this.video.currentTime = target;
      }
    } catch {
      /* setting currentTime can throw on a detached element */
    }
    this.fetchRetries = 0;
    if (!this.readyFired) {
      this.readyFired = true;
      this.callbacks.onReady?.();
    }
    if (this.shouldPlay) {
      try {
        await this.video.play();
      } catch (err) {
        const e = err as Error;
        if (e?.name === 'NotAllowedError') {
          this.callbacks.onAutoplayBlocked?.();
        } else if (e?.name !== 'AbortError') {
          this.callbacks.onError?.(e.message);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Pumps
  // -------------------------------------------------------------------------

  private async pumpVideoPassthrough(
    gen: number,
    track: InputVideoTrack,
    source: EncodedVideoPacketSource,
    vdec: VideoDecoderConfig | null,
    startAt: number,
  ): Promise<void> {
    const sink = new EncodedPacketSink(track);
    let start = startAt > 0.05 ? await sink.getKeyPacket(startAt) : null;
    start ??= await sink.getFirstPacket();
    if (!start) throw new Error('No video packets found.');
    let first = true;
    for await (const packet of sink.packets(start)) {
      if (!this.isCurrent(gen)) return;
      await this.pace(gen, packet.timestamp);
      if (!this.isCurrent(gen)) return;
      await source.add(packet, first && vdec ? { decoderConfig: vdec } : undefined);
      first = false;
    }
    source.close();
  }

  private async pumpAudioPassthrough(
    gen: number,
    track: InputAudioTrack,
    source: EncodedAudioPacketSource,
    adec: AudioDecoderConfig | null,
    startAt: number,
  ): Promise<void> {
    const sink = new EncodedPacketSink(track);
    let start = startAt > 0.05 ? await sink.getPacket(startAt) : null;
    start ??= await sink.getFirstPacket();
    if (!start) return;
    let first = true;
    for await (const packet of sink.packets(start)) {
      if (!this.isCurrent(gen)) return;
      await this.pace(gen, packet.timestamp);
      if (!this.isCurrent(gen)) return;
      await source.add(packet, first && adec ? { decoderConfig: adec } : undefined);
      this.stats.audioOut++;
      first = false;
    }
    source.close();
  }

  private async pumpAudioTranscode(
    gen: number,
    track: InputAudioTrack,
    source: AudioSampleSource,
    startAt: number,
  ): Promise<void> {
    const sink = new AudioSampleSink(track);
    for await (const sample of sink.samples(startAt)) {
      if (!this.isCurrent(gen)) {
        sample.close();
        return;
      }
      await this.pace(gen, (sample as { timestamp: number }).timestamp);
      if (!this.isCurrent(gen)) {
        sample.close();
        return;
      }
      try {
        await source.add(sample);
        this.stats.audioOut++;
      } finally {
        sample.close();
      }
    }
    source.close();
  }

  private async pumpVideoDecodeEncode(
    gen: number,
    track: InputVideoTrack,
    source: VideoSampleSource,
    startAt: number,
  ): Promise<void> {
    const sink = new VideoSampleSink(track);
    for await (const sample of sink.samples(startAt)) {
      if (!this.isCurrent(gen)) {
        sample.close();
        return;
      }
      await this.pace(gen, sample.timestamp);
      if (!this.isCurrent(gen)) {
        sample.close();
        return;
      }
      await source.add(sample);
    }
    source.close();
  }

  /**
   * HEVC Main10 software path. Packets arrive in decode order; the WASM
   * decoder outputs frames in display order (DPB bumping). Display-order
   * frames take the smallest not-yet-assigned packet PTS, which matches
   * the decoder's output contract.
   */
  private async pumpVideoHevc(
    gen: number,
    track: InputVideoTrack,
    source: VideoSampleSource,
    vdec: VideoDecoderConfig | null,
    startAt: number,
    signal: AbortSignal,
  ): Promise<void> {
    this.stats.stage = 'loading-decoder-glue';
    await ensureHevcGlue();
    this.stats.stage = 'creating-decoder';
    const decoder = await Promise.race([
      HEVCDecoder.create({
        wasmUrl: '/vendor/hevc/hevc-decode.js',
        wasmBinaryUrl: '/vendor/hevc/hevc-decode.wasm',
      }),
      new Promise<never>((_resolve, reject) =>
        setTimeout(() => reject(new Error('HEVC decoder initialization timed out')), 20_000),
      ),
    ]);
    this.stats.stage = 'decoder-ready';
    if (!this.isCurrent(gen)) {
      decoder.destroy();
      return;
    }
    this.hevcDecoder = decoder;

    const description = descriptionBytes(vdec);
    const hvc = parseHvcC(description);
    if (hvc.annexBParameterSets.length) decoder.feed(hvc.annexBParameterSets);

    const sink = new EncodedPacketSink(track);
    this.stats.stage = 'seeking-first-packet';
    let start = startAt > 0.05 ? await sink.getKeyPacket(startAt) : null;
    start ??= await sink.getFirstPacket();
    if (!start) throw new Error('No video packets found.');
    this.stats.stage = 'feeding-packets';

    interface PtsEntry { pts: number; dur: number }
    const pending: PtsEntry[] = [];
    let lastPts = 0;
    let lastDur = 1 / 24;

    const emitFrame = async (frame: HEVCFrame): Promise<void> => {
      pending.sort((a, b) => a.pts - b.pts);
      const entry = pending.shift();
      const pts = entry?.pts ?? lastPts + lastDur;
      const dur = entry && entry.dur > 0 ? entry.dur : lastDur;
      lastPts = pts;
      lastDur = dur;
      await this.pace(gen, pts);
      if (!this.isCurrent(gen)) return;
      const data = frameToI420(frame);
      const vfInit: VideoFrameBufferInit = {
        format: 'I420',
        codedWidth: frame.width,
        codedHeight: frame.height,
        timestamp: Math.round(pts * 1e6),
        duration: Math.round(dur * 1e6),
        colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false },
      };
      const vf = new VideoFrame(data, vfInit);
      this.stats.framesDecoded++;
      const sample = new VideoSample(vf, { timestamp: pts, duration: dur });
      try {
        await source.add(sample);
        this.stats.framesEncoded++;
      } finally {
        sample.close();
      }
    };

    for await (const packet of sink.packets(start)) {
      if (!this.isCurrent(gen) || signal.aborted) return;
      pending.push({ pts: packet.timestamp, dur: packet.duration });
      this.stats.packetsFed++;
      this.stats.lastPacketTs = packet.timestamp;
      const annexB = lengthPrefixedToAnnexB(packet.data, hvc.lengthSize);
      if (annexB.length) {
        // Feed one access unit at a time; dropped pictures throw here if
        // the AU is undecodable, which we surface as a skipped frame.
        try {
          decoder.feed(annexB);
        } catch {
          pending.shift();
          continue;
        }
      }
      let frames: HEVCFrame[] = [];
      try {
        frames = decoder.drain();
      } catch {
        frames = [];
      }
      for (const frame of frames) {
        if (!this.isCurrent(gen)) return;
        await emitFrame(frame);
      }
    }
    if (!this.isCurrent(gen)) return;
    let rest: HEVCFrame[] = [];
    try {
      rest = decoder.flush();
    } catch {
      rest = [];
    }
    for (const frame of rest) {
      if (!this.isCurrent(gen)) return;
      await emitFrame(frame);
    }
    source.close();
  }
}
