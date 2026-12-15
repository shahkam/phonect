'use strict';

// In-app self-update: runs the npm global install itself so the user
// never needs a terminal. Progress is estimated from npm's own log
// lines (npm shows no percentage bar when not attached to a TTY), and
// the last npm line is surfaced verbatim as the detail text.

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const UPDATE_ARGS = [
  'install', '-g',
  '--allow-scripts=phonect,electron',
  '--no-fund', '--no-audit',
  'phonect@latest'
];
const UPDATE_COMMAND = `npm ${UPDATE_ARGS.join(' ')}`;

function npmCommand(platform = process.platform) {
  return platform === 'win32' ? 'npm.cmd' : 'npm';
}

function pathApi(platform) { return platform === 'win32' ? path.win32 : path.posix; }
function envValue(env, names) {
  for (const name of names) if (env && env[name]) return env[name];
  // Windows env keys are case-insensitive; GUI launches may carry "Path".
  const keys = Object.keys(env || {});
  for (const name of names) {
    const key = keys.find((k) => k.toLowerCase() === name.toLowerCase());
    if (key && env[key]) return env[key];
  }
  return '';
}
function isExecutableFile(file, fsImpl, platform) {
  try {
    if (!fsImpl.existsSync(file)) return false;
    if (fsImpl.statSync && !fsImpl.statSync(file).isFile()) return false;
    if (platform !== 'win32' && fsImpl.accessSync) fsImpl.accessSync(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}
function versionKey(name) {
  return String(name).replace(/^v/, '').split(/[^0-9]+/).filter(Boolean).map(Number);
}
function compareVersionDesc(a, b) {
  const av = versionKey(a); const bv = versionKey(b);
  for (let i = 0; i < Math.max(av.length, bv.length); i += 1) {
    if ((bv[i] || 0) !== (av[i] || 0)) return (bv[i] || 0) - (av[i] || 0);
  }
  return String(b).localeCompare(String(a));
}
function versionedCandidates(baseDir, suffixParts, npmName, fsImpl, P) {
  let entries = [];
  try { entries = fsImpl.readdirSync(baseDir); } catch { return []; }
  return entries.map((e) => (typeof e === 'string' ? e : e && e.name)).filter(Boolean)
    .sort(compareVersionDesc)
    .map((version) => P.join(baseDir, version, ...suffixParts, npmName));
}

// GUI launches (desktop icon / Finder / Start menu) often inherit a
// minimal PATH without nvm/volta/fnm shims, so a bare `npm` spawn fails
// with ENOENT even though Node is installed. Resolve an absolute npm.
function resolveNpmCommand({ platform = process.platform, env = process.env,
  execPath = process.execPath, homeDir = os.homedir(), fsImpl = fs } = {}) {
  const P = pathApi(platform);
  const win = platform === 'win32';
  const names = win ? ['npm.cmd', 'npm.exe', 'npm.bat'] : ['npm'];
  const candidates = [];
  const add = (file) => { if (file && !candidates.includes(file)) candidates.push(file); };
  const addDir = (dir) => { if (dir) for (const n of names) add(P.join(dir, n)); };

  // 1. Explicit env override (file or containing directory).
  for (const raw of [envValue(env, ['PHONECT_NPM']), envValue(env, ['NPM_EXECPATH', 'npm_execpath'])]) {
    if (!raw) continue;
    // npm_execpath points at npm-cli.js; its sibling shim is what we spawn.
    if (/npm-cli\.js$/i.test(raw)) addDir(P.dirname(P.dirname(P.dirname(raw))));
    add(raw); addDir(raw);
  }
  // 2. PATH as inherited.
  const delimiter = win ? ';' : ':';
  for (const dir of envValue(env, ['PATH']).split(delimiter)) if (dir) addDir(dir.replace(/^"|"$/g, ''));
  // 3. Beside the running binary (node installs ship npm alongside).
  if (execPath) addDir(P.dirname(execPath));
  const home = homeDir || envValue(env, win ? ['USERPROFILE', 'HOME'] : ['HOME']);
  if (win) {
    const appData = envValue(env, ['APPDATA']) || (home && P.join(home, 'AppData', 'Roaming'));
    const localAppData = envValue(env, ['LOCALAPPDATA']) || (home && P.join(home, 'AppData', 'Local'));
    addDir(P.join(envValue(env, ['ProgramFiles']) || 'C:\\Program Files', 'nodejs'));
    addDir(P.join(envValue(env, ['ProgramFiles(x86)']) || 'C:\\Program Files (x86)', 'nodejs'));
    if (appData) addDir(P.join(appData, 'npm'));
    if (localAppData) {
      addDir(P.join(localAppData, 'Programs', 'nodejs'));
      addDir(P.join(localAppData, 'Volta', 'bin'));
    }
    if (envValue(env, ['VOLTA_HOME'])) addDir(P.join(envValue(env, ['VOLTA_HOME']), 'bin'));
    if (envValue(env, ['NVM_SYMLINK'])) addDir(envValue(env, ['NVM_SYMLINK']));
    if (envValue(env, ['NVM_HOME'])) addDir(envValue(env, ['NVM_HOME']));
    if (appData) for (const c of versionedCandidates(P.join(appData, 'nvm'), [], names[0], fsImpl, P)) add(c);
    if (appData) for (const c of versionedCandidates(P.join(appData, 'fnm', 'node-versions'), ['installation'], names[0], fsImpl, P)) add(c);
  } else if (home) {
    const nvmDir = envValue(env, ['NVM_DIR']) || P.join(home, '.nvm');
    for (const c of versionedCandidates(P.join(nvmDir, 'versions', 'node'), ['bin'], 'npm', fsImpl, P)) add(c);
    addDir(P.join(envValue(env, ['VOLTA_HOME']) || P.join(home, '.volta'), 'bin'));
    const fnmBases = [envValue(env, ['FNM_DIR']), P.join(home, '.local', 'share', 'fnm'),
      P.join(home, '.fnm'), P.join(home, 'Library', 'Application Support', 'fnm')].filter(Boolean);
    for (const base of fnmBases) {
      for (const c of versionedCandidates(P.join(base, 'node-versions'), ['installation', 'bin'], 'npm', fsImpl, P)) add(c);
    }
    addDir('/usr/local/bin');
    addDir('/opt/homebrew/bin');
    addDir('/usr/bin');
  }
  for (const candidate of candidates) {
    if (isExecutableFile(candidate, fsImpl, platform)) return candidate;
  }
  return npmCommand(platform);
}

// npm's shim is `#!/usr/bin/env node`, so the child PATH must contain
// the node bin dir even when the GUI PATH did not.
function buildUpdateEnv({ env = process.env, platform = process.platform,
  npmPath = '', execPath = process.execPath } = {}) {
  const P = pathApi(platform);
  const delimiter = platform === 'win32' ? ';' : ':';
  const dirs = [];
  const addDir = (dir) => { if (dir && dir !== '.' && !dirs.includes(dir)) dirs.push(dir); };
  if (npmPath && P.dirname(npmPath) !== '.') addDir(P.dirname(npmPath));
  if (execPath) addDir(P.dirname(execPath));
  for (const dir of envValue(env, ['PATH']).split(delimiter)) addDir(dir);
  const out = { ...env, npm_config_progress: 'false', npm_config_loglevel: 'info' };
  const pathKey = Object.keys(out).find((k) => k.toLowerCase() === 'path') || 'PATH';
  out[pathKey] = dirs.join(delimiter);
  return out;
}

// Map an npm log line to an estimated completion percent (null = no
// signal). Estimates only move forward; the caller keeps the maximum.
function parseNpmProgress(line) {
  const s = String(line || '');
  if (/added \d+ packages?|changed \d+ packages?|removed \d+ packages?|up to date/.test(s)) return 96;
  if (/postinstall|run phonect@|app icon created|engine server ready/.test(s)) return 88;
  if (/sill reify|reify:|idealTree buildDeps|placeDep/.test(s)) return 62;
  if (/http fetch GET 200 .*\.tgz|tarball/.test(s)) return 45;
  if (/http fetch GET/.test(s)) return 25;
  if (/sill idealTree|loadTrees|currentTree/.test(s)) return 12;
  return null;
}

function friendlyUpdateError(output, code) {
  const tail = String(output || '');
  if (/EACCES|permission denied|EPERM/i.test(tail)) {
    return 'Update failed: no permission to write to the global npm folder. ' +
      'Fix the npm prefix permissions (or run the update once with sudo), then try again. Details are in the log.';
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|network|fetch failed/i.test(tail)) {
    return 'Update failed: could not reach the npm registry. Check your internet connection and try again.';
  }
  if (/npm.*not found|ENOENT/i.test(tail)) {
    return 'Update failed: npm was not found on this system. Install Node.js (which includes npm), then try again.';
  }
  return `Update failed (exit code ${code == null ? 'unknown' : code}). Details are in the log.`;
}

// Runs the update. onProgress({percent, detail}) with monotonic percent,
// onLine(line) for every npm output line, onChild(child) so the caller
// can wire cancellation. Resolves {ok, code, output} — never rejects.
function runSelfUpdate({ spawnImpl = spawn, platform = process.platform,
  onProgress = () => {}, onLine = () => {}, onChild = () => {}, env = process.env,
  execPath = process.execPath, homeDir = os.homedir(), fsImpl = fs } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      const npmPath = resolveNpmCommand({ platform, env, execPath, homeDir, fsImpl });
      child = spawnImpl(npmPath, UPDATE_ARGS, {
        env: buildUpdateEnv({ env, platform, npmPath, execPath }),
        // .cmd shims on Windows need a shell; args are fixed constants.
        shell: platform === 'win32',
        windowsHide: true
      });
    } catch (err) {
      resolve({ ok: false, code: null, output: String(err && err.message || err) });
      return;
    }
    onChild(child);
    let output = '';
    let percent = 5;
    onProgress({ percent, detail: 'Contacting npm registry…' });
    const handle = (chunk) => {
      const text = chunk.toString();
      output = (output + text).slice(-20000);
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        onLine(line);
        const est = parseNpmProgress(line);
        if (est != null && est > percent) percent = est;
        onProgress({ percent, detail: line.slice(0, 140) });
      }
    };
    if (child.stdout) child.stdout.on('data', handle);
    if (child.stderr) child.stderr.on('data', handle);
    child.on('error', (err) => {
      output += `\n${err.message}`;
      resolve({ ok: false, code: null, output });
    });
    child.on('close', (code) => {
      if (code === 0) onProgress({ percent: 100, detail: 'Update installed.' });
      resolve({ ok: code === 0, code, output });
    });
  });
}

module.exports = { UPDATE_ARGS, UPDATE_COMMAND, npmCommand, resolveNpmCommand, buildUpdateEnv, parseNpmProgress, friendlyUpdateError, runSelfUpdate };
