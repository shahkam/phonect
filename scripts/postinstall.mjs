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

function createLauncher() {
  if (process.env.PHONECT_SKIP_ICON === '1' || process.env.CI) return;
  try {
    const home = process.env.HOME || process.env.USERPROFILE;
    if (!home) return;
    const binJs = path.join(root, 'bin', 'phonect.js');
    const icon = path.join(root, 'assets', 'icon.png');
    if (process.platform === 'linux') {
      const dir = path.join(home, '.local', 'share', 'applications');
      fs.mkdirSync(dir, { recursive: true });
      const entry = [
        '[Desktop Entry]', 'Type=Application', 'Name=Phonect',
        'Comment=Mirror and control your Android phone',
        `Exec=${process.execPath} ${binJs}`,
        fs.existsSync(icon) ? `Icon=${icon}` : 'Icon=phone',
        'Terminal=false', 'Categories=Utility;', 'StartupWMClass=Phonect', ''
      ].join('\n');
      const file = path.join(dir, 'phonect.desktop');
      fs.writeFileSync(file, entry);
      fs.chmodSync(file, 0o755);
      console.log('Phonect: app icon created in your applications list.');
    } else if (process.platform === 'win32') {
      const startMenu = path.join(process.env.APPDATA || home,
        'Microsoft', 'Windows', 'Start Menu', 'Programs');
      fs.mkdirSync(startMenu, { recursive: true });
      const lnk = path.join(startMenu, 'Phonect.lnk');
      const ps = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${lnk}');` +
        `$s.TargetPath='${process.execPath}';$s.Arguments='"${binJs}"';` +
        (fs.existsSync(icon) ? `$s.IconLocation='${icon}';` : '') + '$s.Save()';
      spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' });
      console.log('Phonect: Start Menu shortcut created.');
    } else if (process.platform === 'darwin') {
      const appDir = path.join(home, 'Applications', 'Phonect.app', 'Contents', 'MacOS');
      fs.mkdirSync(appDir, { recursive: true });
      const launcher = path.join(appDir, 'Phonect');
      fs.writeFileSync(launcher,
        `#!/bin/sh\nexec "${process.execPath}" "${binJs}" "$@"\n`);
      fs.chmodSync(launcher, 0o755);
      fs.writeFileSync(path.join(home, 'Applications', 'Phonect.app', 'Contents', 'Info.plist'),
        '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>' +
        '<key>CFBundleExecutable</key><string>Phonect</string>' +
        '<key>CFBundleName</key><string>Phonect</string>' +
        '<key>CFBundleIdentifier</key><string>com.phonect.app</string>' +
        '</dict></plist>\n');
      console.log('Phonect: app created in ~/Applications.');
    }
  } catch (e) {
    console.warn('Phonect: could not create app icon (' + e.message + '); run `phonect` from a terminal.');
  }
}

ensureElectron();
createLauncher();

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
