import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { DriveConfigError, getFileMetadata, getLibrary, isConfigured, mediaUpstreamUrl } from './drive.js';
import { parseRange, streamDriveFile } from './stream.js';

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const ROOT_ID = process.env.GDRIVE_FOLDER_ID ?? '1ALdY2PZu_nIcSGpm0MJGlzClI5VE2dCw';
const ENABLE_FFMPEG = process.env.ENABLE_FFMPEG === 'true';

const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' }, bodyLimit: 64 * 1024 });

app.get('/api/health', async () => ({
  ok: true,
  driveConfigured: isConfigured(),
  authMode: process.env.GDRIVE_ACCESS_TOKEN ? 'oauth' : process.env.API_GDRIVE ? 'api-key' : 'none',
  ffmpegSubtitles: ENABLE_FFMPEG,
  rootId: ROOT_ID,
}));

app.get('/api/library', async (req, reply) => {
  if (!isConfigured()) {
    reply.code(503).send({ error: 'API_GDRIVE is not set on the server. See README.md.' });
    return;
  }
  try {
    return await getLibrary(ROOT_ID);
  } catch (err) {
    req.log.error(err);
    reply.code(err instanceof DriveConfigError ? 503 : 502).send({
      error: err instanceof Error ? err.message : 'Failed to list Drive folder',
    });
  }
});

app.get('/api/meta/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  try {
    return await getFileMetadata(id);
  } catch (err) {
    reply.code(502).send({ error: err instanceof Error ? err.message : 'Metadata failed' });
  }
});

app.options('/api/stream/:id', async (_req, reply) => {
  reply
    .header('Access-Control-Allow-Origin', '*')
    .header('Access-Control-Allow-Headers', 'Range, Content-Type')
    .header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
    .code(204)
    .send();
});

app.get('/api/stream/:id', { exposeHeadRoute: false }, async (req, reply) => {
  const { id } = req.params as { id: string };
  const q = req.query as { start?: string; end?: string; size?: string };
  await streamDriveFile(req, reply, id, q.size ? Number(q.size) : undefined);
});

app.head('/api/stream/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const q = req.query as { size?: string };
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) {
    reply.code(400).send();
    return;
  }
  const size = q.size ? Number(q.size) : Number((await getFileMetadata(id).catch(() => ({ size: null }))).size ?? 0);
  const range = parseRange(req.headers.range, {}, size);
  reply
    .header('Accept-Ranges', 'bytes')
    .header('Content-Type', 'video/matroska')
    .header('Content-Length', String(range ? range.end - range.start + 1 : size))
    .header('Access-Control-Allow-Origin', '*')
    .code(range ? 206 : 200)
    .send();
});

// Optional fast subtitle extraction via ffmpeg on the server.
// When unavailable the browser extracts subtitle blocks directly from MKV clusters.
const subtitleCache = new Map<string, string>();
app.get('/api/subtitle/:id/:track', async (req, reply) => {
  if (!ENABLE_FFMPEG) {
    reply.code(501).send({ error: 'Server subtitle extraction disabled' });
    return;
  }
  const { id, track } = req.params as { id: string; track: string };
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(id) || !/^\d{1,3}$/.test(track)) {
    reply.code(400).send({ error: 'Invalid parameters' });
    return;
  }
  const key = `${id}:${track}`;
  const cached = subtitleCache.get(key);
  if (cached !== undefined) {
    reply.header('Content-Type', 'text/plain; charset=utf-8').send(cached);
    return;
  }
  const upstream = mediaUpstreamUrl(id);
  try {
    const text = await new Promise<string>((resolvePromise, reject) => {
      const args = [
        '-nostdin', '-hide_banner', '-loglevel', 'error',
        '-headers', Object.entries(upstream.headers).map(([k, v]) => `${k}: ${v}\r\n`).join(''),
        '-i', upstream.url,
        '-map', `0:${track}`,
        '-c:s', 'ass', '-f', 'ass', 'pipe:1',
      ];
      const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks: Buffer[] = [];
      const errs: Buffer[] = [];
      const timer = setTimeout(() => child.kill('SIGKILL'), 90_000);
      child.stdout.on('data', (c: Buffer) => chunks.push(c));
      child.stderr.on('data', (c: Buffer) => errs.push(c));
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolvePromise(Buffer.concat(chunks).toString('utf8'));
        else reject(new Error(`ffmpeg exited ${code}: ${Buffer.concat(errs).toString('utf8').slice(0, 300)}`));
      });
    });
    if (subtitleCache.size > 50) subtitleCache.clear();
    subtitleCache.set(key, text);
    reply.header('Content-Type', 'text/plain; charset=utf-8').header('Cache-Control', 'public, max-age=86400').send(text);
  } catch (err) {
    req.log.warn(err);
    reply.code(502).send({ error: err instanceof Error ? err.message : 'ffmpeg subtitle extraction failed' });
  }
});

// Serve the built React app in production (single-origin deployment).
const distDir = resolve(process.cwd(), 'dist');
if (existsSync(distDir)) {
  await app.register(fastifyStatic, { root: distDir, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      reply.code(404).send({ error: 'Not found' });
      return;
    }
    reply.sendFile('index.html');
  });
}

try {
  await app.listen({ port: PORT, host: HOST });
  app.log.info(`Drive Cinema API listening on http://${HOST}:${PORT}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
