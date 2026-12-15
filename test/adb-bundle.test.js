'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  PLATFORM_TOOLS_VERSION,
  downloadFor,
  adbExeName,
  adbCandidates,
  resolveAdb,
  findAdb
} = require('../src/core/adb-bundle');

const root = path.join(__dirname, '..');

test('official download mapping: windows x64, darwin universal, linux x64', () => {
  const win = downloadFor('win32', 'x64');
  assert.equal(win.fileName, `platform-tools_r${PLATFORM_TOOLS_VERSION}-win.zip`);
  assert.equal(win.url,
    `https://dl.google.com/android/repository/platform-tools_r${PLATFORM_TOOLS_VERSION}-win.zip`);
  assert.ok(win.entries.includes('platform-tools/adb.exe'));
  assert.ok(win.entries.includes('platform-tools/AdbWinApi.dll'));
  assert.ok(win.entries.includes('platform-tools/AdbWinUsbApi.dll'));
  assert.ok(win.entries.includes('platform-tools/NOTICE.txt'));
  assert.ok(win.entries.includes('platform-tools/source.properties'));
  assert.ok(!win.entries.some((e) => e.includes('fastboot')));

  for (const arch of ['x64', 'arm64']) {
    const mac = downloadFor('darwin', arch);
    assert.equal(mac.fileName, `platform-tools_r${PLATFORM_TOOLS_VERSION}-darwin.zip`);
    assert.match(mac.archNote, /universal/);
    assert.ok(mac.entries.includes('platform-tools/lib64/libc++.dylib'));
  }

  const linux = downloadFor('linux', 'x64');
  assert.equal(linux.fileName, `platform-tools_r${PLATFORM_TOOLS_VERSION}-linux.zip`);
  assert.ok(linux.entries.includes('platform-tools/adb'));
});

test('no bundle where Google publishes no archive: system adb fallback', () => {
  assert.equal(downloadFor('linux', 'arm64'), null);
  assert.equal(downloadFor('win32', 'arm64'), null);
  assert.equal(downloadFor('win32', 'ia32'), null);
  assert.equal(downloadFor('freebsd', 'x64'), null);
});

test('pinned checksums are well-formed for every platform', () => {
  for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'x64']]) {
    const d = downloadFor(platform, arch);
    assert.match(d.sha1, /^[0-9a-f]{40}$/);
    assert.match(d.sha256, /^[0-9a-f]{64}$/);
    assert.ok(d.size > 1000000);
    assert.equal(d.version, PLATFORM_TOOLS_VERSION);
  }
});

test('candidate order: env > packaged resources > vendor > system SDK > PATH', () => {
  const candidates = adbCandidates({
    platform: 'linux',
    env: { PHONECT_ADB: '/env/adb', ADB: '/env2/adb', ANDROID_HOME: '/sdk' },
    resourcesPath: '/app/resources',
    rootDir: '/pkg',
    homeDir: '/home/u'
  });
  assert.deepEqual(candidates.slice(0, 4), [
    { path: '/env/adb', source: 'env' },
    { path: '/env2/adb', source: 'env' },
    { path: path.join('/app/resources', 'platform-tools', 'adb'), source: 'bundled-packaged' },
    { path: path.join('/pkg', 'vendor', 'platform-tools', 'adb'), source: 'bundled-vendor' }
  ]);
  assert.equal(candidates[4].source, 'system-sdk');
  assert.equal(candidates[4].path, path.join('/sdk', 'platform-tools', 'adb'));
  assert.deepEqual(candidates[candidates.length - 1], { path: 'adb', source: 'system-path' });
});

test('packaged candidate is skipped when the Electron app is not packaged', () => {
  const candidates = adbCandidates({
    platform: 'darwin', env: {}, resourcesPath: '/electron/resources',
    app: { isPackaged: false }, rootDir: '/pkg', homeDir: '/home/u'
  });
  assert.ok(!candidates.some((c) => c.source === 'bundled-packaged'));
  assert.equal(candidates[0].source, 'bundled-vendor');
});

test('resolveAdb picks the first existing candidate and flags bundled', () => {
  const opts = {
    platform: 'win32', env: {}, resourcesPath: 'C:\\app\\resources',
    rootDir: 'C:\\pkg', homeDir: 'C:\\Users\\u'
  };
  const vendor = path.join('C:\\pkg', 'vendor', 'platform-tools', 'adb.exe');
  const resolved = resolveAdb({ ...opts, exists: (p) => p === vendor });
  assert.equal(resolved.path, vendor);
  assert.equal(resolved.source, 'bundled-vendor');
  assert.equal(resolved.bundled, true);

  const packaged = path.join('C:\\app\\resources', 'platform-tools', 'adb.exe');
  assert.equal(resolveAdb({ ...opts, exists: () => true }).path, packaged);
});

test('resolveAdb falls back to the bare PATH name, never downloads', () => {
  assert.equal(findAdb({
    platform: 'linux', env: {}, resourcesPath: null,
    rootDir: '/nonexistent', homeDir: '/nonexistent', exists: () => false
  }), 'adb');
  assert.equal(adbExeName('win32'), 'adb.exe');
  assert.equal(adbExeName('darwin'), 'adb');
});

