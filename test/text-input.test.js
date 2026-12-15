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
  // startRecording must be inside the attempt loop: a variant that
  // opens but refuses to record falls through to the next variant
  // instead of giving up (1.4.5 Xiaomi log).
  const openIdx = src.indexOf('private AudioRecord openRecord()');
  const startIdx = src.indexOf('candidate.startRecording()');
  assert.ok(openIdx > 0 && startIdx > openIdx, 'startRecording inside openRecord loop');
  assert.match(src, /createPackageContext\("com\.android\.shell"/);
});

test('renderer forwards IME composition text', () => {
  const src = read('src/renderer/emulator.js');
  assert.match(src, /compositionend/);
  assert.match(src, /isComposing/);
});
test('unicode typing batches per word, paste delays trimmed', () => {
  const host = read('engine-src/host/client.js');
  assert.match(host, /unicode \? 400 : 35/);
  assert.match(host, /1500 - waited/);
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
test('UHID keyboard is primary for Persian, clipboard last fallback', () => {
  const src = read('engine-src/server/src/main/java/com/phonect/engine/server/InputInjector.java');
  const uhidIdx = src.indexOf('uhidKeyboard.type(chunk)');
  const keyIdx = src.indexOf('injectUnicodeText(chunk)');
  const clipIdx = src.indexOf('clip.pasteText(chunk');
  assert.ok(uhidIdx > 0 && keyIdx > uhidIdx && clipIdx > keyIdx,
    'order: UHID -> ACTION_MULTIPLE -> clipboard');
  const uhid = read('engine-src/server/src/main/java/com/phonect/engine/server/UhidKeyboard.java');
  assert.match(uhid, /\/dev\/uhid/);
  assert.match(uhid, /UHID_CREATE2 = 11/);
  assert.match(uhid, /UHID_INPUT2 = 12/);
  assert.match(uhid, /setKeyboardLayoutForInputDevice/);
  assert.match(uhid, /IInputManager\$Stub/);
  assert.match(uhid, /imeTargets/);
  assert.match(uhid, /persian/);
  assert.match(uhid, /ISIRI 9147/);
  // session teardown destroys the UHID device
  assert.match(read('engine-src/server/src/main/java/com/phonect/engine/server/ClientSession.java'),
    /injector\.close\(\)/);
});

test('UHID layout enumeration falls through all surfaces, paste coalesced', () => {
  const uhid = read('engine-src/server/src/main/java/com/phonect/engine/server/UhidKeyboard.java');
  assert.match(uhid, /getKeyboardLayoutsForInputDevice/);
  assert.match(uhid, /"getKeyboardLayouts"/);
  assert.match(uhid, /getKeyboardLayoutDescriptors/);
  assert.match(uhid, /keyboard_layout_persian/);
  assert.match(uhid, /getVendorId/);
  assert.match(uhid, /\/dev\/uhid exists=/);
  assert.match(uhid, /RETRY_AFTER_MS/);
  const src = read('engine-src/server/src/main/java/com/phonect/engine/server/InputInjector.java');
  assert.match(src, /PASTE_IDLE_MS = 900L/);
  assert.match(src, /flushBufferedPaste/);
  assert.match(src, /batching paste fallback/);
});
