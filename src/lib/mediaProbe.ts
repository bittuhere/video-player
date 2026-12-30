import { ALL_FORMATS, Input, UrlSource } from 'mediabunny';
import type { MediaInfo, MediaTrackInfo } from './types';
import type { InputTrack as MBInputTrack, InputVideoTrack as MBInputVideoTrack } from 'mediabunny';

const cache = new Map<string, Promise<MediaInfo | null>>();

async function probe(url: string): Promise<MediaInfo | null> {
  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(url, { maxCacheSize: 8 * 1024 * 1024 }),
  });
  try {
    const format = (await input.getFormat()).name;
    const tracks: MBInputTrack[] = await input.getTracks();
    let video: MediaTrackInfo | null = null;
    const audios: MediaTrackInfo[] = [];
    const subtitles: MediaTrackInfo[] = [];

    for (const track of tracks) {
      const kindRaw = String((track as unknown as { type: string }).type);
      const kind: MediaTrackInfo['kind'] =
        kindRaw === 'video' ? 'video' : kindRaw === 'audio' ? 'audio' : kindRaw === 'subtitle' ? 'subtitle' : 'other';
      const codec = await track.getCodec().catch(() => null);
      const name = await track.getName().catch(() => null);
      const language = (await track.getLanguageCode().catch(() => null)) || null;
      const bitrate = await track.getAverageBitrate().catch(() => null);
      const info: MediaTrackInfo = {
        number: track.number,
        kind,
        codec,
        name,
        language,
        bitrate: bitrate ?? (await track.getBitrate().catch(() => null)),
      };
      if (kind === 'video') {
        const vt = track as MBInputVideoTrack;
        info.width = await vt.getCodedWidth().catch(() => undefined);
        info.height = await vt.getCodedHeight().catch(() => undefined);
        if (!video) video = info;
      } else if (kind === 'audio') {
        audios.push(info);
      } else if (kind === 'subtitle') {
        subtitles.push(info);
      }
    }

    let durationSec: number | null = await input.getDurationFromMetadata().catch(() => null);
    if (!durationSec || !Number.isFinite(durationSec)) {
      durationSec = await input.computeDuration().catch(() => null);
    }
    if (durationSec !== null && !Number.isFinite(durationSec)) durationSec = null;

    return { format, durationSec, video, audios, subtitles };
  } catch {
    return null;
  } finally {
    try { input.dispose(); } catch { /* noop */ }
  }
}

/**
 * Read container metadata (codecs, resolution, audio/subtitle tracks, duration)
 * using only a few HTTP Range reads near the start/end of the file.
 * Results are cached per URL.
 */
export function probeMedia(url: string): Promise<MediaInfo | null> {
  let hit = cache.get(url);
  if (!hit) {
    hit = probe(url);
    cache.set(url, hit);
  }
  return hit;
}
