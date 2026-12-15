'use strict';

// Linux start-up self-heal.
//
// On current Ubuntu the Electron sandbox can abort the whole app before
// any window appears (SIGTRAP / "Trace/breakpoint trap"): AppArmor
// restricts unprivileged user namespaces, and if the chrome-sandbox
// helper is not SUID-root there is no working sandbox at all, so
// Chromium refuses to start. A broken GPU stack can crash the same way.
//
// Strategy: before the window is shown we leave a marker file. If the
// next launch finds that marker still "unclean" (previous run died
// before showing a window), escalate one stage:
//   stage 0: normal sandboxed start
//   stage 1: --no-sandbox
//   stage 2: --no-sandbox + GPU acceleration disabled
// The marker is cleared as soon as the window is shown, so a healthy
// install never leaves stage 0. The .deb also ships an AppArmor profile
// + SUID sandbox (build-resources/after-install.sh) so stage 0 works
// on Ubuntu in the first place; this is the safety net for AppImage,
// npm installs and other distros.

const MAX_STAGE = 2;

function parseStageArg(argv) {
  for (const arg of argv || []) {
    const match = /^--phonect-fallback-stage=(\d+)$/.exec(arg);
    if (match) return Math.min(Number(match[1]), MAX_STAGE);
  }
  return null;
}

// marker: { stage, clean } | null  (contents of the previous marker file)
// Returns the stage this launch should run at.
function decideStage({ platform, argv = [], marker = null, env = {} } = {}) {
  if (platform !== 'linux') return 0;

  let stage = 0;
  // AppImage mounts cannot carry a SUID sandbox helper.
  if (env.APPIMAGE) stage = Math.max(stage, 1);
  if (env.PHONECT_NO_SANDBOX === '1') stage = Math.max(stage, 1);
  if (env.PHONECT_DISABLE_GPU === '1') stage = MAX_STAGE;
  if (argv.includes('--no-sandbox')) stage = Math.max(stage, 1);
  if (argv.includes('--disable-gpu')) stage = MAX_STAGE;

  const explicit = parseStageArg(argv);
  if (explicit !== null) return Math.max(stage, explicit);

  if (marker && marker.clean === false) {
    // Previous launch died before showing a window: escalate past
    // whatever it (and this launch's own flags) already tried.
    const previous = Number.isInteger(marker.stage) ? marker.stage : 0;
    stage = Math.min(Math.max(stage, previous) + 1, MAX_STAGE);
    if (previous >= MAX_STAGE) stage = MAX_STAGE;
  }
  return stage;
}

function stageSwitches(stage) {
  if (stage >= 2) return ['no-sandbox', 'disable-gpu'];
  if (stage === 1) return ['no-sandbox'];
  return [];
}

// Proactive sandbox detection for the CLI launcher: decide BEFORE the
// first spawn whether Chromium's sandbox can possibly work, so the
// first launch does not crash-and-retry (which looked like the app
// not opening). probes: { apparmorRestrictUserns, unprivilegedUsernsClone,
// maxUserNamespaces, chromeSandboxSuid, rememberedNoSandbox } — sysctl
// values as strings/numbers, chromeSandboxSuid true only when the
// helper exists, is owned by root and has the setuid bit.
function proactiveNoSandbox({ platform, uid = null, env = {}, probes = {} } = {}) {
  if (platform !== 'linux') return false;
  if (uid === 0) return true; // Chromium refuses sandboxed root
  if (env.APPIMAGE) return true; // AppImage mount cannot carry SUID helper
  if (env.PHONECT_NO_SANDBOX === '1') return true;
  if (probes.rememberedNoSandbox) return true; // a previous launch needed it
  if (probes.chromeSandboxSuid) return false; // SUID helper: sandbox works
  // No SUID helper: sandbox needs unprivileged user namespaces.
  if (String(probes.apparmorRestrictUserns) === '1') return true; // Ubuntu 24.04+
  if (String(probes.unprivilegedUsernsClone) === '0') return true;
  if (String(probes.maxUserNamespaces) === '0') return true;
  return false;
}

module.exports = { MAX_STAGE, parseStageArg, decideStage, stageSwitches, proactiveNoSandbox };
