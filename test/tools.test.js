'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildToolArgs } = require('../src/core/tools');

test('rotate locks rotation then sets user_rotation', () => {
  const r = buildToolArgs('abc', 'rotate', 1);
  assert.match(r.args.join(' '), /accelerometer_rotation 0/);
  assert.match(r.args.join(' '), /user_rotation 1/);
});
test('brightness clamps and converts percent to 0-255', () => {
  assert.match(buildToolArgs('abc', 'brightness', 100).args.join(' '), /screen_brightness 255/);
  assert.match(buildToolArgs('abc', 'brightness', 999).args.join(' '), /screen_brightness 255/);
});
test('gps works on emulator serials only, honestly refused on real phones', () => {
  const emu = buildToolArgs('emulator-5554', 'gps', { lat: 35.7, lon: 51.4 });
  assert.deepEqual(emu.args, ['-s', 'emulator-5554', 'emu', 'geo', 'fix', '51.4', '35.7']);
  const real = buildToolArgs('R5CX41ABCDE', 'gps', { lat: 35.7, lon: 51.4 });
  assert.match(real.error, /mock-location app/);
});
test('unknown tool is an error, never faked', () => {
  assert.ok(buildToolArgs('abc', 'teleport').error);
});
