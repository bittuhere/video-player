# Drive Cinema

A personal streaming web app for a Google Drive folder of MKV anime
(Demon Slayer seasons 1–4). It plays files straight from Drive through a
small server-side range proxy — nothing is downloaded or stored
permanently — and handles whatever the files contain:

| Contents | Strategy |
| --- | --- |
| H.264 / AV1 video + AAC/Opus audio | Remuxed on the fly to fragmented MP4 → MSE (native playback) |
| HEVC Main 10 (most episodes) | Decoded in the browser with a WASM HEVC decoder, re-encoded to H.264 (WebCodecs), then MSE |
| Other video codecs | Decode → re-encode path via WebCodecs |
| Opus/AAC audio | Passed through in MP4 (works in MSE); transcoded to Opus only if needed |
| ASS subtitles (incl. styled/signs tracks) | Extracted in the browser, rendered with libass (JASSUB) |
| SRT subtitles | Extracted in the browser, converted to ASS for the same renderer |
| Hindi audio | Auto-selected when present; audio/subtitle tracks switchable in the player |

Playback position is remembered per episode (localStorage), with
keyboard shortcuts (space, ←/→ seek, ↑/↓ volume, `f` fullscreen, `p` PiP).

## Quick start

```bash
npm install --legacy-peer-deps
npm run assets      # copy WASM decoder + libass assets into public/
npm run build
API_GDRIVE=<your-google-api-key> npm start
# → http://localhost:8787
```

Without `API_GDRIVE` the library listing is disabled (the server tells
you so), but playing a file by deep link still works:
`/?file=<drive-file-id>&size=<bytes>&name=<title>`.

For development with hot reload: `npm run dev` (Vite on :5173, API proxied).

## Configuration

Server environment variables (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `API_GDRIVE` | Google Drive API key. Enables folder listing **and** reliable media streaming through the Drive API (recommended — see below). |
| `GDRIVE_ACCESS_TOKEN` | OAuth2 bearer token instead of an API key (also unlocks non-public files). Takes precedence over `API_GDRIVE`. |
| `GDRIVE_FOLDER_ID` | Root folder to browse (defaults to the built-in Demon Slayer folder). |
| `HOST` / `PORT` | Bind address (default `0.0.0.0:8787`). |
| `ENABLE_FFMPEG` | `true` to extract subtitles server-side with ffmpeg when available (the browser extractor is the default and needs no ffmpeg). |
| `VITE_API_BASE` | Build-time only. Public origin of the API server when the frontend is hosted separately (e.g. GitHub Pages). |

### Getting an API key

1. Create/select a project at <https://console.cloud.google.com>.
2. Enable the **Google Drive API** for it.
3. Credentials → Create credentials → API key.
4. (Recommended) Restrict the key to the Drive API.

Keep the key server-side only (env var / secret). It is never sent to
the browser.

### Why the API key matters for streaming

Without a key the server streams from Drive's anonymous web-download
endpoint. That works, but under sustained use Google answers with an
HTML “quota exceeded” page instead of media. With `API_GDRIVE` (or an
OAuth token) the server streams from the Drive API media endpoint,
which supports HTTP range requests properly and doesn't have that
behaviour. The proxy detects interstitial/quota pages either way,
retries with backoff, and never forwards HTML as video.

## Deployment

### Option A — single server (simplest)

```bash
npm ci --legacy-peer-deps
npm run assets
npm run build
API_GDRIVE=<key> npm start        # serves UI + API on :8787
```

Or with Docker:

```bash
docker build -t drive-cinema .
docker run -d --restart unless-stopped -p 8787:8787 \
  -e API_GDRIVE=<key> drive-cinema
```

Put it behind any reverse proxy / HTTPS terminator you like.

### Option B — GitHub Pages frontend + separate API server

The included Actions workflow (`.github/workflows/deploy-pages.yml`)
builds the frontend and deploys it to GitHub Pages on every push to
`main`. Set the repository variable `VITE_API_BASE` to your API
server's public origin (Settings → Secrets and variables → Actions →
Variables), and enable Pages with source “GitHub Actions”. Run the API
server anywhere (Option A / Docker) with `API_GDRIVE` set as a secret
or env var there — **never** as a build-time frontend variable.

CI (typecheck, tests, build) runs on every push/PR via
`.github/workflows/ci.yml`.

## How it works

- **Server** (Fastify, `server/`): Drive API folder enumeration
  (seasons → episodes, natural sort) and a **bounded-range streaming
  proxy**. Every upstream request is clamped to ≤16 MiB chunks with
  proper `206` responses, so clients (Mediabunny, the subtitle
  extractor) get clean range semantics even where Google's endpoint
  prefers whole-file responses.
- **Player engine** (`src/engine/playerEngine.ts`): Mediabunny demuxes
  the MKV over the proxy. Passthrough codecs are remuxed to fragmented
  MP4; HEVC Main 10 goes Annex-B → WASM decoder → I420 → WebCodecs
  H.264 encoder. Pumps are pace-limited to ~45 s of media ahead of the
  playhead, bounding memory, MSE backlog and prefetch. Seek and
  audio-track switches restart the pipeline at the nearest keyframe.
- **Subtitles** (`src/engine/mkv.ts`, `src/engine/ebml.ts`): Mediabunny
  doesn't expose `S_TEXT/ASS`/`S_TEXT/UTF8` tracks, so a small EBML
  reader probes the file headers and sequentially scans clusters for
  the chosen track (one pass, abortable, nothing cached to disk).
  ASS cues are rebuilt with their `CodecPrivate` header and rendered
  by libass/JASSUB; SRT cues are converted to ASS events.
- **MSE sink** (`src/engine/mse.ts`): serialized `SourceBuffer`
  appends with played-range eviction to avoid quota errors on long
  sessions.

## Scripts

| Script | What |
| --- | --- |
| `npm run dev` | Vite dev server (:5173, proxies `/api` to :8787) |
| `npm run build` | Production frontend build (`dist/`) |
| `npm start` | API + static server (`tsx server/index.ts`) |
| `npm run assets` | Copy WASM/libass assets into `public/` |
| `npm run typecheck` | Typecheck client + server |
| `npm test` | Unit tests (EBML/block parsing) |
