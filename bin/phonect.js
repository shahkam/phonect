#!/usr/bin/env node
'use strict';

// Phonect CLI launcher — installed as the `phonect` command by npm
// (`npm install -g phonect` / `npx phonect`). Starts the Electron app;
// the Phonect mirroring engine is fetched by postinstall, or on
// demand with `phonect --fetch-engine`.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const args = process.argv.slice(2);

function printHelp() {
  console.log(`Phonect ${pkg.version} — mirror and control your Android phone

Usage:
  phonect              Start the Phonect app
  phonect --help       Show this help
  phonect --version    Show the Phonect version
  phonect --fetch-engine
                       Download the Phonect mirroring engine
                       into the installed package

Install:
  npm install -g phonect   then run: phonect
  npx phonect              run without installing

On the phone, enable Developer options -> USB debugging, plug it in
(or connect over Wi-Fi from the app) and press "Start mirroring".`);
}

function fetchEngine() {
  const script = path.join(root, 'scripts', 'fetch-engine.mjs');
  const child = spawn(process.execPath, [script], { stdio: 'inherit' });
  child.on('error', (err) => {
    console.error(`Could not fetch the mirroring engine: ${err.message}`);
    process.exit(1);
  });
  child.on('exit', (code) => process.exit(code ?? 1));
}

function electronBinary() {
  try {
    // The electron package exports the path to its binary.
    const fromPackage = require('electron');
    if (typeof fromPackage === 'string' && fs.existsSync(fromPackage)) return fromPackage;
  } catch { /* fall through to the .bin shim */ }
  const shim = path.join(root, 'node_modules', '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron');
  return fs.existsSync(shim) ? shim : null;
}

function startApp(extraArgs, { sandboxRetried = false, electronRepaired = false } = {}) {
  const electron = electronBinary();
  if (!electron) {
    // electron is an optionalDependency for npm installs (electron-builder
    // forbids it in dependencies); if its download failed during install,
    // repair it once here instead of dying.
    if (!electronRepaired && process.env.PHONECT_ENSURING_ELECTRON !== '1') {
      const version = (pkg.optionalDependencies && pkg.optionalDependencies.electron) || '33.4.11';
      console.error(`Electron runtime not found. Installing electron@${version}...`);
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const { spawnSync } = require('node:child_process');
      const result = spawnSync(npm,
        ['install', '--no-save', '--no-package-lock', `electron@${version}`],
        { cwd: root, stdio: 'inherit', env: { ...process.env, PHONECT_ENSURING_ELECTRON: '1' } });
      if (result.status === 0 && electronBinary()) {
        startApp(extraArgs, { sandboxRetried, electronRepaired: true });
        return;
      }
    }
    console.error('Electron runtime not found. Reinstall Phonect: npm install -g phonect');
    process.exit(1);
  }
  const engineBin = path.join(root, 'engine',
    process.platform === 'win32' ? 'phonect-engine.exe' : 'phonect-engine');
  if (!fs.existsSync(engineBin)) {
    console.error('Mirroring engine is not downloaded yet. Fetching it now...');
    const script = path.join(root, 'scripts', 'fetch-engine.mjs');
    const fetchChild = spawn(process.execPath, [script], { stdio: 'inherit' });
    fetchChild.on('exit', (code) => {
      if (code !== 0) {
        console.error('Engine download failed. Check your connection and run: phonect --fetch-engine');
        process.exit(1);
      }
      startApp(extraArgs, { sandboxRetried, electronRepaired });
    });
    return;
  }
  const launchArgs = [root, ...extraArgs];
  // Electron refuses to run as root without --no-sandbox (containers/CI).
  if (typeof process.getuid === 'function' && process.getuid() === 0 &&
      !launchArgs.includes('--no-sandbox')) {
    launchArgs.push('--no-sandbox');
  }
  const startedAt = Date.now();
  const child = spawn(electron, launchArgs, { stdio: 'inherit' });
  child.on('error', (err) => {
    console.error(`Could not start Phonect: ${err.message}`);
    process.exit(1);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('exit', (code, signal) => {
    // Linux sandbox/GPU start-up crash (e.g. Ubuntu AppArmor blocking
    // user namespaces): Electron aborts with SIGTRAP/SIGABRT before any
    // window appears. Retry once without the sandbox and GPU accel.
    const crashedAtStart = process.platform === 'linux' && !sandboxRetried &&
      (signal === 'SIGTRAP' || signal === 'SIGABRT') &&
      Date.now() - startedAt < 20000 &&
      !launchArgs.includes('--no-sandbox');
    if (crashedAtStart) {
      console.error('Phonect crashed during start-up (likely the Electron sandbox ' +
        'on this system). Retrying with --no-sandbox --disable-gpu...');
      startApp([...extraArgs, '--no-sandbox', '--disable-gpu'], { sandboxRetried: true, electronRepaired });
      return;
    }
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

if (args.includes('--help') || args.includes('-h')) printHelp();
else if (args.includes('--version') || args.includes('-v')) console.log(pkg.version);
else if (args.includes('--fetch-engine')) fetchEngine();
else startApp(args);
