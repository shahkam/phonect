#!/usr/bin/env node
// Lightweight static checks: syntax of every JS file + required files.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'package.json', 'README.md', 'LICENSE',
  'src/main/main.js', 'src/main/preload.js', 'src/main/engine.js',
  'src/renderer/index.html', 'src/renderer/styles.css', 'src/renderer/app.js',
  'src/renderer/panel.html', 'src/renderer/panel.css', 'src/renderer/panel.js',
  'src/renderer/emulator.html', 'src/renderer/emulator.css', 'src/renderer/emulator.js', 'src/core/panel.js', 'src/core/progress.js',
  'assets/icon.svg', 'bin/phonect.js', 'bin/phonect-mcp.js', 'src/mcp/server.js', 'docs/MCP.md', 'scripts/postinstall.mjs', 'docs/INSTALL.md', 'docs/USER_GUIDE.md',
  'build-resources/after-install.sh', 'build-resources/after-remove.sh', 'src/core/launch.js',
  'src/core/server-jar.js', 'src/core/adb-bundle.js', 'src/core/recording.js', 'scripts/fetch-adb.mjs', 'THIRD_PARTY_NOTICES.md', 'src/core/self-update.js', 'engine-src/dist/phonect-server.jar.b64',
  'docs/screenshots/phonect-windows.svg', 'docs/screenshots/phonect-macos.svg',
  'docs/screenshots/phonect-linux.svg', 'package-lock.json'
];
let failed = false;
for (const file of required) {
  if (!fs.existsSync(path.join(root, file))) { console.error(`missing: ${file}`); failed = true; }
}

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : walk(full);
    return entry.name.endsWith('.js') || entry.name.endsWith('.mjs') ? [full] : [];
  });
}
for (const file of [...walk(path.join(root, 'src')), ...walk(path.join(root, 'scripts')), ...walk(path.join(root, 'test')), ...walk(path.join(root, 'bin'))]) {
  try { execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' }); }
  catch (err) { console.error(`syntax: ${path.relative(root, file)}\n${err.stderr}`); failed = true; }
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (pkg.name !== 'phonect') { console.error('package name must be phonect'); failed = true; }
if (!pkg.author || !pkg.author.includes('Mohammad Reza Hosseini')) {
  console.error('package author must credit Mohammad Reza Hosseini'); failed = true;
}
for (const wf of ['.github/workflows/ci.yml', '.github/workflows/release.yml']) {
  if (!fs.existsSync(path.join(root, wf))) continue;
  const text = fs.readFileSync(path.join(root, wf), 'utf8');
  if (text.includes('\t')) { console.error(`tabs in ${wf}`); failed = true; }
  if (/^\S/m.test(text.split('\n').find((l) => l.includes('GITHUB_TOKEN')) || ' ')) {
    console.error(`bad indentation in ${wf}`); failed = true;
  }
}

// The engine server jar must ship in the npm tarball and the packaged
// app, and its embedded base64 copy must be valid (and in sync with the
// jar when the jar is present). Publishing without it broke mirroring
// for end users, so fail loudly here instead.
{
  const b64Path = path.join(root, 'engine-src/dist/phonect-server.jar.b64');
  const jarPath = path.join(root, 'engine-src/dist/phonect-server.jar');
  let decoded = null;
  try { decoded = Buffer.from(fs.readFileSync(b64Path, 'utf8').replace(/\s+/g, ''), 'base64'); } catch { /* reported below */ }
  if (!decoded || decoded[0] !== 0x50 || decoded[1] !== 0x4b || !decoded.includes('classes.dex')) {
    console.error('embedded engine server (phonect-server.jar.b64) missing or invalid; run npm run engine:embed');
    failed = true;
  } else if (fs.existsSync(jarPath) && !decoded.equals(fs.readFileSync(jarPath))) {
    console.error('embedded engine server out of sync with phonect-server.jar; run npm run engine:embed');
    failed = true;
  }
  for (const entry of ['engine-src/dist/phonect-server.jar', 'engine-src/dist/phonect-server.jar.b64']) {
    if (!(pkg.files || []).includes(entry)) {
      console.error(`package.json files must include ${entry}`); failed = true;
    }
  }
  const extra = (pkg.build && pkg.build.extraResources) || [];
  if (!extra.some((e) => e.from === 'vendor/platform-tools' && e.to === 'platform-tools')) { console.error('electron-builder extraResources must ship platform-tools adb'); failed = true; }
  if (!extra.some((e) => e.from === 'engine-src/dist/phonect-server.jar' && e.to === 'engine/phonect-server.jar')) {
    console.error('electron-builder extraResources must ship engine/phonect-server.jar'); failed = true;
  }
}

if (failed) process.exit(1);
console.log('All static checks passed.');
