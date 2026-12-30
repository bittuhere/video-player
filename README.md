# StreamDrive — Google Drive Video Player

A modern React video player that **streams videos directly from a Google Drive folder using HTTP Range requests** —
playback starts in seconds and you only download the bytes you actually watch. No server, no uploads, no full-file downloads.

Built for libraries of **HEVC/H.265 10-bit `.mkv`** files. MKV playback runs through the
[movi-player](https://www.npmjs.com/package/movi-player) engine (FFmpeg-WASM demuxer + WebCodecs hardware decoding
with automatic software-decode fallback), streamed from Drive over HTTP Range — no server, no transcoding, no uploads.

![stack](https://img.shields.io/badge/React-19-61dafb) ![stack](https://img.shields.io/badge/TypeScript-5.8-3178c6) ![stack](https://img.shields.io/badge/Vite-8-646cff) ![stack](https://img.shields.io/badge/MoviPlayer-0.4-000000) ![stack](https://img.shields.io/badge/MediaBunny-1.66-000000)

## Features

**Streaming (data-saving)**
- Real HTTP Range streaming from Drive (`files.get?alt=media` answers `206 Partial Content`). The browser fetches only the
  chunks around the playhead; seeking jumps straight to the right bytes — a 4 GB movie can start in ~1 s on a decent connection.
**Movi engine (MKV files)**
- MKV files play through [movi-player](https://www.npmjs.com/package/movi-player): its FFmpeg-WASM demuxer reads the
  Drive file over HTTP Range (only the bytes being played), and decoding uses WebCodecs hardware when available.
- **Auto decoder** — hardware first; if playback stalls (e.g. HEVC with no hardware decoder), the player automatically
  retries with the built-in **FFmpeg WASM software decoder**, which plays virtually any codec (HEVC 10-bit, AV1, Opus…)
  in any modern browser. A quick Hardware/Software toggle lives in the player's top bar and settings menu.
- Embedded subtitles (including ASS) render automatically; your preferred audio language (Hindi by default) and
  English subtitles are selected automatically. Sidecar `.srt/.vtt/.ass` files also work in Movi mode.
- MP4/WebM files use the browser's native player (also Range-streamed). You can switch engines per session in the
  player settings menu.

**Library**
- Folder browsing with breadcrumbs, subfolders, search (server-side Drive query), sorting, grid/list views, pagination
- Drive thumbnails, duration/resolution/size badges, `MKV`/`MP4` format chips
- **Continue watching** with per-file resume positions (stored locally in your browser)
- **Sidecar subtitles**: `.srt`, `.vtt`, `.ass/.ssa` files with the same base name are auto-matched, converted to WebVTT, and styled (size/color/background in Settings)

**Player**
- Custom cinematic controls: buffered-range seek bar with hover time, volume, speed (0.25×–2×), loop, PiP, fullscreen
- Double-tap seeking (±10 s), touch gestures (horizontal = scrub, right = volume, left = brightness)
- Keyboard shortcuts (`Space/K`, `←/→`, `J/L`, `↑/↓`, `M`, `F`, `P`, `I`, `B`, `[` `]` — press `?` in the player)
- Bookmarks (press `B`) with seek-bar markers, screenshot capture, "stats for nerds" overlay (codecs, buffer ahead, dropped frames, active decoder)
- Audio-track switching (Movi engine, live — no restart), previous/next, autoplay-next, ambient glow from the poster
- Browser capability diagnostics (Settings → Diagnostics) and friendly, specific error explanations

## How it works

```
Google Drive ──Range──▶ MP4/WebM ──▶ native <video> streaming
            (alt=media, 206 Partial Content)
                │
                └──▶ MKV ──▶ MoviPlayer (lazy-loaded, ~12 MB once)
                             FFmpeg-WASM demuxer over Range
                             → WebCodecs hardware decode (Auto)
                             → FFmpeg WASM software decode (auto-fallback)
                             → <canvas> + subtitle overlay
```

Seeking sends new Range reads at the target position — only a few requests near the playhead, never a full download.
The Movi engine chunk downloads once on the first MKV play and is browser-cached after that.

## HEVC 10-bit reality check

Native browser HEVC support is inconsistent (works on Safari and some Chrome builds, missing on many Linux/Android
Chrome setups) — so MKV files of any codec now go through the Movi engine instead:

| Browser | HEVC 10-bit MKV |
|---|---|
| Chrome / Edge (any OS) | ✅ Hardware decode when available, **software WASM decode** otherwise (auto-fallback) |
| Safari (macOS/iOS) | ✅ Same Movi engine (hardware preferred) |
| Firefox | ✅ Software WASM decode |

In the worst case you get a clear error with a one-click "Try software decoding" retry — never a silent black screen.
For 4K HEVC, software decoding is CPU-heavy; hardware decode (Auto) is recommended where your browser supports it.
The player's top bar shows which decoder is active, and Settings → Diagnostics probes your exact browser support.

## Quick start (local)

```bash
npm install
cp .env.example .env.local   # put your API key in VITE_DRIVE_API_KEY
npm run dev                  # http://localhost:5173
```

No key handy? Open the app → **Demo library** → the bundled public sample streams work instantly through the native player.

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
| In-app **Settings** | Override key/folder locally, Movi decoder preference, subtitle style |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `403 … referer/blocked` | Add your site domain (`*.github.io/*`, `localhost/*`) to the key's HTTP referrer restrictions in Google Cloud Console. |
| `404` / empty folder | Folder must be shared **Anyone with the link → Viewer**. Check the folder ID/link in Settings. |
| `400 invalid API key` | Wrong key, or Drive API not enabled for that project. |
| `429 quota` | Free quota is generous (millions of reads/day); wait a minute, and check **APIs & Services → Quotas**. |
| Black screen / frozen frame on an MKV | The Auto decoder retries in software automatically after ~3 s. You can also force it: player settings → Decoder → Software (WASM), or the HW/SW pill in the top bar. On 4K, prefer Auto (hardware) and close other tabs. |
| Video stalls/buffers a lot | Software decoding is CPU-bound, especially 4K. Use Auto/hardware decode if your browser supports the codec, close other tabs, or download the file for local playback. |
| Subtitles missing | Embedded MKV subtitles (incl. ASS) are rendered by the Movi engine automatically. Sidecars must share the video's base name (e.g. `Movie.en.srt` next to `Movie.mkv`). |
| Screenshot button says CORS | Expected for some Drive files (canvas tainting). Playback is unaffected. |

## Project structure

```
src/
  lib/
    drive.ts          Drive API client (list/search/metadata, Range streaming URLs)
    movi-player (npm) MoviPlayer engine — lazy-loaded for MKV playback (see VideoPlayer.tsx)
    mediaProbe.ts     Cheap Range-reads metadata probe (codecs/tracks/duration)
    capabilities.ts   Browser/MSE/WebCodecs capability detection + HEVC explainer
    subtitles.ts      SRT/ASS → WebVTT conversion + sidecar matching
    store.ts          zustand store (settings, watch history, bookmarks → localStorage)
    demoData.ts       Public sample videos for instant testing
  components/
    VideoPlayer.tsx   Unified player (native + Movi engines, gestures, shortcuts)
    PlayerPage.tsx    Player + Up Next + file details
    Library.tsx       Drive folder browser + Continue Watching
    SettingsModal.tsx Connection / playback / subtitles / diagnostics
    VideoCard.tsx     Grid & list cards
```

## Roadmap ideas

- Large-file (multi-GB / 4K) software-decode performance tuning
- MKV chapters (EBML parsing) as seek-bar markers
- Playlist/queue view in the player
- Personal library mode via Google OAuth (private folders, no link-sharing)
- Casting (Chromecast/AirPlay) in native mode

## License

MIT — see [LICENSE](LICENSE). Your Drive files remain yours; this app never uploads or proxies your media through any third party.


## Chrome on Linux & Android (primary target)

MKV files always use the Movi engine (lazy-loaded on first play) — no native-MKV guessing and no 12-second watchdog
wait. The decoder starts in **Auto**: WebCodecs hardware decode when your Chrome build supports the codec, and an
automatic retry with the FFmpeg WASM **software decoder** if playback stalls within ~3 seconds. That covers the
classic failure cases (HEVC 10-bit on Linux Chrome without a hardware HEVC decoder, Opus audio, AV1) with one path:

- **H.264/AV1/HEVC (`.mkv`)** — demuxed in-browser over Range; decoded by hardware where possible, software otherwise.
- **Audio** — all tracks are switchable live; your preferred audio language (Settings, Hindi first by default) and
  English subtitles are applied automatically after load.
- **Android extras** — lock-screen/notification media controls (Media Session API), screen wake-lock while playing, and picture-in-picture (via a canvas capture stream).


## Hiding the API key behind a Cloudflare Worker

For a static deployment the browser-side key is protected by HTTP referrer restrictions, but it is still shipped to every visitor. To keep the key **completely server-side**, deploy the worker in [`cloudflare-worker/`](cloudflare-worker/) (free tier), then paste your worker URL into **Settings → Proxy URL**. The app then sends no key at all — see [`cloudflare-worker/README.md`](cloudflare-worker/README.md) for the 5-minute setup.
