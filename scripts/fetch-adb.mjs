#!/usr/bin/env node
// Fetch Google's official Android SDK Platform-Tools archive and
// install ONLY adb (+ required libraries + NOTICE/source.properties)
// into vendor/platform-tools, for the npm layout and for
// electron-builder extraResources (packaged as resources/platform-tools).
//
// - Pinned version + size + SHA-1 (official repository XML) + SHA-256
//   live in src/core/adb-bundle.js; all are verified before extraction.
// - No dependencies: download via node:https, extraction via a minimal
//   allowlist-only zip reader (node:zlib) that rejects absolute paths,
//   ".." traversal, symlinks, unsupported compression and CRC errors.
//   (No reliance on system tar/unzip/PowerShell being present.)
// - Idempotent: a matching vendor install is reused instantly, which
//   keeps npm postinstall fast. `--force` re-downloads.
// - Unsupported platform/arch (e.g. linux/arm64, win32/arm64 — Google
//   publishes no archive): warns and exits 0 so installs still succeed
//   with a system adb, unless `--strict` (CI/release) asks to fail.
// - This script is the ONLY place adb is downloaded. The app runtime
//   never downloads, so first launch stays instant.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const {
  PLATFORM_TOOLS_VERSION,
  PLATFORM_TOOLS_REPOSITORY_XML,
  downloadFor,
  adbExeName,
  vendorDir
} = require('../src/core/adb-bundle.js');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_NAME = 'phonect-adb.json';

// ---------------------------------------------------------------- zip ---

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

export function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Parse a zip buffer's central directory.
 * Returns [{ name, method, crc, compressedSize, size, localOffset,
 *            externalAttrs }]. Throws on anything malformed / zip64.
 */
export function parseZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('zip: file too small');
  // End Of Central Directory record: scan back over the max comment.
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip: end of central directory not found');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('zip: zip64 archives are not supported');
  }
  if (cdOffset + cdSize > buf.length) throw new Error('zip: central directory out of bounds');

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('zip: malformed central directory entry');
    }
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const size = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localOffset = buf.readUInt32LE(pos + 42);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('zip: zip64 entries are not supported');
    }
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    entries.push({ name, method, crc, compressedSize, size, localOffset, externalAttrs });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readEntryData(buf, entry) {
  const pos = entry.localOffset;
  if (pos + 30 > buf.length || buf.readUInt32LE(pos) !== 0x04034b50) {
    throw new Error(`zip: malformed local header for ${entry.name}`);
  }
  const nameLen = buf.readUInt16LE(pos + 26);
  const extraLen = buf.readUInt16LE(pos + 28);
  const start = pos + 30 + nameLen + extraLen;
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new Error(`zip: entry out of bounds: ${entry.name}`);
  const compressed = buf.subarray(start, end);
  let data;
  if (entry.method === 0) data = Buffer.from(compressed);
  else if (entry.method === 8) data = zlib.inflateRawSync(compressed);
  else throw new Error(`zip: unsupported compression method ${entry.method} for ${entry.name}`);
  if (data.length !== entry.size) {
    throw new Error(`zip: size mismatch for ${entry.name} (${data.length} != ${entry.size})`);
  }
  if (crc32(data) !== entry.crc) throw new Error(`zip: CRC mismatch for ${entry.name}`);
  return data;
}

/**
 * Extract ONLY the allowlisted entries into destDir, stripping the
 * leading `platform-tools/` prefix. Rejects traversal, absolute paths,
 * symlinks and missing required entries. Returns written relative paths.
 */
