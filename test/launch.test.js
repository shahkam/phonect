'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { decideStage, stageSwitches, parseStageArg } = require('../src/core/launch');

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
