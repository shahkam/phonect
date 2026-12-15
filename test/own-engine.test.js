'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { ownEngineEnabled } = require('../src/main/own-engine');

test('Phonect proprietary engine is the mirroring engine', () => {
  assert.equal(ownEngineEnabled({}), true);
  assert.equal(ownEngineEnabled({ PHONECT_OWN_ENGINE: '1' }), true);
});
