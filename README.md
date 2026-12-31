# StreamDrive Preview — Google Drive `/preview` Player

A modern React library app for a Google Drive video folder that plays files through **Google Drive's own
`/preview` player** (`drive.google.com/file/d/<id>/preview`). Google transcodes the file on its servers, so
**HEVC 10-bit MKV, AV1, Opus multi-audio and embedded ASS subtitles play in essentially any browser** — no codec
hunting, no transcoding in your browser, no downloads to manage. This app wraps that preview player in a full
library experience: browsing, search, sorting, file details, up-next, theater/fullscreen modes and more.

![stack](https://img.shields.io/badge/React-19-61dafb) ![stack](https://img.shields.io/badge/TypeScript-5.8-3178c6) ![stack](https://img.shields.io/badge/Vite-8-646cff)

## Features

**Library**
- Folder browsing with breadcrumbs and subfolders; items are **always shown A–Z** (library, favourites, queue); grid/list views, auto load-more pagination
- **Smart search (all folders, on submit)**: search runs only when you press the Search button or Enter (never as you type) and scans **every subfolder** of your library folder, then ranks results client-side — token similarity (typo-tolerant), phrase matching, and season/episode intent parsing (S02E01, 2x01, “Season 2 Episode 1”, …), so “Demon slayer episode 1” finds `S2 E01 - 720p - Demon Slayer.mkv`
- Displayed titles strip Drive’s “Copy of ” prefix automatically
- Drive thumbnails, duration/resolution/size badges, `MKV`/`MP4` format chips, **CC badge** when a matching subtitle file sits beside the video
- YouTube-style home feed: sticky filter chips, **Shuffle play**, collapsible guide sidebar (Home / Favourites / History), app-bar search
- Quick filters (format, subtitled-only, favourites-only), **favourite stars** on every card with a Favourites rail, removable Recently-opened rail
- `/` focuses search, infinite-scroll page loading, **list view by default** (grid/list choice persisted); when an episode search spans multiple seasons the results ask “which season?” with one-tap season filters
- Sidecar subtitle detection (`.srt/.vtt/.ass` next to the video) shown in file details

**Player (Drive `/preview` embed, wrapped)**
- Google's preview player in an iframe — plays virtually any container/codec (HEVC 10-bit, AV1, VP9, Opus, …), with Google's adaptive quality
- Clean top bar: back, previous/next video, **reload preview**, **theater width**, **lights-off cinema mode**, **pop-out to a new tab**, fullscreen — with a tidy overflow menu on small screens
- **Minimal chrome** option (`?rm=minimal`) for a cleaner cinema view, switchable instantly in the player with the `M` key
- **Lights-off mode** (`L`): dims the whole page around the player (Esc/click to exit)
- Ambient glow behind the player (poster blur)
- Keyboard shortcuts: `F` fullscreen, `T` theater, `R` reload, `←`/`→` previous/next video
- Media Session metadata + prev/next-track actions (Android lock-screen controls)
- Loading overlay with progress steps and elapsed timer; recovery actions (reload / open in Drive / open in new tab) appear only if loading takes ~30s
- Preview URLs carry `autoplay=1` on desktop (fine pointer), so playback starts without an extra tap. On touch devices autoplay is omitted: phone browsers block cross-origin iframe autoplay-with-sound (the preview sits black and unresponsive while Drive thinks it is playing), so Drive's native play button is shown instead — tap it to start — with a “Black screen? Reload player” recovery chip if the preview ever stalls; wrapper bars auto-hide YouTube-style (top-edge hover / any key brings them back). **Mobile**: the player is edge-to-edge in portrait and height-fitted in landscape; on touch devices the bars never auto-hide (auto-hide arms only from a real mouse/pen, since taps land in Drive's player and could never bring hidden bars back), the top tap-blocker/bottom hint are disabled so Drive's own controls stay uncovered, and fullscreen falls back wrapper → iframe → pop-out (iPhone Safari). Touch detection also catches “Desktop site” phones (which report a fine pointer) via touch capability + `userAgentData.mobile`/small-screen signals, so they get the phone behaviour (no autoplay, persistent bars, compact ⋮ chrome) instead of the desktop one. Entering fullscreen on a phone auto-rotates to landscape (`screen.orientation.lock` where the browser supports it — Android Chrome; iOS Safari exposes no web orientation lock) and unlocks on exit
- Queue position (“3 of 6”), next-video hint, optional idle-dimming of the wrapper bars and optional screen wake-lock

**Around the player**
- Title, badges (source, container, duration, size, resolution), **Up Next** sidebar (next video highlighted, scrollable) and an “In this folder” strip on smaller screens
- File details panel — container, codecs, resolution, bitrate, audio/subtitle track chips and matched subtitle files (read with a few HTTP Range requests via a lazy-loaded Mediabunny demuxer; the file is never downloaded in full)
- Actions: **Favourite**, **Download file**, **Open in Drive**, **Copy preview link**, **Copy embed code**, **Copy Drive link**, **Copy app link** (a shareable `?id=…` deep link that opens the file directly)
- Settings: Drive connection (API key / folder / optional Cloudflare Worker proxy) with quick section navigation, playback & library options (minimal chrome, wake lock, default view), browser codec diagnostics, clear recents/favourites/reset. Settings entry points auto-hide on public hosting (key baked in at build time) and appear automatically on localhost / IP / dev-port testing
- Credential fields always open empty — your saved key/folder are never displayed back

