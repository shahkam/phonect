#!/usr/bin/env node
// npm postinstall: fetch the mirroring engine (scrcpy + adb) so
// `npm install -g phonect` / `npx phonect` works out of the box.
// Never fails the install: on error it prints how to retry.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineBin = path.join(root, 'engine',
  process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy');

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

console.log('Phonect: downloading the mirroring engine (scrcpy + adb)...');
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
