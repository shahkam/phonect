#!/usr/bin/env node
// npm postinstall: make sure the Electron runtime is present, fetch
// the bundled adb (Google's official Platform-Tools adb, pinned +
// checksum-verified, into vendor/platform-tools) and create the app
// launcher icon. Mirroring uses Phonect's own engine (shipped in the
// package). Downloading adb happens HERE, never at app launch, so
// first open stays instant; if the fetch cannot run, Phonect falls
// back to a system adb (PATH / Android SDK).
// Never fails the install: on error it prints how to retry.
// Opt out of the adb fetch with PHONECT_SKIP_ADB=1; it is also skipped
// in CI (workflows fetch explicitly with --strict before packaging).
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

function ensureEngineServer() {
  // Materialize the Phonect engine server jar from the embedded base64
  // copy shipped in the package, so mirroring works out of the box even
  // when the binary jar did not survive publishing/installing.
  try {
    const { materializeFromEmbedded } = require('../src/core/server-jar.js');
    const jar = materializeFromEmbedded();
    if (jar) console.log('Phonect: engine server ready.');
    else console.warn('Phonect: engine server will be restored automatically on first use.');
  } catch (e) {
    console.warn('Phonect: engine server will be restored automatically on first use. (' + e.message + ')');
  }
}

function ensureAdb() {
  if (process.env.PHONECT_SKIP_ADB === '1' || process.env.CI) {
    console.log('Phonect: skipping bundled adb download ' +
      '(PHONECT_SKIP_ADB/CI); a system adb will be used if present.');
    return false;
  }
  try {
    const result = spawnSync(process.execPath,
      [path.join(root, 'scripts', 'fetch-adb.mjs')],
      { cwd: root, stdio: 'inherit', timeout: 180000 });
    if (result.status === 0) {
      // Unsupported platform/arch also exits 0 (system-adb fallback);
      // only claim a bundle when the binary is actually there.
      const exe = process.platform === 'win32' ? 'adb.exe' : 'adb';
      return fs.existsSync(path.join(root, 'vendor', 'platform-tools', exe));
    }
    console.warn('Phonect: bundled adb could not be downloaded now; ' +
      'Phonect will use a system adb if one is installed.');
    console.warn('Retry any time with:  npm run fetch-adb');
  } catch (e) {
    console.warn('Phonect: bundled adb download skipped (' + e.message +
      '); a system adb will be used if present.');
  }
  return false;
}

ensureElectron();
ensureEngineServer();
const bundledAdb = ensureAdb();
createLauncher();
console.log('Phonect: mirroring uses the built-in Phonect engine.');
console.log(bundledAdb
  ? 'Phonect: adb is bundled - no separate Platform-Tools install needed.'
  : 'Phonect: using system adb if installed (Android SDK Platform-Tools on your PATH).');
process.exit(0);
