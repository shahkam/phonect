#!/usr/bin/env node
'use strict';

// Phonect CLI launcher — installed as the `phonect` command by npm
// (`npm install -g phonect` / `npx phonect`). Starts the Electron app.
// Mirroring uses Phonect's own proprietary engine; the phone link
// uses your system adb (Android SDK Platform-Tools).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const { proactiveNoSandbox } = require(path.join(root, 'src', 'core', 'launch'));

// Fast open is a hard rule: this launcher never downloads or checks
// anything before spawning Electron. The only pre-spawn work is a few
// local stat/read probes (microseconds) so a system where Chromium's
// sandbox cannot work gets --no-sandbox on the FIRST launch instead
// of crash-then-retry.
function readSysctl(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return null; }
}
function noSandboxMarker() {
  const cache = process.env.XDG_CACHE_HOME ||
    path.join(process.env.HOME || root, '.cache');
  return path.join(cache, 'phonect', 'no-sandbox');
}
function sandboxProbes(electron) {
  let chromeSandboxSuid = false;
  try {
    const helper = path.join(path.dirname(electron), 'chrome-sandbox');
    const st = fs.statSync(helper);
    chromeSandboxSuid = st.uid === 0 && (st.mode & 0o4000) !== 0;
  } catch { /* no helper beside the binary */ }
  return {
    apparmorRestrictUserns: readSysctl('/proc/sys/kernel/apparmor_restrict_unprivileged_userns'),
    unprivilegedUsernsClone: readSysctl('/proc/sys/kernel/unprivileged_userns_clone'),
    maxUserNamespaces: readSysctl('/proc/sys/user/max_user_namespaces'),
    chromeSandboxSuid,
    rememberedNoSandbox: fs.existsSync(noSandboxMarker())
  };
}
function rememberNoSandbox() {
  try {
    fs.mkdirSync(path.dirname(noSandboxMarker()), { recursive: true });
    fs.writeFileSync(noSandboxMarker(), 'sandbox unavailable on this system\n');
  } catch { /* best effort */ }
}
const pkg = require(path.join(root, 'package.json'));
const args = process.argv.slice(2);

function printHelp() {
  console.log(`Phonect ${pkg.version} — mirror and control your Android phone

Usage:
  phonect              Start the Phonect app
  phonect --help       Show this help
  phonect --version    Show the Phonect version

Install:
  npm install -g phonect   then run: phonect
  npx phonect              run without installing

Requires adb (Android SDK Platform-Tools) on your PATH.
On the phone, enable Developer options -> USB debugging, plug it in
(or connect over Wi-Fi from the app) and press "Start mirroring".`);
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
      // One-time repair of a broken install (postinstall normally
      // guarantees Electron). Async with visible progress — never a
      // silent multi-minute block that looks like "not opening".
      console.error(`Electron runtime missing — downloading electron@${version} (one-time repair)...`);
      const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const repair = spawn(npm,
        ['install', '--no-save', '--no-package-lock', '--progress=true', `electron@${version}`],
        { cwd: root, stdio: 'inherit', env: { ...process.env, PHONECT_ENSURING_ELECTRON: '1' } });
      repair.on('exit', (code) => {
        if (code === 0 && electronBinary()) {
          startApp(extraArgs, { sandboxRetried, electronRepaired: true });
        } else {
          console.error('Electron runtime not found. Reinstall Phonect: npm install -g phonect');
          process.exit(1);
        }
      });
      return;
    }
    console.error('Electron runtime not found. Reinstall Phonect: npm install -g phonect');
    process.exit(1);
  }
  const launchArgs = [root, ...extraArgs];
  // Proactive: root / AppImage / Ubuntu AppArmor userns restriction /
  // no SUID helper / remembered from a previous crash -> pass
  // --no-sandbox immediately so the first launch opens, no crash-retry.
  if (!launchArgs.includes('--no-sandbox') && proactiveNoSandbox({
    platform: process.platform,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    env: process.env,
    probes: process.platform === 'linux' ? sandboxProbes(electron) : {}
  })) {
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
      rememberNoSandbox(); // next launch skips the crash entirely
      startApp([...extraArgs, '--no-sandbox', '--disable-gpu'], { sandboxRetried: true, electronRepaired });
      return;
    }
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

if (args.includes('--help') || args.includes('-h')) printHelp();
else if (args.includes('--version') || args.includes('-v')) console.log(pkg.version);
else startApp(args);
