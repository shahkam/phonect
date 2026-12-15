'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeOptions } = require('../src/core/args');
const { PRESETS } = require('../src/core/presets');

test('defaults are sane', () => {
  const o = normalizeOptions({});
  assert.equal(o.maxSize, 1280);
  assert.equal(o.bitRate, 8);
  assert.equal(o.maxFps, 60);
  assert.equal(o.codec, 'h264');
});

test('out-of-range values are clamped', () => {
  const o = normalizeOptions({ maxSize: 99999, bitRate: 0, maxFps: -5, codec: 'vp9', keyboard: 'x' });
  assert.equal(o.maxSize, 3840);
  assert.equal(o.bitRate, 1);
  assert.equal(o.maxFps, 0);
  assert.equal(o.codec, 'h264');
  assert.equal(o.keyboard, 'sdk');
});

test('every preset normalizes cleanly', () => {
  for (const preset of Object.values(PRESETS)) {
    const o = normalizeOptions(preset.options);
    assert.ok(o.maxSize >= 0 && o.bitRate >= 1, preset.id);
  }
});
