'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, isUpdateAvailable, pickLatest } = require('../src/core/version');

test('version comparison', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('v2.0', '10.0'), -1);
  assert.equal(compareVersions('1.2', '1.2.0'), 0);
  assert.equal(compareVersions('', '0.0.1'), -1);
});

test('update detection only fires for newer releases', () => {
  assert.ok(isUpdateAvailable('1.0.0', '1.1.0'));
  assert.ok(!isUpdateAvailable('1.0.0', '1.0.0'));
  assert.ok(!isUpdateAvailable('1.1.0', '1.0.0'));
  assert.ok(!isUpdateAvailable('1.0.0', ''));
});

test('pickLatest takes max of npm and GitHub versions', () => {
  assert.equal(pickLatest(['1.0.0', '1.1.4']), '1.1.4');
  assert.equal(pickLatest(['v1.1.4', '1.0.0']), '1.1.4');
  assert.equal(pickLatest([null, '1.1.4']), '1.1.4');
  assert.equal(pickLatest([]), '');
  assert.ok(isUpdateAvailable('1.1.1', pickLatest(['1.0.0', '1.1.4'])));
});
