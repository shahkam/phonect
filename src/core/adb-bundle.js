'use strict';

/**
 * Bundled adb (Android SDK Platform-Tools) resolution + download pin.
 *
 * Phonect ships Google's official `adb` so mirroring works out of the
 * box, with no separate Platform-Tools install and no download at app
 * launch (instant open is preserved: fetching happens only in npm
 * postinstall, in CI/release packaging, or via `npm run fetch-adb`).
 *
 * Resolution order (first existing file wins):
 *   1. env override      PHONECT_ADB, then ADB
 *   2. packaged app      <resources>/platform-tools/adb[.exe]
 *                        (electron-builder extraResources)
 *   3. npm / dev install <packageRoot>/vendor/platform-tools/adb[.exe]
 *                        (fetched by scripts/fetch-adb.mjs in postinstall)
 *   4. system SDK        ANDROID_HOME / ANDROID_SDK_ROOT / common SDK dirs
 *   5. system PATH       bare `adb` / `adb.exe` (always returned last,
 *                        even when its existence cannot be verified)
 *
 * Platform/arch coverage of Google's official archives:
 *   - win32  x64          platform-tools_r<ver>-win.zip    (adb.exe + DLLs)
 *   - darwin x64 + arm64  platform-tools_r<ver>-darwin.zip (universal binary)
 *   - linux  x64          platform-tools_r<ver>-linux.zip
 *   - linux  arm64, win32 arm64/ia32, anything else: Google publishes no
 *     matching archive, so there is no bundle; resolution falls through
 *     to a system adb (steps 4-5). Never fake a bundle for these.
 *
 * Pin provenance (verified 2026-12-15): version 37.0.3 is the stable
 * (channel-0) `platform-tools` package in Google's official repository
 * index https://dl.google.com/android/repository/repository2-3.xml
 * The SHA-1 values below are copied from that index; the SHA-256 values
 * were computed from archives downloaded from dl.google.com whose SHA-1
 * and size matched the index exactly. scripts/fetch-adb.mjs verifies
 * size + SHA-1 + SHA-256 before extracting anything.
 * To update: read the new stable revision + SHA-1s from the index,
 * download each archive, confirm SHA-1/size, compute SHA-256, bump here
 * and in THIRD_PARTY_NOTICES.md.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PLATFORM_TOOLS_VERSION = '37.0.3';
const PLATFORM_TOOLS_REPOSITORY_XML =
  'https://dl.google.com/android/repository/repository2-3.xml';
const PLATFORM_TOOLS_BASE_URL = 'https://dl.google.com/android/repository/';

// Files extracted from each official archive (paths inside the zip).
// Only adb + the libraries it needs + license/provenance files ship;
// fastboot/sqlite3/etc. are deliberately not redistributed.
const REQUIRED_ENTRIES = {
  win32: [
    'platform-tools/adb.exe',
    'platform-tools/AdbWinApi.dll',
    'platform-tools/AdbWinUsbApi.dll',
    'platform-tools/NOTICE.txt',
    'platform-tools/source.properties'
  ],
  darwin: [
    'platform-tools/adb',
    // adb's rpath is @loader_path/lib64 and it links this libc++.
    'platform-tools/lib64/libc++.dylib',
    'platform-tools/NOTICE.txt',
    'platform-tools/source.properties'
  ],
  linux: [
    'platform-tools/adb',
    // Not linked by the 37.0.3 linux adb (system libc only), but kept
    // beside it like the official layout so a future pin that does
    // link it keeps working without a packaging change.
    'platform-tools/lib64/libc++.so',
    'platform-tools/NOTICE.txt',
    'platform-tools/source.properties'
  ]
};

const PLATFORM_TOOLS_DOWNLOADS = {
  win32: {
    platform: 'win32',
    googleOs: 'windows',
    arches: ['x64'],
    archNote: 'x64 only; arm64/ia32 Windows uses a system adb',
    fileName: `platform-tools_r${PLATFORM_TOOLS_VERSION}-win.zip`,
    size: 8188601,
    sha1: '7fea85bc18d0480bc81d3603952d666f49496e5a',
    sha256: '89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d'
  },
  darwin: {
    platform: 'darwin',
    googleOs: 'macosx',
    arches: ['x64', 'arm64'],
    archNote: 'universal binary (x64 + arm64) in one archive',
    fileName: `platform-tools_r${PLATFORM_TOOLS_VERSION}-darwin.zip`,
    size: 16597626,
    sha1: 'd48920e2650321710b4d15d3acd9e277d59cd55b',
    sha256: 'df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6'
  },
  linux: {
    platform: 'linux',
    googleOs: 'linux',
    arches: ['x64'],
    archNote: 'x64 only; arm64 Linux uses a system adb',
    fileName: `platform-tools_r${PLATFORM_TOOLS_VERSION}-linux.zip`,
    size: 9571024,
    sha1: 'e1579b288a7ae4e9bc28dedec6a154d78b3c04ed',
    sha256: '214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1'
  }
};

/**
 * Official download descriptor for a platform/arch, or null when Google
 * publishes no matching archive (caller must use a system adb).
 */
