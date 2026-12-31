# StreamDrive via Cloudflare Worker (keep your API key secret)

## Why

With a purely static site (GitHub Pages), any API key used by the browser must be delivered to the browser — so a determined person can extract it from the page's JavaScript and reuse it from elsewhere. Referrer restrictions on the key limit the damage, but the key is never truly secret.

A Cloudflare Worker fixes this properly: **the key lives only on Cloudflare's servers**. The browser talks to your worker with no key at all; the worker checks that the request comes from your site, adds the key, and forwards everything to Google — including the `Range` headers that make instant streaming work.

```
Browser (no key anywhere)
   │  GET /drive/v3/files/...        (list, metadata, media — with Range)
   ▼
Cloudflare Worker  ── checks Origin allowlist, injects API_KEY secret
   │
   ▼
googleapis.com  ──►  response streamed straight back (206 Partial Content intact)
```

## Deploy (about 5 minutes, free tier is plenty)

1. Create a free Cloudflare account.
2. Dashboard → **Workers & Pages** → **Create** → **Worker** (name it e.g. `streamdrive-proxy`).
3. Click **Edit code**, delete the template, paste the contents of [`worker.js`](worker.js), then **Deploy**.
4. In your worker's **Settings → Variables**:
   - Add a **secret** named `API_KEY` with your Google API key as the value.
     *(Best practice: create a separate key just for the worker, restricted to the Drive API.)*
   - Add a plain variable named `ALLOWED_ORIGINS` with your site origin(s), comma-separated, no trailing slash. Examples:
     - `https://YOURNAME.github.io`
     - plus `http://localhost:5173` if you also use it locally
5. Copy your worker URL, e.g. `https://streamdrive-proxy.YOURSUB.workers.dev`.
6. In StreamDrive: **Settings → Proxy URL** → paste the worker URL → **Save**.

That's it — the app now sends **no API key at all**, and you can delete the `API_GDRIVE` GitHub secret and rebuild without it. Nothing secret remains in the repo or the bundle.

## Notes

- **Cost/quota:** Workers free tier allows 100,000 requests/day. A viewing session makes dozens of list/metadata calls plus Range chunks for the media — comfortably within limits for personal use.
- **Streaming still works:** the worker forwards `Range` / `If-Range` headers and streams the response body, so playback starts instantly and only watched bytes are downloaded — exactly as before.
- **Security:** the `ALLOWED_ORIGINS` check means other websites can't spend your key's quota through the worker. Keep the list tight (your Pages domain only).
- **Leaving proxy mode:** clear the Proxy URL field in Settings to go back to calling Google directly with the browser-side key.
