# StreamDrive — Google Drive Video Player

A modern React video player that **streams videos directly from a Google Drive folder using HTTP Range requests** —
playback starts in seconds and you only download the bytes you actually watch. No server, no uploads, no full-file downloads.

Built for libraries of **HEVC/H.265 10-bit `.mkv`** files, with a WebCodecs compatibility mode that transcodes on the fly
in the browser when the browser itself can't decode the file.

![stack](https://img.shields.io/badge/React-19-61dafb) ![stack](https://img.shields.io/badge/TypeScript-5.8-3178c6) ![stack](https://img.shields.io/badge/Vite-8-646cff) ![stack](https://img.shields.io/badge/MediaBunny-1.66-000000)

## Features

**Streaming (data-saving)**
- Real HTTP Range streaming from Drive (`files.get?alt=media` answers `206 Partial Content`). The browser fetches only the
  chunks around the playhead; seeking jumps straight to the right bytes — a 4 GB movie can start in ~1 s on a decent connection.
- Compatibility mode also reads with Range requests via [Mediabunny](https://mediabunny.dev) (`UrlSource`) and feeds a
  MediaSource live — the file is never downloaded whole, and nothing is stored.

**HEVC 10-bit MKV handling (3 tiers, auto-selected)**
1. **Native** — if your browser can play the file (Safari, Chrome/Edge with HEVC support), it just streams.
2. **Remux** — demux the MKV in-browser and packet-copy the video/audio into fragmented MP4 for MediaSource. Zero re-encode, instant, lossless.
3. **H.264 re-encode** — full WebCodecs decode→encode to H.264+AAC fragmented MP4 (720p default), for browsers with no HEVC path (e.g. Firefox). CPU-heavy but plays almost anywhere.

**Library**
- Folder browsing with breadcrumbs, subfolders, search (server-side Drive query), sorting, grid/list views, pagination
- Drive thumbnails, duration/resolution/size badges, `MKV`/`MP4` format chips
- **Continue watching** with per-file resume positions (stored locally in your browser)
- **Sidecar subtitles**: `.srt`, `.vtt`, `.ass/.ssa` files with the same base name are auto-matched, converted to WebVTT, and styled (size/color/background in Settings)

**Player**
- Custom cinematic controls: buffered-range seek bar with hover time, volume, speed (0.25×–2×), loop, PiP, fullscreen
- Double-tap seeking (±10 s), touch gestures (horizontal = scrub, right = volume, left = brightness)
- Keyboard shortcuts (`Space/K`, `←/→`, `J/L`, `↑/↓`, `M`, `F`, `P`, `I`, `B`, `[` `]` — press `?` in the player)
- Bookmarks (press `B`) with seek-bar markers, screenshot capture, "stats for nerds" overlay (codecs, buffer ahead, dropped frames, transcoder progress)
- Audio-track switching (compatibility mode), previous/next, autoplay-next, ambient glow from the poster
- Browser capability diagnostics (Settings → Diagnostics) and friendly, specific error explanations

## How it works

```
                        ┌─ Native path ─────────────────────────────┐
                        │                                           ▼
Google Drive ──Range──▶ │ <video src="…files/{id}?alt=media&key=…"> │
 (alt=media, 206)       └───────────────────────────────────────────┘

                        ┌─ Compatibility path ──────────────────────┐
Google Drive ──Range──▶ Mediabunny demux (UrlSource)                │
                        → remux or WebCodecs re-encode              │
                        → fragmented MP4 (onMoov/onMoof/onMdat)     ▼
                        → MediaSource SourceBuffer → <video> ───────┘
```

Seeking in compatibility mode restarts the conversion at the target time with a trim — only a few Range reads near the
new position, never a full download. Pausing suspends the transcoder (`pauseSignal`); resuming continues it.

## HEVC 10-bit reality check

Browsers are inconsistent here — this app detects what yours can do (Settings → Diagnostics):

| Browser | Native HEVC MKV | Compatibility mode |
|---|---|---|
| Safari (macOS/iOS) | ✅ Best support | ✅ Remux usually works |
| Chrome / Edge (Windows/macOS) | ⚠️ Depends on OS HEVC support/extensions | ✅ Remux or H.264 re-encode |
| Chrome (Linux/Android) | ⚠️ Often no HEVC | ✅ H.264 re-encode (needs HW/WebCodecs) |
| Firefox | ❌ Usually no HEVC decoder | ⚠️ H.264 re-encode only (HEVС decode may be unavailable → download fallback) |

For 4K HEVC, H.264 re-encode at 720p/480p is the pragmatic choice on weaker machines. The player tells you exactly what failed instead of showing a black box.

## Quick start (local)

```bash
npm install
cp .env.example .env.local   # put your API key in VITE_DRIVE_API_KEY
npm run dev                  # http://localhost:5173
```

No key handy? Open the app → **Demo library** → the bundled public sample streams work instantly (and you can force Compatibility mode from the player settings to test the transcoder).

## Getting a Google Drive API key (free, ~2 minutes)

1. Go to [console.cloud.google.com](https://console.cloud.google.com) → create or select a project.
2. **APIs & Services → Library** → enable **Google Drive API**.
3. **APIs & Services → Credentials → Create credentials → API key**.
4. **Restrict the key** (important — a browser key is visible to site visitors by design):
   - *API restrictions:* **Google Drive API** only.
   - *Application restrictions:* **HTTP referrers** → add:
     - `*.github.io/*` (adjust to your Pages domain/user)
     - `localhost/*` and `127.0.0.1/*` (for local dev)
5. In Drive, right-click your video folder → **Share → Anyone with the link → Viewer**. The app can only list/play files that are shared this way (by design — no OAuth login).

## Deploy to GitHub Pages (with your `API_GDRIVE` secret)

This repo ships a ready workflow (`.github/workflows/deploy.yml`):

1. Push this project to a GitHub repository (public repo works with free Pages).
2. Repo **Settings → Secrets and variables → Actions → New repository secret**:
   - Name: `API_GDRIVE` — Value: your Google API key.
   - Optional secret `DRIVE_FOLDER_ID` — the root folder ID/link to open by default (defaults to the folder in `src/lib/drive.ts`).
3. Repo **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Push to `main` (or run the workflow manually) — the site builds with your key injected at build time and deploys to `https://<user>.github.io/<repo>/`.
5. Make sure your API key's referrer restriction includes that exact Pages domain.

> The key is embedded in the built JS (that's unavoidable for a static site) — the HTTP-referrer + API restrictions above are what keep it safe. Anyone can *see* the key string, but it only works when called from your domain, for the Drive API only.
>
> Alternatively, deploy without baking a key and have each visitor paste their own in **Settings** (stored only in their browser). The build works either way — the secret is optional at build time.

## Configuration

| Where | What |
|---|---|
| GitHub secret `API_GDRIVE` | Drive API key baked into the deployed build |
| GitHub secret `DRIVE_FOLDER_ID` (optional) | Root folder opened on load |
| `.env.local` → `VITE_DRIVE_API_KEY`, `VITE_DRIVE_FOLDER_ID` | Same, for local dev |
| In-app **Settings** | Override key/folder locally, playback engine, transcode quality, subtitle style |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `403 … referer/blocked` | Add your site domain (`*.github.io/*`, `localhost/*`) to the key's HTTP referrer restrictions in Google Cloud Console. |
| `404` / empty folder | Folder must be shared **Anyone with the link → Viewer**. Check the folder ID/link in Settings. |
| `400 invalid API key` | Wrong key, or Drive API not enabled for that project. |
| `429 quota` | Free quota is generous (millions of reads/day); wait a minute, and check **APIs & Services → Quotas**. |
| Video plays but no sound / black screen in Compatibility mode | Open the stats overlay; try **H.264 re-encode** in player settings, or lower to 480p. Your browser may lack a HEVC *decoder* even when it has an encoder (common on Firefox/Linux). |
| Transcode buffering a lot on 4K | Re-encode is realtime-CPU-bound. Use **720p/480p** output, close other tabs, or use Native on Safari/Chrome with HEVC. |
| Subtitles missing | Sidecar must share the video's base name (e.g. `Movie.en.srt` next to `Movie.mkv`). Embedded MKV subs only show in Native mode when the browser supports the container. |
| Screenshot button says CORS | Expected for some Drive files (canvas tainting). Playback is unaffected. |

## Project structure

```
src/
  lib/
    drive.ts          Drive API client (list/search/metadata, Range streaming URLs)
    transcodeEngine.ts Mediabunny Conversion → fragmented MP4 → MediaSource engine
    mediaProbe.ts     Cheap Range-reads metadata probe (codecs/tracks/duration)
    capabilities.ts   Browser/MSE/WebCodecs capability detection + HEVC explainer
    subtitles.ts      SRT/ASS → WebVTT conversion + sidecar matching
    store.ts          zustand store (settings, watch history, bookmarks → localStorage)
    demoData.ts       Public sample videos for instant testing
  components/
    VideoPlayer.tsx   Unified player (native + compatibility engines, gestures, shortcuts)
    PlayerPage.tsx    Player + Up Next + file details
    Library.tsx       Drive folder browser + Continue Watching
    SettingsModal.tsx Connection / playback / subtitles / diagnostics
    VideoCard.tsx     Grid & list cards
```

## Roadmap ideas

- Optional server-side transcode proxy (e.g. a tiny Cloudflare Worker + ffmpeg) for perfect compatibility incl. Firefox and 4K
- Embedded MKV subtitle extraction rendered as an overlay in compatibility mode (Mediabunny `SubtitleSink`)
- MKV chapters (EBML parsing) as seek-bar markers
- Personal library mode via Google OAuth (private folders, no link-sharing)
- Casting (Chromecast/AirPlay) in native mode

## License

MIT — see [LICENSE](LICENSE). Your Drive files remain yours; this app never uploads or proxies your media through any third party.


## Chrome on Linux & Android (primary target)

Chrome builds vary: some demux Matroska (`.mkv`) natively, some don't, and HEVC support depends on the device. The app probes your exact Chrome (see **Settings -> Browser codec diagnostics**) and picks the fastest route that will work — native Range streaming when supported, otherwise the Compatibility stream started immediately (no failed attempts, no 12s watchdog wait). If a file has multi-language audio and your preferred language is not the default track, Compatibility mode is used automatically so the preferred audio is honoured:

- **H.264 + AAC (`.mkv`)** — packet-copy remux to fragmented MP4. Instant start, original quality, minimal data.
- **AV1 + AAC (`.mkv`)** — packet-copy remux (Chrome decodes AV1 in software/hardware).
- **HEVC 10-bit + Opus (`.mkv`)** — packet-copy remux when the device exposes an HEVC decoder to MSE (most Android phones do; on Linux it depends on the Chrome build/hardware). Otherwise the app live-decodes and re-encodes to H.264 when a WebCodecs HEVC decoder exists, or shows a clear message instead of a black screen. Check **Settings -> Browser codec diagnostics** on your machine to see exactly which paths your Chrome supports.
- **Audio** — AAC is copied; Opus is copied when Chrome's MSE supports Opus-in-MP4, otherwise transcoded to AAC automatically. Your preferred audio language (Settings, Hindi first by default) is selected by language tag — including automatically choosing Compatibility mode over native playback when native would ignore it.
- **Android extras** — lock-screen/notification media controls (Media Session API), screen wake-lock while playing, and picture-in-picture.


## Hiding the API key behind a Cloudflare Worker

For a static deployment the browser-side key is protected by HTTP referrer restrictions, but it is still shipped to every visitor. To keep the key **completely server-side**, deploy the worker in [`cloudflare-worker/`](cloudflare-worker/) (free tier), then paste your worker URL into **Settings → Proxy URL**. The app then sends no key at all — see [`cloudflare-worker/README.md`](cloudflare-worker/README.md) for the 5-minute setup.
