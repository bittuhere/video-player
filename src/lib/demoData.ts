import type { PlayableFile } from './types';

const BUCKET = 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample';

function demo(name: string, file: string): PlayableFile {
  return {
    key: `demo:${file}`,
    source: 'demo',
    directUrl: `${BUCKET}/${file}`,
    name,
    mimeType: 'video/mp4',
  };
}

/** Google's public sample videos — lets anyone test the player without an API key. */
export const DEMO_VIDEOS: PlayableFile[] = [
  demo('Big Buck Bunny', 'BigBuckBunny.mp4'),
  demo('Elephants Dream', 'ElephantsDream.mp4'),
  demo('Sintel', 'Sintel.mp4'),
  demo('Tears of Steel', 'TearsOfSteel.mp4'),
  demo('For Bigger Blazes', 'ForBiggerBlazes.mp4'),
  demo('For Bigger Escapes', 'ForBiggerEscapes.mp4'),
  demo('For Bigger Fun', 'ForBiggerFun.mp4'),
  demo('For Bigger Joyrides', 'ForBiggerJoyrides.mp4'),
  demo('For Bigger Meltdowns', 'ForBiggerMeltdowns.mp4'),
  demo('Subaru Outback — Street & Dirt', 'SubaruOutbackOnStreetAndDirt.mp4'),
];
