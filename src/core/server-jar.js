'use strict';

// Locating / restoring the Phonect engine server jar
// (phonect-server.jar, pushed to the phone and run with app_process).
//
// The jar must work out of the box in every layout:
//   1. packaged app      -> <resources>/engine/phonect-server.jar
//                           (electron-builder extraResources)
//   2. npm / dev install -> engine-src/dist/phonect-server.jar
//   3. restored cache    -> <userData>/engine/phonect-server.jar
// If the jar itself is missing (e.g. an npm publish from a fresh clone,
// where the gitignored dist/ jar was absent), it is restored
// automatically, in order:
//   a. decoded from the embedded base64 copy shipped in the package
//      (engine-src/dist/phonect-server.jar.b64, plain text in git), then
//   b. downloaded from the project's GitHub repo (same .b64) with
//      progress reporting.
// End users are never told to run a build script.

const fs = require('node:fs');
const path = require('node:path');

const JAR_NAME = 'phonect-server.jar';
const B64_NAME = 'phonect-server.jar.b64';
const DOWNLOAD_URL =
  'https://raw.githubusercontent.com/shahkam/phonect/main/engine-src/dist/phonect-server.jar.b64';
const MISSING_ERROR =
  'A Phonect engine component is missing and could not be restored automatically. ' +
  'Check your internet connection, then update Phonect ' +
  '(npm install -g --allow-scripts=phonect,electron phonect@latest) and try again.';

function isValidJarBuffer(buf) {
  return Boolean(buf) && buf.length > 1000 &&
    buf[0] === 0x50 && buf[1] === 0x4b && // PK zip header
    buf.includes('classes.dex');
}

function isValidJarFile(file) {
  try { return isValidJarBuffer(fs.readFileSync(file)); } catch { return false; }
}

function packageRoot() {
  return path.join(__dirname, '..', '..');
}

function jarCandidates({ app, userDataDir, env = process.env, resourcesPath = process.resourcesPath } = {}) {
  const candidates = [];
  if (env.PHONECT_SERVER_JAR) candidates.push(env.PHONECT_SERVER_JAR);
  if (app && app.isPackaged && resourcesPath) {
    candidates.push(path.join(resourcesPath, 'engine', JAR_NAME));
  }
  candidates.push(path.join(packageRoot(), 'engine-src', 'dist', JAR_NAME));
  if (userDataDir) candidates.push(path.join(userDataDir, 'engine', JAR_NAME));
  return candidates;
}

function b64Candidates({ resourcesPath = process.resourcesPath } = {}) {
  const candidates = [path.join(packageRoot(), 'engine-src', 'dist', B64_NAME)];
  if (resourcesPath) candidates.push(path.join(resourcesPath, 'engine', B64_NAME));
  return candidates;
}

function findServerJar(opts = {}) {
  const candidates = opts.candidates || jarCandidates(opts);
  return candidates.find((p) => isValidJarFile(p)) || null;
}

function writeJarAtomically(dest, buf) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, dest);
  return dest;
}

function decodeB64(text) {
  const buf = Buffer.from(String(text).replace(/\s+/g, ''), 'base64');
  return isValidJarBuffer(buf) ? buf : null;
}

function embeddedJarBuffer(b64Paths) {
  for (const b64Path of b64Paths || b64Candidates()) {
    try {
      const buf = decodeB64(fs.readFileSync(b64Path, 'utf8'));
      if (buf) return buf;
    } catch { /* try next candidate */ }
  }
  return null;
}

// Materialize the jar from the embedded base64 copy. Returns the jar
// path, or null when no usable embedded copy exists. Used by the npm
// postinstall and as the first runtime fallback. An existing jar is
// only kept when it is byte-identical to the embedded copy: a stale
// jar left by an older Phonect version (valid zip, old code — e.g.
// one that does not understand socket=/tunnelForward= args) must be
// replaced, never reused.
function materializeFromEmbedded({ destDir, b64Paths } = {}) {
  const dest = path.join(destDir || path.join(packageRoot(), 'engine-src', 'dist'), JAR_NAME);
  const buf = embeddedJarBuffer(b64Paths);
  if (!buf) return isValidJarFile(dest) ? dest : null;
  try {
    if (fs.readFileSync(dest).equals(buf)) return dest;
  } catch { /* missing: write below */ }
  return writeJarAtomically(dest, buf);
}

async function downloadJar({ url = DOWNLOAD_URL, fetchImpl, onProgress, signal } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw new Error('no fetch available');
  const res = await doFetch(url, { signal, redirect: 'follow' });
  if (!res || !res.ok) throw new Error(`download failed (HTTP ${res ? res.status : 'no response'})`);
  const total = Number(res.headers && res.headers.get && res.headers.get('content-length')) || null;
  const chunks = [];
  let received = 0;
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      received += value.length;
      if (onProgress) onProgress({ received, total });
    }
  } else {
    const buf = Buffer.from(await res.arrayBuffer());
    chunks.push(buf);
    received = buf.length;
    if (onProgress) onProgress({ received, total: total || received });
  }
  const text = Buffer.concat(chunks).toString('utf8');
  const jar = decodeB64(text);
  if (!jar) throw new Error('downloaded engine component was not valid');
  return jar;
}

