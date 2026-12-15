'use strict';

// In-app self-update: runs the npm global install itself so the user
// never needs a terminal. Progress is estimated from npm's own log
// lines (npm shows no percentage bar when not attached to a TTY), and
// the last npm line is surfaced verbatim as the detail text.

const { spawn } = require('node:child_process');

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
  onProgress = () => {}, onLine = () => {}, onChild = () => {}, env = process.env } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(npmCommand(platform), UPDATE_ARGS, {
        env: { ...env, npm_config_progress: 'false', npm_config_loglevel: 'info' },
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

module.exports = { UPDATE_ARGS, UPDATE_COMMAND, npmCommand, parseNpmProgress, friendlyUpdateError, runSelfUpdate };
