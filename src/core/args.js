'use strict';

const { clampInt, oneOf, isSerial } = require('./validate');
const { DEFAULT_OPTIONS } = require('./presets');

function normalizeOptions(input = {}) {
  const o = { ...DEFAULT_OPTIONS, ...(input || {}) };
  return {
    ...o,
    maxSize: clampInt(o.maxSize, 0, 3840, DEFAULT_OPTIONS.maxSize),
    bitRate: clampInt(o.bitRate, 1, 64, DEFAULT_OPTIONS.bitRate),
    maxFps: clampInt(o.maxFps, 0, 240, DEFAULT_OPTIONS.maxFps),
    audioBitRate: clampInt(o.audioBitRate, 32, 512, DEFAULT_OPTIONS.audioBitRate),
    codec: oneOf(o.codec, ['h264', 'h265', 'av1'], 'h264'),
    keyboard: oneOf(o.keyboard, ['sdk', 'uhid', 'aoa', 'disabled'], 'sdk'),
    mouse: oneOf(o.mouse, ['sdk', 'uhid', 'aoa', 'disabled'], 'sdk'),
    audio: Boolean(o.audio),
    stayAwake: Boolean(o.stayAwake),
    turnScreenOff: Boolean(o.turnScreenOff),
    alwaysOnTop: Boolean(o.alwaysOnTop),
    fullscreen: Boolean(o.fullscreen),
    showTouches: Boolean(o.showTouches),
    viewOnly: Boolean(o.viewOnly),
    powerOffOnClose: Boolean(o.powerOffOnClose),
    disableScreensaver: Boolean(o.disableScreensaver),
    record: Boolean(o.record),
    recordPath: typeof o.recordPath === 'string' ? o.recordPath : '',
    deviceFrame: oneOf(o.deviceFrame, ['aurora', 'slab', 'island', 'fold', 'tablet', 'frameless'], 'aurora'),
    frameFinish: oneOf(o.frameFinish, ['graphite', 'sage', 'sand', 'sky', 'blush'], 'graphite')
  };
}

/**
 * Build the argument list for a mirroring session.
 * Pure function: no I/O, fully unit-tested.
 */
function buildSessionArgs(serial, input = {}, title) {
  if (!isSerial(serial)) throw new Error('Invalid device serial');
  const o = normalizeOptions(input);
  const args = [`--serial=${serial.trim()}`];

  if (o.maxSize > 0) args.push(`--max-size=${o.maxSize}`);
  args.push(`--video-bit-rate=${o.bitRate}M`);
  if (o.maxFps > 0) args.push(`--max-fps=${o.maxFps}`);
  args.push(`--video-codec=${o.codec}`);

  if (o.audio) args.push(`--audio-bit-rate=${o.audioBitRate}K`);
  else args.push('--no-audio');

  if (o.stayAwake) args.push('--stay-awake');
  if (o.turnScreenOff) args.push('--turn-screen-off');
  if (o.alwaysOnTop) args.push('--always-on-top');
  if (o.fullscreen) args.push('--fullscreen');
  if (o.showTouches) args.push('--show-touches');
  if (o.viewOnly) args.push('--no-control');
  if (o.powerOffOnClose) args.push('--power-off-on-close');
  if (o.disableScreensaver) args.push('--disable-screensaver');

  if (!o.viewOnly) {
    args.push(`--keyboard=${o.keyboard}`);
    args.push(`--mouse=${o.mouse}`);
  }

  if (o.record && o.recordPath) args.push(`--record=${o.recordPath}`);
  args.push(`--window-title=${title || 'Phonect'}`);

  return args;
}

const KEY_EVENTS = {
  home: '3',
  back: '4',
  recents: '187',
  power: '26',
  volumeUp: '24',
  volumeDown: '25',
  mute: '164',
  menu: '82',
  wake: '224',
  sleep: '223'
};

module.exports = { buildSessionArgs, normalizeOptions, KEY_EVENTS };
