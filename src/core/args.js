'use strict';

const { clampInt, oneOf } = require('./validate');
const { DEFAULT_OPTIONS } = require('./presets');

function normalizeOptions(input = {}) {
  const o = { ...DEFAULT_OPTIONS, ...(input || {}) };
  return {
    ...o,
    maxSize: clampInt(o.maxSize, 0, 3840, DEFAULT_OPTIONS.maxSize),
    bitRate: clampInt(o.bitRate, 1, 64, DEFAULT_OPTIONS.bitRate),
    maxFps: clampInt(o.maxFps, 0, 240, DEFAULT_OPTIONS.maxFps),
    audioBitRate: clampInt(o.audioBitRate, 32, 512, DEFAULT_OPTIONS.audioBitRate),
    codec: 'h264', // proprietary engine currently encodes H.264 only
    keyboard: oneOf(o.keyboard, ['sdk', 'uhid', 'aoa', 'disabled'], 'sdk'),
    mouse: oneOf(o.mouse, ['sdk', 'uhid', 'aoa', 'disabled'], 'sdk'),
    audio: Boolean(o.audio),
    audioVolume: clampInt(o.audioVolume, 0, 100, DEFAULT_OPTIONS.audioVolume),
    audioMuted: Boolean(o.audioMuted),
    clipboardSync: o.clipboardSync !== false,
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

module.exports = { normalizeOptions, KEY_EVENTS };
