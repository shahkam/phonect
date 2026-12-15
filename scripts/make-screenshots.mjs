#!/usr/bin/env node
// Render interface screenshots for Windows, macOS and Linux.
//
// The Phonect interface is identical on every platform; only the native
// window frame differs. Each shot is captured from the real app running in
// demo mode (PHONECT_DEMO) and written to docs/screenshots/ as a PNG plus
// an SVG wrapper (the SVG is what the README embeds).
//
// Usage: npm run shots        (on headless Linux: xvfb-run npm run shots)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'docs', 'screenshots');
const electron = require('electron');

const SHOTS = [
  { id: 'windows', label: 'Windows' },
  { id: 'macos', label: 'macOS' },
  { id: 'linux', label: 'Linux' }
];

fs.mkdirSync(outDir, { recursive: true });

for (const shot of SHOTS) {
  const png = path.join(outDir, `phonect-${shot.id}.png`);
  const result = spawnSync(electron, ['--no-sandbox', root], {
    stdio: 'inherit',
    timeout: 60000,
    env: { ...process.env, PHONECT_DEMO: shot.id, PHONECT_SHOT: png }
  });
  if (result.status !== 0 || !fs.existsSync(png)) {
    console.error(`Failed to capture ${shot.label} screenshot`);
    process.exit(1);
  }
  const base64 = fs.readFileSync(png).toString('base64');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="820" viewBox="0 0 1280 820" role="img" aria-label="Phonect on ${shot.label}">
  <title>Phonect on ${shot.label}</title>
  <image width="1280" height="820" href="data:image/png;base64,${base64}"/>
</svg>
`;
  fs.writeFileSync(path.join(outDir, `phonect-${shot.id}.svg`), svg);
  console.log(`wrote docs/screenshots/phonect-${shot.id}.svg (${Math.round(svg.length / 1024)} KB)`);
}