function downloadFor(platform = process.platform, arch = process.arch) {
  const entry = PLATFORM_TOOLS_DOWNLOADS[platform];
  if (!entry || !entry.arches.includes(arch)) return null;
  return {
    ...entry,
    arch,
    version: PLATFORM_TOOLS_VERSION,
    url: PLATFORM_TOOLS_BASE_URL + entry.fileName,
    entries: [...REQUIRED_ENTRIES[platform]]
  };
}

function adbExeName(platform = process.platform) {
  return platform === 'win32' ? 'adb.exe' : 'adb';
}

function packageRoot() {
  return path.join(__dirname, '..', '..');
}

/** Directory the fetch script installs into (npm/dev layout). */
function vendorDir(rootDir = packageRoot()) {
  return path.join(rootDir, 'vendor', 'platform-tools');
}

function systemSdkCandidates(env, platform, homeDir) {
  const exe = adbExeName(platform);
  const roots = [
    env.ANDROID_HOME,
    env.ANDROID_SDK_ROOT,
    homeDir && path.join(homeDir, 'Android', 'Sdk'),
    homeDir && path.join(homeDir, 'Library', 'Android', 'sdk'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Android', 'Sdk'),
    '/usr/lib/android-sdk',
    '/opt/android-sdk',
    '/usr/local/lib/android-sdk'
  ].filter(Boolean);
  return roots.map((rootDir) => path.join(rootDir, 'platform-tools', exe));
}

/**
 * Ordered adb candidates as { path, source }. Sources:
 * 'env' | 'bundled-packaged' | 'bundled-vendor' | 'system-sdk' |
 * 'system-path'. The system-path entry is always last.
 *
 * Options (all injectable for tests / parent integration):
 *   platform, arch, env, homeDir, rootDir (package root),
 *   resourcesPath (defaults to process.resourcesPath in Electron),
 *   app (Electron app; when given, the packaged candidate is only
 *        offered when app.isPackaged, matching server-jar.js),
 *   packaged (explicit boolean override of the app.isPackaged check)
 */
function adbCandidates(opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const exe = adbExeName(platform);
  const candidates = [];
  const seen = new Set();
  const push = (candidatePath, source) => {
    if (!candidatePath || seen.has(candidatePath)) return;
    seen.add(candidatePath);
    candidates.push({ path: candidatePath, source });
  };

  if (env.PHONECT_ADB) push(env.PHONECT_ADB, 'env');
  if (env.ADB) push(env.ADB, 'env');

  const resourcesPath = opts.resourcesPath !== undefined
    ? opts.resourcesPath
    : process.resourcesPath;
  const packaged = opts.packaged !== undefined
    ? Boolean(opts.packaged)
    : !(opts.app && !opts.app.isPackaged);
  if (packaged && resourcesPath) {
    push(path.join(resourcesPath, 'platform-tools', exe), 'bundled-packaged');
  }

  push(path.join(vendorDir(opts.rootDir), exe), 'bundled-vendor');

  const homeDir = opts.homeDir !== undefined ? opts.homeDir : os.homedir();
  for (const sdkAdb of systemSdkCandidates(env, platform, homeDir)) {
    push(sdkAdb, 'system-sdk');
  }

  push(exe, 'system-path');
  return candidates;
}

function defaultExists(candidatePath) {
  try {
    return fs.statSync(candidatePath).isFile();
  } catch {
    return false;
  }
}

/**
 * First existing candidate as { path, source, bundled }, falling back
 * to the bare PATH name. Never downloads anything.
 * `opts.exists` may inject an existence check (tests).
 */
function resolveAdb(opts = {}) {
  const exists = opts.exists || defaultExists;
  for (const candidate of adbCandidates(opts)) {
    if (candidate.source === 'system-path' || exists(candidate.path)) {
      return {
        ...candidate,
        bundled: candidate.source.startsWith('bundled-')
      };
    }
  }
  // Unreachable: adbCandidates always ends with the system-path entry.
  return { path: adbExeName(opts.platform), source: 'system-path', bundled: false };
}

/** Drop-in path string for existing callers that spawn adb directly. */
function findAdb(opts = {}) {
  return resolveAdb(opts).path;
}

module.exports = {
  PLATFORM_TOOLS_VERSION,
  PLATFORM_TOOLS_REPOSITORY_XML,
  PLATFORM_TOOLS_BASE_URL,
  PLATFORM_TOOLS_DOWNLOADS,
  REQUIRED_ENTRIES,
  downloadFor,
  adbExeName,
  packageRoot,
  vendorDir,
  adbCandidates,
  resolveAdb,
  findAdb
};
