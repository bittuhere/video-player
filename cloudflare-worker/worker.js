/**
 * StreamDrive — Cloudflare Worker proxy for the Google Drive API.
 *
 * Holds your Google API key as a Worker *secret* so it never ships to the
 * browser. The app calls this worker; the worker checks the request origin,
 * adds the key, and forwards the request — including HTTP Range headers,
 * which is what makes instant streaming (partial reads) work.
 *
 * Setup: see README.md in this folder.
 *
 * Environment:
 *   API_KEY         (secret)  — your Google Drive API key
 *   ALLOWED_ORIGINS (var)     — comma-separated site origins, e.g.
 *                               https://yourname.github.io,http://localhost:5173
 */

const GOOGLE_API = 'https://www.googleapis.com';

function parseOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

function corsHeaders(request, allowed) {
  const origin = request.headers.get('Origin') || '';
  const allowOrigin = allowed.includes('*')
    ? '*'
    : allowed.includes(origin)
      ? origin
      : allowed[0] || '*';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
    Vary: 'Origin',
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const allowed = parseOrigins(env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, allowed) });
    }

    // Only ever proxy the Drive API.
    if (!url.pathname.startsWith('/drive/v3/')) {
      return new Response('Not found. This worker only proxies the Google Drive API (/drive/v3/...).', { status: 404 });
    }

    // Origin allowlist: only your own site(s) may spend the key's quota.
    const origin = request.headers.get('Origin') || '';
    if (allowed.length > 0 && !allowed.includes('*') && origin && !allowed.includes(origin)) {
      return new Response('Forbidden origin', { status: 403, headers: corsHeaders(request, allowed) });
    }

    if (!env.API_KEY) {
      return new Response('Worker is missing its API_KEY secret.', { status: 500 });
    }

    const target = new URL(GOOGLE_API + url.pathname + url.search);
    target.searchParams.set('key', env.API_KEY);

    const headers = new Headers();
    for (const h of ['range', 'if-range', 'accept', 'content-type']) {
      const v = request.headers.get(h);
      if (v) headers.set(h, v);
    }

    const upstream = await fetch(target.toString(), {
      method: request.method,
      headers,
      redirect: 'follow',
    });

    const resp = new Response(upstream.body, upstream);
    for (const [k, v] of Object.entries(corsHeaders(request, allowed))) resp.headers.set(k, v);
    return resp;
  },
};
