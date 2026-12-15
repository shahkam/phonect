'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { isSerial, isHost, isPort, isPairingCode, clampInt, oneOf } = require('../src/core/validate');

test('hosts', () => {
  assert.ok(isHost('192.168.1.42'));
  assert.ok(isHost('pixel.local'));
  assert.ok(!isHost('999.1.1.1'));
  assert.ok(!isHost(''));
  assert.ok(!isHost('a b'));
  assert.ok(!isHost('-bad-.local'));
});

test('ports', () => {
  assert.ok(isPort(5555));
  assert.ok(isPort('37123'));
  assert.ok(!isPort(0));
  assert.ok(!isPort(70000));
  assert.ok(!isPort('abc'));
});

test('pairing codes are exactly 6 digits', () => {
  assert.ok(isPairingCode('123456'));
  assert.ok(!isPairingCode('12345'));
  assert.ok(!isPairingCode('abcdef'));
});

test('serials reject shell metacharacters', () => {
  assert.ok(isSerial('R5CX41ABCDE'));
  assert.ok(isSerial('192.168.1.42:5555'));
  assert.ok(!isSerial('a;id'));
  assert.ok(!isSerial('a|id'));
  assert.ok(!isSerial('a`id`'));
});

test('clampInt and oneOf fall back safely', () => {
  assert.equal(clampInt('x', 0, 10, 5), 5);
  assert.equal(clampInt(99, 0, 10, 5), 10);
  assert.equal(oneOf('h265', ['h264', 'h265'], 'h264'), 'h265');
  assert.equal(oneOf('vp9', ['h264', 'h265'], 'h264'), 'h264');
});
