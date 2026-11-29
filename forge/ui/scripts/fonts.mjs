// Copies the bundled woff2 files (OFL 1.1) from the pinned @fontsource packages into src/fonts (licences into public/). Run once after install;
// the copies are committed so a build never needs the network.
import { copyFileSync, mkdirSync, statSync } from 'node:fs';
const out = new URL('../src/fonts/', import.meta.url);
const lic = new URL('../public/', import.meta.url);
mkdirSync(out, { recursive: true });
const files = [
  ['@fontsource-variable/archivo/files/archivo-latin-wdth-normal.woff2', 'archivo-wdth.woff2'],
  ['@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2', 'plex-mono-400.woff2'],
  ['@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-500-normal.woff2', 'plex-mono-500.woff2'],
  ['@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-600-normal.woff2', 'plex-mono-600.woff2'],
  ['@fontsource-variable/archivo/LICENSE', 'LICENSE-Archivo.txt'],
  ['@fontsource/ibm-plex-mono/LICENSE', 'LICENSE-IBM-Plex-Mono.txt'],
];
let total = 0;
for (const [src, dst] of files) {
  const from = new URL(`../node_modules/${src}`, import.meta.url);
  copyFileSync(from, new URL(dst, dst.endsWith('.txt') ? lic : out));
  if (dst.endsWith('.woff2')) total += statSync(from).size;
}
console.log(`fonts: ${(total / 1024).toFixed(1)} KB woff2`);
if (total > 250 * 1024) { console.error('fonts over 250 KB'); process.exit(1); }
