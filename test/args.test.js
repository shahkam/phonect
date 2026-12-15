'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildSessionArgs, normalizeOptions } = require('../src/core/args');
const { PRESETS } = require('../src/core/presets');

test('defaults produce a sane session', () => {
  const args = buildSessionArgs('R5CX41ABCDE', {}, 'Phonect');
  assert.ok(args.includes('--serial=R5CX41ABCDE'));
  assert.ok(args.includes('--max-size=1280'));
  assert.ok(args.includes('--video-bit-rate=8M'));
  assert.ok(args.includes('--max-fps=60'));
  assert.ok(args.includes('--video-codec=h264'));
  assert.ok(args.includes('--window-title=Phonect'));
});

test('wifi serials are accepted', () => {
  const args = buildSessionArgs('192.168.1.42:5555', {});
  assert.ok(args[0] === '--serial=192.168.1.42:5555');
});

test('invalid serials are rejected', () => {
  for (const bad of ['', 'a b', 'x;rm -rf /', '$(reboot)', null, undefined, 42]) {
    assert.throws(() => buildSessionArgs(bad, {}), /serial/i);
  }
});

test('audio off adds --no-audio and drops audio bitrate', () => {
  const args = buildSessionArgs('ABC123', { audio: false });
  assert.ok(args.includes('--no-audio'));
  assert.ok(!args.some((a) => a.startsWith('--audio-bit-rate')));
});

test('view-only disables control flags', () => {
  const args = buildSessionArgs('ABC123', { viewOnly: true });
  assert.ok(args.includes('--no-control'));
  assert.ok(!args.some((a) => a.startsWith('--keyboard')));
  assert.ok(!args.some((a) => a.startsWith('--mouse')));
});

test('recording only when a path is set', () => {
  assert.ok(!buildSessionArgs('ABC123', { record: true }).some((a) => a.startsWith('--record')));
  assert.ok(buildSessionArgs('ABC123', { record: true, recordPath: '/tmp/a.mp4' })
    .includes('--record=/tmp/a.mp4'));
});

test('out-of-range values are clamped', () => {
  const o = normalizeOptions({ maxSize: 99999, bitRate: 0, maxFps: -5, codec: 'vp9', keyboard: 'x' });
  assert.equal(o.maxSize, 3840);
  assert.equal(o.bitRate, 1);
  assert.equal(o.maxFps, 0);
  assert.equal(o.codec, 'h264');
  assert.equal(o.keyboard, 'sdk');
});

test('every preset builds valid args', () => {
  for (const preset of Object.values(PRESETS)) {
    const args = buildSessionArgs('ABC123', preset.options, 'Phonect');
    assert.ok(args.length > 5, preset.id);
  }
});
