'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ownEngineEnabled } = require('../src/main/own-engine');

test('in-app mirroring is the default (no env flag needed)', () => {
  assert.equal(ownEngineEnabled({}), true);
  assert.equal(ownEngineEnabled({ PHONECT_OWN_ENGINE: '1' }), true);
});

test('PHONECT_OWN_ENGINE=0 opts out to the bundled engine window', () => {
  assert.equal(ownEngineEnabled({ PHONECT_OWN_ENGINE: '0' }), false);
});
