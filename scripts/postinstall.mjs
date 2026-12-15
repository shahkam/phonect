#!/usr/bin/env node
// npm postinstall: make sure the Electron runtime is present and fetch
// the Phonect mirroring engine (+ adb) so `npm install -g phonect` /
// `npx phonect` works out of the box.
// Never fails the install: on error it prints how to retry.
//
// Why the Electron check: electron-builder only allows electron in
// devDependencies, which npm consumers do not install, so for npm the
// runtime ships as an optionalDependency. If that download fails npm
// silently continues and the app later dies with "Electron runtime
// not found" — so verify it here and repair the install if needed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineBin = path.join(root, 'engine',
  process.platform === 'win32' ? 'phonect-engine.exe' : 'phonect-engine');

function electronBinary() {
  try {
    const fromPackage = require('electron');
    if (typeof fromPackage === 'string' && fs.existsSync(fromPackage)) return fromPackage;
  } catch { /* not installed */ }
  return null;
}

function ensureElectron() {
  if (electronBinary()) return;
  if (process.env.PHONECT_ENSURING_ELECTRON === '1') return; // no recursion
  let version = '33.4.11';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    version = (pkg.optionalDependencies && pkg.optionalDependencies.electron) || version;
  } catch { /* keep default */ }
  console.log(`Phonect: Electron runtime missing, installing electron@${version}...`);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm,
    ['install', '--no-save', '--no-package-lock', `electron@${version}`],
    {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, PHONECT_ENSURING_ELECTRON: '1' }
    });
  if (result.status !== 0 || !electronBinary()) {
    console.warn('');
    console.warn('Phonect: the Electron runtime could not be installed now.');
    console.warn('Check your internet connection, then reinstall:  npm install -g phonect');
  }
}

ensureElectron();

if (process.env.PHONECT_SKIP_ENGINE === '1') {
  console.log('Phonect: skipping engine download (PHONECT_SKIP_ENGINE=1).');
  console.log('Run `phonect --fetch-engine` before first use.');
  process.exit(0);
}
if (process.env.CI) {
  // CI fetches the engine explicitly per target architecture.
  process.exit(0);
}
if (fs.existsSync(engineBin)) {
  process.exit(0);
}

console.log('Phonect: downloading the Phonect mirroring engine (+ adb)...');
const result = spawnSync(process.execPath,
  [path.join(root, 'scripts', 'fetch-engine.mjs')], { stdio: 'inherit' });
if (result.status !== 0) {
  console.warn('');
  console.warn('Phonect: the mirroring engine could not be downloaded now.');
  console.warn('Phonect is installed, but mirroring needs the engine.');
  console.warn('Check your internet connection, then run:  phonect --fetch-engine');
  console.warn('(It is also fetched automatically on first launch.)');
}
process.exit(0);