export function extractEntries(buf, allowedEntries, destDir) {
  const byName = new Map(parseZipEntries(buf).map((e) => [e.name, e]));
  const written = [];
  for (const allowed of allowedEntries) {
    const entry = byName.get(allowed);
    if (!entry) throw new Error(`zip: required entry missing: ${allowed}`);
    const rel = allowed.replace(/^platform-tools\//, '');
    if (!rel || rel.startsWith('/') || rel.split('/').includes('..') ||
        /^[a-zA-Z]:/.test(rel) || rel.includes('\\')) {
      throw new Error(`zip: unsafe entry path: ${allowed}`);
    }
    const mode = entry.externalAttrs >>> 16;
    if ((mode & 0o170000) === 0o120000) {
      throw new Error(`zip: refusing symlink entry: ${allowed}`);
    }
    const dest = path.join(destDir, ...rel.split('/'));
    if (!dest.startsWith(path.resolve(destDir) + path.sep)) {
      throw new Error(`zip: entry escapes destination: ${allowed}`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, readEntryData(buf, entry));
    written.push(rel);
  }
  return written;
}

// ------------------------------------------------------------ download ---

export function verifyChecksums(buf, descriptor) {
  if (buf.length !== descriptor.size) {
    throw new Error(
      `size mismatch for ${descriptor.fileName}: got ${buf.length}, pinned ${descriptor.size}`);
  }
  const sha1 = crypto.createHash('sha1').update(buf).digest('hex');
  if (sha1 !== descriptor.sha1) {
    throw new Error(`SHA-1 mismatch for ${descriptor.fileName}: got ${sha1}, pinned ${descriptor.sha1}`);
  }
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha256 !== descriptor.sha256) {
    throw new Error(
      `SHA-256 mismatch for ${descriptor.fileName}: got ${sha256}, pinned ${descriptor.sha256}`);
  }
  return { sha1, sha256 };
}

function download(url, { onProgress, redirects = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'user-agent': 'phonect-fetch-adb' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects >= 5) return reject(new Error(`too many redirects downloading ${url}`));
        return resolve(download(new URL(res.headers.location, url).href,
          { onProgress, redirects: redirects + 1 }));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`download failed: HTTP ${res.statusCode} for ${url}`));
      }
      const total = Number(res.headers['content-length']) || 0;
      const chunks = [];
      let received = 0;
      res.on('data', (chunk) => {
        chunks.push(chunk);
        received += chunk.length;
        if (onProgress) onProgress(received, total);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.setTimeout(120000, () => req.destroy(new Error(`download timed out: ${url}`)));
    req.on('error', reject);
  });
}

// -------------------------------------------------------------- install ---

export function isUpToDate(destDir, descriptor) {
  const adb = path.join(destDir, adbExeName(descriptor.platform));
  if (!fs.existsSync(adb) || !fs.existsSync(path.join(destDir, 'NOTICE.txt'))) return false;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(destDir, MANIFEST_NAME), 'utf8'));
    if (manifest.version === descriptor.version &&
        manifest.sha256 === descriptor.sha256 &&
        manifest.platform === descriptor.platform) return true;
  } catch { /* fall through to source.properties check */ }
  try {
    const props = fs.readFileSync(path.join(destDir, 'source.properties'), 'utf8');
    return new RegExp(`^Pkg\\.Revision=${descriptor.version.replace(/\./g, '\\.')}\\s*$`, 'm')
      .test(props);
  } catch {
    return false;
  }
}

function licenseText(descriptor) {
  return [
    'Android SDK Platform-Tools (adb)',
    `Version: ${descriptor.version}`,
    '',
    'Copyright (C) The Android Open Source Project and other contributors.',
    'Licensed under the Apache License, Version 2.0. The full license and',
    'third-party notices for this binary are in NOTICE.txt in this',
    'directory, exactly as shipped in Google\'s official archive.',
    '',
    `Source archive: ${descriptor.url}`,
    `Repository index: ${PLATFORM_TOOLS_REPOSITORY_XML}`,
    `Archive size: ${descriptor.size} bytes`,
    `Archive SHA-1 (official repository index): ${descriptor.sha1}`,
    `Archive SHA-256: ${descriptor.sha256}`,
    '',
    'Only adb and the libraries it requires are redistributed with',
    'Phonect; see THIRD_PARTY_NOTICES.md in the Phonect package.',
    'Android is a trademark of Google LLC. Phonect is not affiliated',
    'with or endorsed by Google.',
    ''
  ].join('\n');
}

function installAtomically(stagingDir, destDir) {
  const backupDir = `${destDir}.old-${process.pid}`;
  fs.rmSync(backupDir, { recursive: true, force: true });
  const hadDest = fs.existsSync(destDir);
  if (hadDest) fs.renameSync(destDir, backupDir);
  try {
    fs.renameSync(stagingDir, destDir);
  } catch (err) {
    if (hadDest) fs.renameSync(backupDir, destDir); // restore
    throw err;
  }
  fs.rmSync(backupDir, { recursive: true, force: true });
}

