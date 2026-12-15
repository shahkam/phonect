'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { shellQuote, encodeInputText, cleanError } = require('../src/main/engine');

test('URLs with query strings survive the device shell', () => {
  assert.equal(shellQuote('https://example.com/?a=1&b=2'), "'https://example.com/?a=1&b=2'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
});

test('typed text escapes spaces, percent and shell metacharacters', () => {
  assert.equal(encodeInputText('hello world'), 'hello%sworld');
  assert.equal(encodeInputText('100% sure'), '100%%%ssure');
  assert.equal(encodeInputText('a;b|c&d'), 'a\\;b\\|c\\&d');
});

test('missing engine binary gives an actionable message', () => {
  const msg = cleanError({ stderr: '', error: 'spawn phonect-engine ENOENT' });
  assert.match(msg, /not found/i);
});
