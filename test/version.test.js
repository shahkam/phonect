'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compareVersions, isUpdateAvailable } = require('../src/core/version');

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
