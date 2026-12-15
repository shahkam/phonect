'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { pickRecordingMime, extensionForMime, recordingFilename, formatDuration, ClipboardSyncGuard } = require('../src/core/recording');
const { TYPE, clipboardPacket, parseAudio, parseClipboard, FrameParser } = require('../engine-src/host/protocol');
const { normalizeOptions } = require('../src/core/args');

test('recording mime prefers mp4 then webm', () => {
  assert.match(pickRecordingMime((m) => m.includes('webm')), /webm/);
  assert.match(pickRecordingMime(() => true), /mp4/);
  assert.equal(extensionForMime('video/mp4'), 'mp4');
  assert.match(recordingFilename(new Date('2026-12-15T00:00:00Z'), 'video/webm'), /\.webm$/);
  assert.equal(formatDuration(65000), '01:05');
});

test('clipboard guard prevents echo loops', () => {
  const g = new ClipboardSyncGuard();
  assert.equal(g.shouldSendToDevice('hello'), true);
  assert.equal(g.shouldApplyFromDevice('hello'), false);
  assert.equal(g.shouldApplyFromDevice('from phone'), true);
  assert.equal(g.shouldSendToDevice('from phone'), false);
});

test('protocol audio/clipboard roundtrip', () => {
  const decoder = new FrameParser();
  const frames = decoder.push(clipboardPacket('سلام clipboard'));
  assert.equal(frames[0].type, TYPE.SET_CLIPBOARD);
  assert.equal(parseClipboard(frames[0].payload), 'سلام clipboard');
  const payload = Buffer.alloc(8 + 8);
  payload.writeUInt32BE(48000, 0); payload[4] = 2; payload[5] = 16;
  const audio = parseAudio(payload);
  assert.equal(audio.sampleRate, 48000);
  assert.equal(audio.channels, 2);
  assert.equal(audio.pcm.length, 8);
});

test('settings normalize audio/clipboard and force h264', () => {
  const o = normalizeOptions({ codec: 'av1', audioVolume: 250, clipboardSync: false });
  assert.equal(o.codec, 'h264');
  assert.equal(o.audioVolume, 100);
  assert.equal(o.clipboardSync, false);
});
