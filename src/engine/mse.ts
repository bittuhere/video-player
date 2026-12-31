/**
 * Sequential MediaSource append queue fed by Mediabunny's fragmented-MP4
 * callbacks (onFtyp/onMoov/onMoof/onMdat). Appends are serialized so init
 * segments always land before media segments.
 */
export class MseSink {
  private mediaSource: MediaSource;
  private queue: Promise<void> = Promise.resolve();
  private objectUrl: string;
  private destroyed = false;
  /** Number of append operations queued but not yet applied. */
  pendingCount = 0;
  private appendError: ((err: unknown) => void) | null = null;
  onError: ((err: Error) => void) | null = null;

  constructor(
    private video: HTMLVideoElement,
    mimeType: string,
  ) {
    this.mediaSource = new MediaSource();
    this.objectUrl = URL.createObjectURL(this.mediaSource);
    video.src = this.objectUrl;
    this.readyPromise = this.waitOpen(mimeType);
  }

  private readyPromise: Promise<SourceBuffer>;

  private waitOpen(mimeType: string): Promise<SourceBuffer> {
    return new Promise((resolve, reject) => {
      const onOpen = () => {
        this.mediaSource.removeEventListener('sourceopen', onOpen);
        try {
          if (this.destroyed) {
            reject(new Error('MSE sink destroyed'));
            return;
          }
          const sb = this.mediaSource.addSourceBuffer(mimeType);
          sb.mode = 'segments';
          // Grow the append queue modestly; the engine applies pacing.
          sb.addEventListener('error', () => {
            this.report(new Error('SourceBuffer error'));
          });
          resolve(sb);
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      };
      if (this.mediaSource.readyState === 'open') onOpen();
      else this.mediaSource.addEventListener('sourceopen', onOpen);
      window.setTimeout(() => {
        if (this.mediaSource.readyState !== 'open') {
          reject(new Error('MediaSource did not open'));
        }
      }, 10_000);
    });
  }

  private report(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err));
    if (this.appendError) this.appendError(e);
    else this.onError?.(e);
  }

  /** Queue bytes for append. Returns a promise resolving when appended. */
  append(data: Uint8Array): Promise<void> {
    const copy = data.slice();
    this.pendingCount++;
    const task = this.queue.then(async () => {
      const sb = await this.readyPromise;
      if (this.destroyed) return;
      await this.appendOne(sb, copy);
    });
    this.queue = task
      .catch((err) => {
        this.report(err);
        throw err;
      })
      .finally(() => {
        this.pendingCount--;
      });
    return this.queue;
  }

  /** Evict already-played buffered ranges to keep SourceBuffer quota healthy. */
  evictBefore(seconds: number): Promise<void> {
    if (!(seconds > 0)) return Promise.resolve();
    this.queue = this.queue.then(async () => {
      const sb = await this.readyPromise;
      if (this.destroyed || sb.updating) return;
      try {
        if (sb.buffered.length && sb.buffered.start(0) < seconds) {
          await this.removeRange(sb, 0, seconds);
        }
      } catch {
        /* eviction is best-effort */
      }
    }).catch(() => undefined);
    return this.queue;
  }

  private removeRange(sb: SourceBuffer, start: number, end: number): Promise<void> {
    return new Promise((resolve) => {
      const onEnd = () => {
        sb.removeEventListener('updateend', onEnd);
        resolve();
      };
      sb.addEventListener('updateend', onEnd);
      try {
        sb.remove(start, end);
      } catch {
        sb.removeEventListener('updateend', onEnd);
        resolve();
      }
    });
  }

  /** Fire-and-forget append used by Mediabunny callbacks; errors surface via onError. */
  push(data: Uint8Array): void {
    void this.append(data).catch(() => undefined);
  }

  private appendOne(sb: SourceBuffer, data: Uint8Array): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.destroyed) {
        resolve();
        return;
      }
      const cleanup = () => {
        sb.removeEventListener('updateend', onEnd);
        sb.removeEventListener('error', onErr);
      };
      const onEnd = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error('SourceBuffer append failed'));
      };
      sb.addEventListener('updateend', onEnd);
      sb.addEventListener('error', onErr);
      try {
        sb.appendBuffer(data as BufferSource);
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        // QuotaExceededError: free already-played ranges and retry once.
        if (e.name === 'QuotaExceededError' && !this.destroyed) {
          cleanup();
          void this.evictPlayed(sb)
            .then(() => new Promise((r) => setTimeout(r, 250)))
            .then(() => this.appendOne(sb, data))
            .then(resolve, reject);
          return;
        }
        cleanup();
        reject(e);
      }
    });
  }

  private async evictPlayed(sb: SourceBuffer): Promise<void> {
    const ct = this.video.currentTime || 0;
    if (ct > 10 && sb.buffered.length && sb.buffered.start(0) < ct - 10) {
      await this.removeRange(sb, 0, Math.max(0, ct - 10));
    }
  }

  /** Wait until all queued appends have been applied. */
  async drain(): Promise<void> {
    await this.readyPromise;
    await this.queue;
  }

  get ready(): Promise<SourceBuffer> {
    return this.readyPromise;
  }

  destroy(): void {
    this.destroyed = true;
    const v = this.video;
    try {
      if (v.src === this.objectUrl) v.removeAttribute('src');
      v.load();
    } catch {
      /* element may already be detached */
    }
    try {
      URL.revokeObjectURL(this.objectUrl);
    } catch {
      /* noop */
    }
  }
}

export function mseMimeSupported(mimeType: string): boolean {
  try {
    return typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(mimeType);
  } catch {
    return false;
  }
}
