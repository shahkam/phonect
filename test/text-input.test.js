'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('clipboard calls IClipboard as com.android.shell, not system context', () => {
  const src = read('engine-src/server/src/main/java/com/phonect/engine/server/ClipboardSync.java');
  assert.match(src, /IClipboard\$Stub/);
  assert.match(src, /SHELL_PACKAGE = "com\.android\.shell"/);
  assert.doesNotMatch(src, /getSystemService\(Context\.CLIPBOARD_SERVICE\)/);
  assert.match(src, /read-back/);
  assert.match(src, /\[text-diag\]/);
});

test('unicode input: Ctrl+V primary, KEYCODE_PASTE + ACTION_MULTIPLE fallbacks', () => {
  const src = read('engine-src/server/src/main/java/com/phonect/engine/server/InputInjector.java');
  assert.match(src, /KEYCODE_CTRL_LEFT/);
  assert.match(src, /META_CTRL_ON/);
  assert.match(src, /KEYCODE_PASTE/);
  assert.match(src, /KeyCharacterMap\.VIRTUAL_KEYBOARD/);
  assert.match(src, /INJECT_MODE_WAIT_FOR_FINISH = 2/);
});

test('audio tries shell-context attribution and logs attempts', () => {
  const src = read('engine-src/server/src/main/java/com/phonect/engine/server/AudioCapture.java');
  assert.match(src, /setContext\(shell\)/);
  assert.match(src, /\[audio-diag\]/);
  assert.doesNotMatch(src, /AudioSource\.MIC/);
});

test('renderer forwards IME composition text', () => {
  const src = read('src/renderer/emulator.js');
  assert.match(src, /compositionend/);
  assert.match(src, /isComposing/);
});
test('unicode typing batches per word, paste delays trimmed', () => {
  const host = read('engine-src/host/client.js');
  assert.match(host, /unicode \? 150 : 35/);
  assert.match(host, /600 - waited/);
  const clip = read('engine-src/server/src/main/java/com/phonect/engine/server/ClipboardSync.java');
  assert.match(clip, /PASTE_SETTLE_MS = 30L/);
  assert.match(clip, /PASTE_READ_MS = 150L/);
});
test('unicode KeyEvent injection is primary, clipboard only fallback', () => {
  const src = read('engine-src/server/src/main/java/com/phonect/engine/server/InputInjector.java');
  const keyIdx = src.indexOf('injectUnicodeText(chunk)');
  const clipIdx = src.indexOf('clip.pasteText(chunk');
  assert.ok(keyIdx > 0 && clipIdx > keyIdx, 'KeyEvent before clipboard');
  assert.match(src, /ACTION_MULTIPLE/);
  assert.match(src, /clipboard fallback/);
});
