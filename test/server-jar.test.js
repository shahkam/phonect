'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  ensureServerJar, materializeFromEmbedded, isValidJarFile, MISSING_ERROR,
  preparePublishJar
} = require('../src/core/server-jar');

const realB64 = path.join(__dirname, '..', 'engine-src', 'dist', 'phonect-server.jar.b64');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'phonect-jar-'));
}

test('embedded base64 copy materializes a valid engine server jar', () => {
  const dir = tmpDir();
  const jar = materializeFromEmbedded({ destDir: dir, b64Paths: [realB64] });
  assert.ok(jar && isValidJarFile(jar));
  const expected = Buffer.from(fs.readFileSync(realB64, 'utf8').replace(/\s+/g, ''), 'base64');
  assert.ok(fs.readFileSync(jar).equals(expected));
});

test('ensureServerJar restores from embedded copy when jar is missing', async () => {
  const userDataDir = tmpDir();
  const res = await ensureServerJar({
    userDataDir, env: {}, candidates: [], b64Paths: [realB64],
    fetchImpl: async () => { throw new Error('network must not be used'); }
  });
  assert.equal(res.ok, true);
  assert.equal(res.restored, 'embedded');
  assert.ok(isValidJarFile(res.path));
});

test('stale jar from older version is refreshed from embedded copy', async () => {
  const dir = tmpDir();
  // Valid-looking old jar (PK + classes.dex) with old code that does
  // not understand socket=/tunnelForward= arguments.
  const stale = Buffer.concat([
    Buffer.from('PK\x03\x04'), Buffer.alloc(2000, 7), Buffer.from('classes.dex')
  ]);
  const stalePath = path.join(dir, 'phonect-server.jar');
  fs.writeFileSync(stalePath, stale);
  const res = await ensureServerJar({
    userDataDir: dir, env: {}, candidates: [stalePath], b64Paths: [realB64],
    fetchImpl: async () => { throw new Error('network must not be used'); }
  });
  assert.equal(res.ok, true);
  const expected = Buffer.from(fs.readFileSync(realB64, 'utf8').replace(/\s+/g, ''), 'base64');
  assert.ok(fs.readFileSync(res.path).equals(expected));
  // (Dex strings are compressed inside the jar; arg parsing itself
  // is covered by test/options.test.js.)
});

test('ensureServerJar downloads with progress when embedded copy is gone', async () => {
  const userDataDir = tmpDir();
  const b64 = fs.readFileSync(realB64);
  let progress = null;
  const fetchImpl = async () => ({
    ok: true, status: 200,
    headers: { get: () => String(b64.length) },
    body: {
      getReader: () => {
        let sent = false;
        return {
          read: async () => {
            if (sent) return { done: true };
            sent = true;
            return { done: false, value: new Uint8Array(b64) };
          }
        };
      }
    }
  });
  const res = await ensureServerJar({
    userDataDir, env: {}, candidates: [],
    b64Paths: [path.join(userDataDir, 'nope.b64')],
    fetchImpl, onProgress: (p) => { progress = p; }
  });
  assert.equal(res.ok, true);
  assert.equal(res.restored, 'download');
  assert.ok(isValidJarFile(res.path));
  assert.ok(progress && progress.received === b64.length && progress.total === b64.length);
});

test('missing jar error is actionable and never mentions a build script', () => {
  assert.match(MISSING_ERROR, /update Phonect/);
  assert.doesNotMatch(MISSING_ERROR, /build-server/);
});

test('ensureServerJar fails with clear error when restore is impossible', async () => {
  const userDataDir = tmpDir();
  const res = await ensureServerJar({
    userDataDir, env: {}, candidates: [],
    b64Paths: [path.join(userDataDir, 'nope.b64')],
    fetchImpl: async () => { throw new Error('offline'); }
  });
  assert.equal(res.ok, false);
  assert.equal(res.error, MISSING_ERROR);
});

test('preparePublishJar: stale clone jar never overwrites the new embedded copy', () => {
  // Simulates publishing 1.2.6 from a clone whose gitignored jar was
  // still the old build: old code re-embedded that stale jar over the
  // new .b64 and shipped the old server. The .b64 must win, untouched.
  const dir = tmpDir();
  const jarPath = path.join(dir, 'phonect-server.jar');
  const b64Path = `${jarPath}.b64`;
  const stale = Buffer.concat([
    Buffer.from('PK\x03\x04'), Buffer.alloc(2000, 7), Buffer.from('classes.dex')
  ]);
  fs.writeFileSync(jarPath, stale);
  fs.copyFileSync(realB64, b64Path);
  const b64Before = fs.readFileSync(b64Path);
  const res = preparePublishJar({ jarPath, b64Path });
  assert.equal(res.ok, true);
  assert.equal(res.action, 'materialized-from-b64');
  const expected = Buffer.from(b64Before.toString('utf8').replace(/\s+/g, ''), 'base64');
  assert.ok(fs.readFileSync(jarPath).equals(expected), 'jar replaced by embedded copy');
  assert.ok(fs.readFileSync(b64Path).equals(b64Before), 'embedded copy untouched');
  // Second run is a no-op.
  assert.equal(preparePublishJar({ jarPath, b64Path }).action, 'already-in-sync');
});
