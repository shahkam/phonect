#!/usr/bin/env node
// Download the Phonect mirroring engine (+ adb) for the current platform
// into ./engine so packaged builds work out of the box.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const engineDir = path.join(root, 'engine');
const tmpDir = path.join(root, '.engine-tmp');

const platform = process.platform; // win32 | darwin | linux
const arch = process.env.PHONECT_TARGET_ARCH || process.arch; // x64 | arm64

function assetPattern() {
  if (platform === 'win32') return /scrcpy-win64-v[\d.]+\.zip$/;
  if (platform === 'darwin') return new RegExp(`scrcpy-macos-${arch === 'arm64' ? 'aarch64' : 'x86_64'}-v[\\d.]+\\.tar\\.gz$`);
  return /scrcpy-linux-x86_64-v[\d.]+\.tar\.gz$/;
}

async function download(url, dest) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': 'Phonect-build' }, redirect: 'follow' });
      if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
      fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
      return;
    } catch (err) {
      lastError = err;
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
  throw lastError;
}

async function verifyChecksum(release, asset, file) {
  const sums = (release.assets || []).find((a) => /sha256sums/i.test(a.name));
  if (!sums) { console.log('No checksum file in engine release; skipping verification.'); return; }
  const res = await fetch(sums.browser_download_url, { headers: { 'user-agent': 'Phonect-build' } });
  if (!res.ok) throw new Error(`Checksum download failed (${res.status})`);
  const line = (await res.text()).split(/\r?\n/).find((l) => l.includes(asset.name));
  if (!line) { console.log(`No checksum entry for ${asset.name}; skipping verification.`); return; }
  const expected = line.trim().split(/\s+/)[0].toLowerCase();
  const actual = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (actual !== expected) throw new Error(`Checksum mismatch for ${asset.name}`);
  console.log(`Checksum verified: ${asset.name}`);
}

function extract(archive, dest) {
  fs.mkdirSync(dest, { recursive: true });
  if (archive.endsWith('.zip')) {
    if (platform === 'win32') {
      // Prefer tar.exe (bsdtar, bundled with Windows 10+): Expand-Archive
      // fails on some CI runners when the Microsoft.PowerShell.Archive
      // module cannot load. Fall back to PowerShell if tar is unavailable.
      try {
        execFileSync('tar', ['-xf', archive, '-C', dest], { stdio: 'inherit' });
      } catch {
        const q = (p) => `'${p.replace(/'/g, "''")}'`;
        execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
          `Expand-Archive -Force -Path ${q(archive)} -DestinationPath ${q(dest)}`], { stdio: 'inherit' });
      }
    } else {
      execFileSync('unzip', ['-o', '-q', archive, '-d', dest], { stdio: 'inherit' });
    }
  } else {
    // --no-same-owner: archives carry the builder's uid/gid; restoring them
    // fails for non-root users in restricted environments (containers, CI).
    execFileSync('tar', ['--no-same-owner', '-xzf', archive, '-C', dest], { stdio: 'inherit' });
  }
}

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, name);
      if (found) return found;
    } else if (entry.name === name) return full;
  }
  return null;
}

async function main() {
  fs.rmSync(engineDir, { recursive: true, force: true });
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(engineDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const headers = { 'user-agent': 'Phonect-build', accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const rel = await fetch('https://api.github.com/repos/Genymobile/scrcpy/releases/latest', { headers });
  if (!rel.ok) throw new Error(`Could not query engine releases (${rel.status})`);
  const release = await rel.json();
  const asset = (release.assets || []).find((a) => assetPattern().test(a.name));
  if (!asset) throw new Error(`No engine asset for ${platform}/${arch} in ${release.tag_name}`);
  console.log(`Engine: ${asset.name}`);

  const archive = path.join(tmpDir, asset.name);
  await download(asset.browser_download_url, archive);
  await verifyChecksum(release, asset, archive);
  const extracted = path.join(tmpDir, 'extracted');
  extract(archive, extracted);

  // Copy the whole payload (binary, server jar, shared libs) flat into engine/
  const upstreamBin = findFile(extracted, platform === 'win32' ? 'scrcpy.exe' : 'scrcpy'); // upstream binary name inside the archive
  if (!upstreamBin) throw new Error('engine binary not found in archive');
  const payloadDir = path.dirname(upstreamBin);
  for (const entry of fs.readdirSync(payloadDir)) {
    fs.cpSync(path.join(payloadDir, entry), path.join(engineDir, entry), { recursive: true });
  }
  // Ship the engine under the Phonect name; drop upstream man page/icon.
  // (The server component keeps its upstream filename: the engine looks
  // for it by that name at runtime.)
  const upstreamName = platform === 'win32' ? 'scrcpy.exe' : 'scrcpy';
  const engineName = platform === 'win32' ? 'phonect-engine.exe' : 'phonect-engine';
  fs.renameSync(path.join(engineDir, upstreamName), path.join(engineDir, engineName));
  for (const junk of ['scrcpy.1', 'scrcpy.png']) {
    fs.rmSync(path.join(engineDir, junk), { force: true });
  }

  // Make sure adb is bundled too (some engine builds rely on a system adb).
  const adbName = platform === 'win32' ? 'adb.exe' : 'adb';
  if (!fs.existsSync(path.join(engineDir, adbName))) {
    const osName = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'darwin' : 'linux';
    const url = `https://dl.google.com/android/repository/platform-tools-latest-${osName}.zip`;
    console.log(`Fetching adb: ${url}`);
    const adbZip = path.join(tmpDir, 'platform-tools.zip');
    await download(url, adbZip);
    const adbOut = path.join(tmpDir, 'adb');
    extract(adbZip, adbOut);
    const adbBin = findFile(adbOut, adbName);
    if (!adbBin) throw new Error('adb binary not found in platform-tools');
    const adbDir = path.dirname(adbBin);
    for (const entry of fs.readdirSync(adbDir)) {
      const dest = path.join(engineDir, entry);
      if (!fs.existsSync(dest)) fs.cpSync(path.join(adbDir, entry), dest, { recursive: true });
    }
  }

  if (platform !== 'win32') {
    for (const name of ['phonect-engine', 'adb']) {
      const file = path.join(engineDir, name);
      if (fs.existsSync(file)) fs.chmodSync(file, 0o755);
    }
  }

  fs.writeFileSync(path.join(engineDir, 'ENGINE.txt'),
    `phonect-engine ${release.tag_name} (${asset.name})\n` +
    'Licensed under the Apache License 2.0 — see NOTICE.md in the Phonect repository.\n');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`Engine ready in ${engineDir}: ${fs.readdirSync(engineDir).join(', ')}`);
}

main().catch((err) => { console.error(err.message); process.exit(1); });
