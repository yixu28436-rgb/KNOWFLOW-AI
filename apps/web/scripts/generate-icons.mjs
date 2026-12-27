// Generates the KnowFlow AI PWA / favicon assets from inline SVG.
// Run with: node apps/web/scripts/generate-icons.mjs
// Uses the sharp dependency installed in apps/web (devDependency).
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const iconsDir = join(webRoot, 'public', 'icons');

const mark = `
  <circle cx="112" cy="66" r="170" fill="#ffffff" opacity="0.07"/>
  <path d="M164 132v248" stroke="#ffffff" stroke-width="40" stroke-linecap="round"/>
  <path d="M356 140 180 256l176 116" stroke="#ffffff" stroke-width="40" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  <circle cx="392" cy="136" r="27" fill="#F2B24A"/>
`;

const gradient = `
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#17a087"/>
      <stop offset="0.55" stop-color="#0d7a66"/>
      <stop offset="1" stop-color="#06483f"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.18" cy="0.1" r="0.8">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.18"/>
      <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
  </defs>
`;

/** Rounded app icon (favicon + standard PWA icons). */
const roundedSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  ${gradient}
  <rect width="512" height="512" rx="116" fill="url(#bg)"/>
  <rect width="512" height="512" rx="116" fill="url(#glow)"/>
  ${mark}
</svg>`;

/** Full-bleed icon with the mark inside the 80% maskable safe zone. */
const maskableSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  ${gradient}
  <rect width="512" height="512" fill="url(#bg)"/>
  <rect width="512" height="512" fill="url(#glow)"/>
  <g transform="translate(76.8 76.8) scale(0.7)">${mark}</g>
</svg>`;

async function renderPng(svg, size, file) {
  await sharp(Buffer.from(svg), { density: 384 })
    .resize(size, size, { fit: 'cover' })
    .png({ compressionLevel: 9 })
    .toFile(file);
  console.log(`  ✓ ${file.replace(webRoot + '/', '')} (${size}px)`);
}

await mkdir(iconsDir, { recursive: true });
await writeFile(join(webRoot, 'public', 'favicon.svg'), roundedSvg, 'utf8');
console.log('  ✓ public/favicon.svg');
await renderPng(roundedSvg, 192, join(iconsDir, 'icon-192.png'));
await renderPng(roundedSvg, 512, join(iconsDir, 'icon-512.png'));
await renderPng(maskableSvg, 512, join(iconsDir, 'icon-maskable-512.png'));
await renderPng(maskableSvg, 180, join(iconsDir, 'apple-touch-icon.png'));
await renderPng(roundedSvg, 32, join(webRoot, 'public', 'favicon-32.png'));
console.log('Done.');
