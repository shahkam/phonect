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
