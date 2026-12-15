'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatBytes, percentOf, progressSnapshot, formatEta, parseProgressLine, parseAdbPercent } =
  require('../src/core/progress');

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(12.4 * 1024 * 1024), '12.4 MB');
  assert.equal(formatBytes(null), '—');
});

test('percentOf clamps and handles unknown total', () => {
  assert.equal(percentOf(50, 200), 25);
  assert.equal(percentOf(300, 200), 100);
  assert.equal(percentOf(50, 0), null);
  assert.equal(percentOf(50, null), null);
});

test('progressSnapshot computes speed and eta', () => {
  const snap = progressSnapshot({ received: 5 * 1024 * 1024, total: 20 * 1024 * 1024, startedAt: 0, now: 5000 });
  assert.equal(snap.percent, 25);
  assert.equal(Math.round(snap.speedBps), 1024 * 1024);
  assert.equal(Math.round(snap.etaSec), 15);
  assert.equal(formatEta(snap.etaSec), '15s left');
  assert.equal(formatEta(125), '2m 05s left');
});

test('parseProgressLine', () => {
  assert.deepEqual(parseProgressLine('PHONECT_PROGRESS {"received":10,"total":20}'), { received: 10, total: 20 });
  assert.equal(parseProgressLine('hello'), null);
  assert.equal(parseProgressLine('PHONECT_PROGRESS nope'), null);
});

test('parseAdbPercent takes the last value', () => {
  assert.equal(parseAdbPercent('[ 12%] /sdcard/a\r[ 45%] /sdcard/a'), 45);
  assert.equal(parseAdbPercent('no percent here'), null);
});