// Ensure a usable jar exists, restoring it automatically when missing.
// onProgress({received,total}) fires only for the download fallback.
// Resolves { ok:true, path, restored:'existing'|'embedded'|'download' }
// or { ok:false, error } with a clear, actionable message.
async function ensureServerJar(opts = {}) {
  const { app, userDataDir, log = () => {}, onProgress, signal, fetchImpl, downloadUrl } = opts;
  const existing = findServerJar(opts);
  if (existing) {
    // Refresh a stale jar (older Phonect version) from the embedded
    // copy shipped with this version; identical bytes keep the fast path.
    const embedded = embeddedJarBuffer(opts.b64Paths);
    if (embedded) {
      let current = null;
      try { current = fs.readFileSync(existing); } catch { /* unreadable */ }
      if (!current || !current.equals(embedded)) {
        try {
          writeJarAtomically(existing, embedded);
          log(`engine server jar refreshed to bundled version: ${existing}`);
          return { ok: true, path: existing, restored: 'embedded' };
        } catch (err) {
          log(`engine server jar refresh failed (${err.message}); using cache copy`);
          const cacheDir = userDataDir
            ? path.join(userDataDir, 'engine')
            : path.join(packageRoot(), 'engine-src', 'dist');
          const dest = writeJarAtomically(path.join(cacheDir, JAR_NAME), embedded);
          return { ok: true, path: dest, restored: 'embedded' };
        }
      }
    }
    return { ok: true, path: existing, restored: 'existing' };
  }
  log(`engine server jar not found; searched: ${(opts.candidates || jarCandidates(opts)).join(', ')}`);

  const cacheDir = userDataDir
    ? path.join(userDataDir, 'engine')
    : path.join(packageRoot(), 'engine-src', 'dist');

  try {
    const embedded = materializeFromEmbedded({ destDir: cacheDir, b64Paths: opts.b64Paths });
    if (embedded) {
      log(`engine server jar restored from embedded copy: ${embedded}`);
      return { ok: true, path: embedded, restored: 'embedded' };
    }
  } catch (err) {
    log(`engine server jar embedded restore failed: ${err.message}`);
  }

  try {
    log(`engine server jar missing; downloading from ${downloadUrl || DOWNLOAD_URL}`);
    const jar = await downloadJar({ url: downloadUrl, fetchImpl, onProgress, signal });
    const dest = writeJarAtomically(path.join(cacheDir, JAR_NAME), jar);
    log(`engine server jar downloaded: ${dest} (${jar.length} bytes)`);
    return { ok: true, path: dest, restored: 'download' };
  } catch (err) {
    log(`engine server jar download failed: ${err.message}`);
    return { ok: false, error: MISSING_ERROR };
  }
}

// Publish-time guard. The .b64 committed in git is the source of
// truth: a jar sitting in a maintainer clone is a gitignored binary
// that may be STALE (older than the .b64 after a pull). Re-embedding
// from that stale jar — the old behaviour — silently overwrote the
// new .b64 and shipped the old server in the tarball, which is how
// 1.2.6 still logged "ignoring non-numeric value for socket=...".
// So: when a valid .b64 exists, the jar is (re)materialized FROM it
// and the .b64 is never touched. Embedding from the jar only happens
// when there is no usable .b64 at all.
function preparePublishJar({ jarPath, b64Path } = {}) {
  const jar = jarPath || path.join(packageRoot(), 'engine-src', 'dist', JAR_NAME);
  const b64 = b64Path || `${jar}.b64`;
  let embedded = null;
  try { embedded = decodeB64(fs.readFileSync(b64, 'utf8')); } catch { /* none */ }
  if (embedded) {
    let current = null;
    try { current = fs.readFileSync(jar); } catch { /* missing */ }
    if (!current || !current.equals(embedded)) {
      writeJarAtomically(jar, embedded);
      return { ok: true, action: 'materialized-from-b64', jarPath: jar, b64Path: b64 };
    }
    return { ok: true, action: 'already-in-sync', jarPath: jar, b64Path: b64 };
  }
  if (isValidJarFile(jar)) {
    const data = fs.readFileSync(jar);
    const text = data.toString('base64').replace(/(.{76})/g, '$1\n').trimEnd() + '\n';
    fs.writeFileSync(b64, text);
    return { ok: true, action: 'embedded-from-jar', jarPath: jar, b64Path: b64 };
  }
  return { ok: false, action: 'missing', jarPath: jar, b64Path: b64 };
}

module.exports = {
  JAR_NAME, B64_NAME, DOWNLOAD_URL, MISSING_ERROR,
  isValidJarBuffer, isValidJarFile, jarCandidates, b64Candidates,
  findServerJar, materializeFromEmbedded, downloadJar, ensureServerJar,
  preparePublishJar, embeddedJarBuffer, decodeB64
};