export async function fetchAdb({
  platform = process.platform,
  arch = process.arch,
  destDir = vendorDir(root),
  force = false,
  strict = false,
  verifyVersion = true,
  log = console.log,
  warn = console.warn
} = {}) {
  const descriptor = downloadFor(platform, arch);
  if (!descriptor) {
    const message =
      `Phonect: Google publishes no Platform-Tools archive for ${platform}/${arch}; ` +
      'no bundled adb (a system adb on PATH / in an Android SDK will be used).';
    if (strict) throw new Error(message);
    warn(message);
    return { ok: false, unsupported: true, platform, arch };
  }

  if (!force && isUpToDate(destDir, descriptor)) {
    log(`Phonect: bundled adb ${descriptor.version} already present ` +
        `(${path.join(destDir, adbExeName(platform))}).`);
    return { ok: true, cached: true, descriptor, destDir };
  }

  log(`Phonect: downloading Android SDK Platform-Tools ${descriptor.version} ` +
      `for ${platform}/${arch} (${descriptor.archNote})`);
  log(`  ${descriptor.url}`);
  let lastPercent = -1;
  const onProgress = (received, total) => {
    if (!total) return;
    const percent = Math.floor((received / total) * 100);
    if (percent >= lastPercent + 10 || percent === 100) {
      lastPercent = percent;
      log(`  ${(received / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB (${percent}%)`);
    }
  };
  let buf;
  try {
    buf = await download(descriptor.url, { onProgress });
  } catch (firstError) {
    warn(`Phonect: download failed (${firstError.message}); retrying once...`);
    buf = await download(descriptor.url, { onProgress });
  }
  const { sha256 } = verifyChecksums(buf, descriptor);
  log(`Phonect: checksum verified (SHA-256 ${sha256}).`);

  const stagingDir = `${destDir}.tmp-${process.pid}`;
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });
  try {
    const written = extractEntries(buf, descriptor.entries, stagingDir);
    fs.writeFileSync(path.join(stagingDir, 'LICENSE.txt'), licenseText(descriptor));
    fs.writeFileSync(path.join(stagingDir, MANIFEST_NAME), JSON.stringify({
      name: 'Android SDK Platform-Tools (adb)',
      version: descriptor.version,
      platform: descriptor.platform,
      arch: descriptor.arch,
      archNote: descriptor.archNote,
      source: descriptor.url,
      repositoryIndex: PLATFORM_TOOLS_REPOSITORY_XML,
      size: descriptor.size,
      sha1: descriptor.sha1,
      sha256: descriptor.sha256,
      files: [...written, 'LICENSE.txt', MANIFEST_NAME]
    }, null, 2) + '\n');
    if (platform !== 'win32') {
      fs.chmodSync(path.join(stagingDir, 'adb'), 0o755);
    }
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    installAtomically(stagingDir, destDir);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }

  const adbPath = path.join(destDir, adbExeName(platform));
  if (verifyVersion && platform === process.platform) {
    const result = spawnSync(adbPath, ['version'],
      { encoding: 'utf8', timeout: 15000, windowsHide: true });
    const output = `${result.stdout || ''}${result.stderr || ''}`;
    if (result.status !== 0 || !output.includes(descriptor.version)) {
      throw new Error(
        `bundled adb failed its version check (${adbPath}): ` +
        (output.trim() || (result.error && result.error.message) || `exit ${result.status}`));
    }
    log(`Phonect: bundled adb ready: ${output.split('\n').slice(0, 2).join(' / ')}`);
  } else {
    log(`Phonect: bundled adb installed at ${adbPath} (version check skipped: cross-platform fetch).`);
  }
  return { ok: true, cached: false, descriptor, destDir, adbPath };
}

// ------------------------------------------------------------------ CLI ---

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--force') opts.force = true;
    else if (arg === '--strict') opts.strict = true;
    else if (arg === '--no-verify-version') opts.verifyVersion = false;
    else if (arg === '--platform') opts.platform = argv[++i];
    else if (arg === '--arch') opts.arch = argv[++i];
    else if (arg === '--dest') opts.destDir = path.resolve(argv[++i]);
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return opts;
}

const isMain = process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`fetch-adb: ${err.message}`);
    process.exit(2);
  }
  if (opts.help) {
    console.log(
      `Usage: node scripts/fetch-adb.mjs [--force] [--strict] ` +
      `[--platform win32|darwin|linux] [--arch x64|arm64] [--dest DIR] ` +
      `[--no-verify-version]\n` +
      `Downloads pinned Platform-Tools ${PLATFORM_TOOLS_VERSION} adb into vendor/platform-tools.`);
    process.exit(0);
  }
  fetchAdb(opts).catch((err) => {
    console.error(`Phonect: could not fetch bundled adb: ${err.message}`);
    console.error('Phonect will fall back to a system adb (PATH / Android SDK). ' +
      'Retry with: npm run fetch-adb');
    process.exit(1);
  });
}
