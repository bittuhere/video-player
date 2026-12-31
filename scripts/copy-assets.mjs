import { cpSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pub = resolve(root, 'public');
mkdirSync(pub, { recursive: true });

const copies = [
  ['node_modules/@hevcjs/core/wasm/hevc-decode.js', 'vendor/hevc/hevc-decode.js'],
  ['node_modules/@hevcjs/core/wasm/hevc-decode.wasm', 'vendor/hevc/hevc-decode.wasm'],
  ['node_modules/jassub/dist/worker', 'jassub/worker'],
  ['node_modules/jassub/dist/wasm', 'jassub/wasm'],
  ['node_modules/jassub/dist/default.woff2', 'jassub/default.woff2'],
];

for (const [src, dest] of copies) {
  const from = resolve(root, src);
  const to = resolve(pub, dest);
  if (!existsSync(from)) throw new Error(`Missing asset: ${from} — run npm install first`);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`copied ${src} -> public/${dest}`);
}
