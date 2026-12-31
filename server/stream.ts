import { Readable, Transform, type TransformCallback } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { mediaUpstreamUrl } from './drive.js';

export interface ByteRange {
  start: number;
  end: number; // inclusive
}

/** Parse HTTP Range and our simpler ?start=&end= query params. */
export function parseRange(
  rangeHeader: string | undefined,
  query: { start?: string; end?: string },
  totalSize: number,
): ByteRange | null {
  if (query.start !== undefined && totalSize > 0) {
    const start = Number(query.start);
    const end = query.end !== undefined ? Math.min(Number(query.end), totalSize - 1) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= totalSize) {
      return null;
    }
    return { start, end };
  }
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).split(',')[0].trim();
  const m = /^(\d*)-(\d*)$/.exec(spec);
  if (!m) return null;
  const [, s, e] = m;
  if (s === '' && e === '') return null;
  if (s === '') {
    // suffix range: last N bytes
    const suffix = Number(e);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 };
  }
  const start = Number(s);
  const end = e === '' ? totalSize - 1 : Math.min(Number(e), totalSize - 1);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || end < start) {
    return null;
  }
  return { start, end };
}

function setCors(reply: FastifyReply): void {
  // The client is same-origin through Vite proxy / Fastify static serving,
  // but permissive CORS also allows separate frontend deployments.
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Headers', 'Range, Content-Type');
  reply.header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  reply.header('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
}

/**
 * True byte-range streaming proxy. Never buffers the whole file: the upstream
 * ReadableStream is piped straight into the HTTP response.
 */
export async function streamDriveFile(
  req: FastifyRequest,
  reply: FastifyReply,
  fileId: string,
  expectedSize?: number,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) {
    reply.code(400).send({ error: 'Invalid file ID' });
    return;
  }
  setCors(reply);

  const upstream = mediaUpstreamUrl(fileId);

  // Google's anonymous download endpoint answers whole-file / open-ended
  // range requests with an HTML "quota exceeded" page, while bounded
  // partial ranges stream fine. So clamp every upstream request to a
  // bounded chunk and always answer clients with a proper 206.
  const MAX_CHUNK = 16 * 1024 * 1024;
  let range = parseRange(
    req.headers.range,
    req.query as { start?: string; end?: string },
    expectedSize ?? Number.MAX_SAFE_INTEGER,
  );
  if (!range && expectedSize) {
    range = { start: 0, end: Math.min(expectedSize, MAX_CHUNK) - 1 };
  }
  if (range && range.end - range.start + 1 > MAX_CHUNK) {
    range = { start: range.start, end: range.start + MAX_CHUNK - 1 };
  }

  // Abort the upstream fetch when the client disconnects (Node's
  // IncomingMessage has no .signal in these typings; wire it manually).
  const clientAbort = new AbortController();
  const onClientClose = () => {
    if (!reply.raw.writableFinished) clientAbort.abort();
  };
  // NOTE: do not listen to req 'close' here: for bodyless GETs it fires as
  // soon as the request headers are consumed (keep-alive), which would
  // abort healthy upstream streams. Response 'close' fires on premature
  // termination; the writableFinished guard distinguishes completion.
  req.raw.once('aborted', onClientClose);
  reply.raw.once('close', onClientClose);

  let lastError: unknown;
  // Google's anonymous endpoint serves an HTML "quota exceeded" page in
  // bursts (observed windows of ~60s during concurrent browser reads).
  // Mediabunny does not retry HTTP 502s, so the proxy must ride out the
  // window: ~25s of jittered exponential backoff per request, then the
  // player's engine retries the whole load with spaced restarts.
  // With API_GDRIVE configured (production) the media endpoint does not
  // serve these pages and retries simply never trigger.
  const MAX_ATTEMPTS = 7;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const backoff = (attempt: number, base: number, cap: number) =>
    Math.min(base * 2 ** attempt, cap) + Math.random() * 250;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const headers: Record<string, string> = { ...upstream.headers };
    if (range) headers.Range = `bytes=${range.start}-${range.end}`;

    try {
      const res = await fetch(upstream.url, {
        headers,
        signal: clientAbort.signal,
        redirect: 'follow',
      });

      if (!res.ok && res.status !== 206) {
        if (res.status === 429 || res.status >= 500) {
          lastError = new Error(`Upstream ${res.status}`);
          req.log.warn({ fileId, rangeStart: range?.start, attempt, status: res.status }, 'upstream transient error; retrying');
          await res.body?.cancel().catch(() => undefined);
          if (attempt < MAX_ATTEMPTS - 1) await sleep(backoff(attempt, 300, 8000));
          continue;
        }
        const text = await res.text();
        reply.code(res.status).send({ error: 'Google Drive stream failed', detail: text.slice(0, 300) });
        return;
      }

      if (!res.body) {
        reply.code(502).send({ error: 'Empty upstream body' });
        return;
      }

      // Quota / interstitial pages arrive as 200 text/html. Never forward
      // those as media: retry with a bounded range (or back off).
      const contentType = res.headers.get('content-type') ?? '';
      if (res.status === 200 && contentType.includes('text/html')) {
        lastError = new Error('Upstream returned an HTML quota page');
        req.log.warn({ fileId, rangeStart: range?.start, attempt }, 'upstream quota page; retrying');
        await res.body.cancel().catch(() => undefined);
        if (!range) range = { start: 0, end: MAX_CHUNK - 1 };
        if (attempt < MAX_ATTEMPTS - 1) await sleep(backoff(attempt, 500, 10000));
        continue;
      }

      const cl = res.headers.get('content-length');
      const cr = res.headers.get('content-range');
      let total: number | undefined = expectedSize;
      let upstreamEnd: number | undefined;
      if (cr) {
        const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(cr.trim());
        if (m) {
          upstreamEnd = Number(m[2]);
          total = Number(m[3]);
        } else {
          const m2 = /\/(\d+)$/.exec(cr);
          if (m2) total = Number(m2[1]);
        }
      } else if (res.status === 200 && cl) {
        total = Number(cl);
      }
      // If Google capped its response below our requested end, advertise
      // only what it actually sent — never a Content-Length the body
      // cannot satisfy (clients hang or fail on truncated bodies).
      const effectiveRange =
        range && res.status === 206 && upstreamEnd !== undefined
          ? { start: range.start, end: Math.max(range.start, Math.min(range.end, upstreamEnd)) }
          : range;

      // Upstream ignored our Range and is sending the whole file: we still
      // answer 206 for the requested slice, skipping/limiting the stream.
      const slicedFromFullBody = Boolean(range) && res.status === 200;
      const status = effectiveRange ? 206 : res.status;
      const length = effectiveRange ? effectiveRange.end - effectiveRange.start + 1 : cl ? Number(cl) : undefined;

      reply.hijack();
      reply.raw.writeHead(status, {
        'Content-Type': 'video/matroska',
        'Accept-Ranges': 'bytes',
        ...(length !== undefined ? { 'Content-Length': String(length) } : {}),
        ...(effectiveRange && total ? { 'Content-Range': `bytes ${effectiveRange.start}-${effectiveRange.end}/${total}` } : {}),
        ...(total ? { 'X-Total-Size': String(total) } : {}),
        'Cache-Control': 'private, max-age=3600',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, X-Total-Size',
      });

      if (req.raw.destroyed) {
        res.body.cancel().catch(() => undefined);
        return;
      }

      const nodeStream = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>);
      nodeStream.on('error', () => reply.raw.destroy());
      if (slicedFromFullBody && range) {
        const skip = range.start;
        const limit = range.end - range.start + 1;
        let skipped = 0;
        let sent = 0;
        const slicer = new Transform({
          transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
            let buf: Buffer = chunk;
            if (skipped < skip) {
              const drop = Math.min(skip - skipped, buf.length);
              buf = buf.subarray(drop);
              skipped += drop;
            }
            if (buf.length === 0) {
              cb();
              return;
            }
            if (sent >= limit) {
              cb();
              this.destroy();
              return;
            }
            if (sent + buf.length > limit) buf = buf.subarray(0, limit - sent);
            sent += buf.length;
            cb(null, buf);
            if (sent >= limit) this.destroy();
          },
        });
        nodeStream.on('error', () => slicer.destroy());
        nodeStream.pipe(slicer).pipe(reply.raw);
      } else {
        nodeStream.pipe(reply.raw);
      }
      return;
    } catch (err) {
      lastError = err;
      if (clientAbort.signal.aborted) return;
      if (attempt === MAX_ATTEMPTS - 1) break;
      await sleep(backoff(attempt, 300, 8000));
    }
  }

  if (!reply.sent && !reply.raw.headersSent) {
    reply.code(502).send({
      error: 'Could not reach Google Drive byte stream',
      detail: lastError instanceof Error ? lastError.message : String(lastError),
    });
  }
}
