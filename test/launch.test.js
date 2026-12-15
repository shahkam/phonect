'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decideStage, stageSwitches, parseStageArg, proactiveNoSandbox } = require('../src/core/launch');

test('healthy Linux start stays sandboxed (stage 0)', () => {
  assert.equal(decideStage({ platform: 'linux' }), 0);
  assert.equal(decideStage({ platform: 'linux', marker: { stage: 0, clean: true } }), 0);
  assert.equal(decideStage({ platform: 'linux', marker: null }), 0);
});

test('crash before window escalates one stage per launch, capped at 2', () => {
  assert.equal(decideStage({ platform: 'linux', marker: { stage: 0, clean: false } }), 1);
  assert.equal(decideStage({ platform: 'linux', marker: { stage: 1, clean: false } }), 2);
  assert.equal(decideStage({ platform: 'linux', marker: { stage: 2, clean: false } }), 2);
});

test('manual --no-sandbox that still crashed escalates to GPU-off', () => {
  assert.equal(decideStage({
    platform: 'linux', argv: ['--no-sandbox'], marker: { stage: 0, clean: false }
  }), 2);
  assert.equal(decideStage({ platform: 'linux', argv: ['--no-sandbox'] }), 1);
});

test('AppImage and env overrides start at a safe stage', () => {
  assert.equal(decideStage({ platform: 'linux', env: { APPIMAGE: '/tmp/Phonect.AppImage' } }), 1);
  assert.equal(decideStage({ platform: 'linux', env: { PHONECT_NO_SANDBOX: '1' } }), 1);
  assert.equal(decideStage({ platform: 'linux', env: { PHONECT_DISABLE_GPU: '1' } }), 2);
});

test('non-Linux platforms never use fallback stages', () => {
  assert.equal(decideStage({ platform: 'win32', marker: { stage: 0, clean: false } }), 0);
  assert.equal(decideStage({ platform: 'darwin', env: { APPIMAGE: 'x' } }), 0);
});

test('explicit stage arg is honoured and clamped', () => {
  assert.equal(parseStageArg(['--phonect-fallback-stage=1']), 1);
  assert.equal(parseStageArg(['--phonect-fallback-stage=9']), 2);
  assert.equal(parseStageArg([]), null);
  assert.equal(decideStage({ platform: 'linux', argv: ['--phonect-fallback-stage=2'] }), 2);
});

test('stage switches', () => {
  assert.deepEqual(stageSwitches(0), []);
  assert.deepEqual(stageSwitches(1), ['no-sandbox']);
  assert.deepEqual(stageSwitches(2), ['no-sandbox', 'disable-gpu']);
});

test('proactive no-sandbox: root, AppImage, remembered, env', () => {
  assert.equal(proactiveNoSandbox({ platform: 'linux', uid: 0 }), true);
  assert.equal(proactiveNoSandbox({ platform: 'linux', uid: 1000, env: { APPIMAGE: '/x' } }), true);
  assert.equal(proactiveNoSandbox({ platform: 'linux', uid: 1000, probes: { rememberedNoSandbox: true } }), true);
  assert.equal(proactiveNoSandbox({ platform: 'linux', uid: 1000, env: { PHONECT_NO_SANDBOX: '1' } }), true);
});

test('proactive no-sandbox: userns blocked and no SUID helper (Ubuntu)', () => {
  const base = { platform: 'linux', uid: 1000 };
  assert.equal(proactiveNoSandbox({ ...base, probes: { apparmorRestrictUserns: '1' } }), true);
  assert.equal(proactiveNoSandbox({ ...base, probes: { unprivilegedUsernsClone: '0' } }), true);
  assert.equal(proactiveNoSandbox({ ...base, probes: { maxUserNamespaces: '0' } }), true);
  // SUID helper present: sandbox works even with AppArmor restriction.
  assert.equal(proactiveNoSandbox({ ...base, probes: { apparmorRestrictUserns: '1', chromeSandboxSuid: true } }), false);
  // Healthy system: stay sandboxed.
  assert.equal(proactiveNoSandbox({ ...base, probes: { apparmorRestrictUserns: '0', unprivilegedUsernsClone: '1', maxUserNamespaces: '15559' } }), false);
  assert.equal(proactiveNoSandbox({ platform: 'win32', uid: 0 }), false);
});