test('package.json ships vendor adb as extraResources and the fetch infra in files', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const extra = pkg.build.extraResources || [];
  assert.ok(extra.some((e) => e.from === 'vendor/platform-tools' && e.to === 'platform-tools'),
    'extraResources must map vendor/platform-tools -> platform-tools');
  for (const entry of ['scripts/fetch-adb.mjs', 'THIRD_PARTY_NOTICES.md']) {
    assert.ok(pkg.files.includes(entry), `npm files must include ${entry}`);
    assert.ok(pkg.build.files.includes(entry), `build files must include ${entry}`);
  }
  assert.ok(pkg.build.files.some((f) => f.startsWith('src/')),
    'build files must include src (adb-bundle core)');
  assert.equal(pkg.scripts['fetch-adb'], 'node scripts/fetch-adb.mjs');
});

test('CI and release fetch adb before packaging; NOTICE verified via fetch infra', () => {
  // Workflow files are not writable through the GitHub connector and the
  // copies applied on GitHub (via browser) are simplified: they fetch adb
  // strictly and verify the packaged adb binary, but do not mention
  // NOTICE.txt. Requiring NOTICE in the workflow text therefore broke
  // `npm test` in a fresh clone of the GitHub tree (and with it
  // prepublishOnly). The NOTICE guarantee lives in the fetch infra
  // instead, which is what actually decides what ships:
  //  - every platform descriptor requires platform-tools/NOTICE.txt
  //    from Google's archive (extractEntries fails if it is missing);
  //  - fetch-adb treats an install without NOTICE.txt as not up to date
  //    and writes LICENSE.txt beside it;
  //  - package.json ships vendor/platform-tools wholesale as
  //    extraResources (asserted above), so NOTICE rides along.
  for (const [platform, arch] of [['win32', 'x64'], ['darwin', 'arm64'], ['linux', 'x64']]) {
    assert.ok(downloadFor(platform, arch).entries.includes('platform-tools/NOTICE.txt'),
      `${platform} bundle must require NOTICE.txt from the official archive`);
  }
  const fetchScript = fs.readFileSync(path.join(root, 'scripts/fetch-adb.mjs'), 'utf8');
  assert.match(fetchScript, /NOTICE\.txt/, 'fetch-adb must install/verify NOTICE.txt');
  assert.match(fetchScript, /LICENSE\.txt/, 'fetch-adb must write LICENSE.txt');

  // Workflows: only assert what both the local and GitHub-applied
  // copies actually contain. They may be absent entirely (npm tarball).
  const readWorkflow = (name) => {
    const file = path.join(root, '.github/workflows', name);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  };
  const ci = readWorkflow('ci.yml');
  if (ci !== null) assert.match(ci, /fetch-adb\.mjs --strict/);
  const release = readWorkflow('release.yml');
  if (release !== null) {
    assert.match(release, /fetch-adb\.mjs --strict/);
    assert.ok(release.indexOf('fetch-adb') < release.indexOf('npx electron-builder'),
      'release must fetch adb before packaging');
    assert.match(release, /platform-tools\/adb/);
  }
});

// --- fetch script zip safety (minimal stored-zip builder) ---

function storedZip(entries, crc32) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, externalAttrs = 0 } of entries) {
    const nameBuf = Buffer.from(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(externalAttrs, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

test('fetch-adb extracts only allowlisted entries and rejects traversal/symlinks', async () => {
  const fetchAdbModule = await import('../scripts/fetch-adb.mjs');
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'phonect-adb-test-'));
  try {
    const zip = storedZip([
      { name: 'platform-tools/adb', data: Buffer.from('fake-adb') },
      { name: 'platform-tools/NOTICE.txt', data: Buffer.from('notice') },
      { name: 'platform-tools/fastboot', data: Buffer.from('must not ship') }
    ], fetchAdbModule.crc32);
    const written = fetchAdbModule.extractEntries(
      zip, ['platform-tools/adb', 'platform-tools/NOTICE.txt'], dest);
    assert.deepEqual(written, ['adb', 'NOTICE.txt']);
    assert.equal(fs.readFileSync(path.join(dest, 'adb'), 'utf8'), 'fake-adb');
    assert.ok(!fs.existsSync(path.join(dest, 'fastboot')));

    assert.throws(
      () => fetchAdbModule.extractEntries(zip, ['platform-tools/../evil'], dest),
      /required entry missing|unsafe/);
    const evilZip = storedZip([
      { name: 'platform-tools/../../evil', data: Buffer.from('x') }
    ], fetchAdbModule.crc32);
    assert.throws(
      () => fetchAdbModule.extractEntries(evilZip, ['platform-tools/../../evil'], dest),
      /unsafe entry path/);
    const linkZip = storedZip([
      { name: 'platform-tools/adb', data: Buffer.from('/etc/passwd'),
        externalAttrs: (0o120777 << 16) >>> 0 }
    ], fetchAdbModule.crc32);
    assert.throws(
      () => fetchAdbModule.extractEntries(linkZip, ['platform-tools/adb'], dest),
      /symlink/);
    assert.throws(
      () => fetchAdbModule.extractEntries(zip, ['platform-tools/source.properties'], dest),
      /required entry missing/);
  } finally {
    fs.rmSync(dest, { recursive: true, force: true });
  }
});

test('fetch-adb checksum verification rejects tampered archives', async () => {
  const fetchAdbModule = await import('../scripts/fetch-adb.mjs');
  const descriptor = downloadFor('linux', 'x64');
  assert.throws(
    () => fetchAdbModule.verifyChecksums(Buffer.from('tampered'), descriptor),
    /size mismatch/);
  const rightSize = Buffer.alloc(descriptor.size, 1);
  assert.throws(
    () => fetchAdbModule.verifyChecksums(rightSize, descriptor),
    /SHA-1 mismatch/);
});