## How it works

```
Library browsing:  App ──Drive API (key or Worker proxy)──▶ folder listing, search, metadata, thumbnails

Playback:          App ──▶ <iframe src="https://drive.google.com/file/d/<id>/preview">   (or ?rm=minimal)
                              Google serves its transcoded adaptive stream + player UI
                              (play, seek, volume, audio tracks, subtitles, quality in its gear menu)
```

The file must be shared **“Anyone with the link → Viewer”** for the preview embed to work (same requirement as
any Drive embed). Brand-new uploads can take a few minutes before Drive generates their preview — the player
shows a tip and a reload button for that case.

## Honest limitations (by design — this is Google's player)

- **Quality** is Google's adaptive transcode (up to ~1080p for most files), not the original file's exact bits.
- **No resume positions**: Google's player exposes no position API, so the app tracks *Recently opened* instead.
- **Audio/subtitle/quality switching** happens in the preview's own gear menu (embedded ASS included).
- **Data usage** is Google's stream (~1–3 Mbps) rather than raw-file Range reads.
- **No screenshot/seekbar tricks** inside the cross-origin iframe.

For raw Range streaming with in-browser decoding, see the sibling project that uses the movi-player engine.

## Quick start (local)

```bash
npm install
cp .env.example .env.local   # put your API key in VITE_DRIVE_API_KEY
npm run dev                  # http://localhost:5173
```

You'll need your own (free) Drive API key — see below. The app's connection status shows in the sidebar footer / avatar dot.

## Getting a Google Drive API key (free, ~2 minutes)

1. [console.cloud.google.com](https://console.cloud.google.com/apis/credentials) → create/select a project → enable the **Google Drive API**.
2. Create an **API key**, restrict it: API = Drive API, Application = HTTP referrers (your `*.github.io` domain + `localhost`).
3. Make the folder **Anyone with the link → Viewer**.
4. Paste the key + folder link in **Settings** (or set them as repo secrets for the Pages workflow — see below).

## Deployment (GitHub Pages)

Push this folder to its own GitHub repo with Pages enabled. `.github/workflows/deploy.yml` builds and deploys on
every push to `main`. Add these repository secrets (Settings → Secrets and variables → Actions):

| Secret | What |
|---|---|
| `API_GDRIVE` | Drive API key baked into the deployed build |
| `DRIVE_FOLDER_ID` (optional) | Root folder opened on load |

For local dev, the same values go in `.env.local` as `VITE_DRIVE_API_KEY` / `VITE_DRIVE_FOLDER_ID`.

**Keep the key truly secret**: deploy the included Cloudflare Worker (`cloudflare-worker/`) and paste its URL into
**Settings → Proxy URL** — then Drive API calls go through your Worker and no key ships to the browser
(playback itself never needs the key). See [`cloudflare-worker/README.md`](cloudflare-worker/README.md).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Preview stays blank | File must be shared **Anyone with the link → Viewer**. New uploads may need a few minutes for Drive to generate the preview — hit reload. |
| `403 … referer/blocked` | Add your site domain (`*.github.io/*`, `localhost/*`) to the key's HTTP referrer restrictions. |
| `404` / empty folder | Check the folder ID/link in Settings and its sharing settings. |
| `400 invalid API key` | Wrong key, or Drive API not enabled for that project. |
| `429 quota` | Free quota is generous (millions of reads/day); wait a minute and check **APIs & Services → Quotas**. |

## Project structure

```
src/
  lib/
    drive.ts          Drive API client (list/search/metadata) + preview/stream URL builders, Worker proxy support
    mediaProbe.ts     Cheap Range-reads metadata probe (codecs/tracks/duration) for the details panel
    capabilities.ts   Browser/MSE/WebCodecs capability detection (diagnostics)
    subtitles.ts      Sidecar matching helpers
    store.ts          zustand store (settings, recently-opened, favourites → localStorage)
  components/
    PreviewPlayer.tsx Google /preview iframe wrapper (theater, fullscreen, lights-off, reload, pop-out, prev/next)
    PlayerPage.tsx    YouTube-style watch page (channel action row, expandable description, Up Next rail with queue filters)
    Library.tsx       Drive folder browser (feed grid, filters, shelves) driven by the app-bar search
    App.tsx           App bar + guide sidebar + Home/Favourites/History views + deep links
    SettingsModal.tsx Connection / playback & library / diagnostics
    VideoCard.tsx     Grid & list cards (favourite star, CC badge)
cloudflare-worker/    Optional key-hiding proxy (see its README)
```

## License

MIT — see [LICENSE](LICENSE). Your Drive files remain yours; playback streams are served by Google Drive directly
to your browser.
