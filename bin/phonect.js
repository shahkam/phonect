#!/usr/bin/env node
'use strict';

// Phonect CLI launcher — installed as the `phonect` command by npm
// (`npm install -g phonect` / `npx phonect`). Starts the Electron app;
// the mirroring engine (scrcpy + adb) is fetched by postinstall, or on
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
                       Download the mirroring engine (scrcpy + adb)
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

function startApp(extraArgs) {
  const electron = electronBinary();
  if (!electron) {
    console.error('Electron runtime not found. Reinstall Phonect: npm install -g phonect');
    process.exit(1);
  }
  const engineBin = path.join(root, 'engine',
    process.platform === 'win32' ? 'scrcpy.exe' : 'scrcpy');
  if (!fs.existsSync(engineBin)) {
    console.error('Mirroring engine is not downloaded yet. Fetching it now...');
    const script = path.join(root, 'scripts', 'fetch-engine.mjs');
    const fetchChild = spawn(process.execPath, [script], { stdio: 'inherit' });
    fetchChild.on('exit', (code) => {
      if (code !== 0) {
        console.error('Engine download failed. Check your connection and run: phonect --fetch-engine');
        process.exit(1);
      }
      startApp(extraArgs);
    });
    return;
  }
  const launchArgs = [root, ...extraArgs];
  // Electron refuses to run as root without --no-sandbox (containers/CI).
  if (typeof process.getuid === 'function' && process.getuid() === 0 &&
      !launchArgs.includes('--no-sandbox')) {
    launchArgs.push('--no-sandbox');
  }
  const child = spawn(electron, launchArgs, { stdio: 'inherit' });
  child.on('error', (err) => {
    console.error(`Could not start Phonect: ${err.message}`);
    process.exit(1);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('exit', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

if (args.includes('--help') || args.includes('-h')) printHelp();
else if (args.includes('--version') || args.includes('-v')) console.log(pkg.version);
else if (args.includes('--fetch-engine')) fetchEngine();
else startApp(args);
