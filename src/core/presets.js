'use strict';

const PRESETS = {
  balanced: {
    id: 'balanced',
    name: 'Balanced',
    hint: 'Smooth everyday mirroring',
    options: { maxSize: 1280, bitRate: 8, maxFps: 60, codec: 'h264', audio: true }
  },
  quality: {
    id: 'quality',
    name: 'Quality',
    hint: 'Sharpest picture, more bandwidth',
    options: { maxSize: 1920, bitRate: 16, maxFps: 60, codec: 'h264', audio: true }
  },
  performance: {
    id: 'performance',
    name: 'Performance',
    hint: 'Light on slow Wi-Fi and older PCs',
    options: { maxSize: 960, bitRate: 4, maxFps: 30, codec: 'h264', audio: false }
  },
  gaming: {
    id: 'gaming',
    name: 'Gaming',
    hint: 'Low latency, high frame rate',
    options: { maxSize: 1280, bitRate: 12, maxFps: 90, codec: 'h264', audio: true }
  }
};

const DEFAULT_OPTIONS = {
  preset: 'balanced',
  maxSize: 1280,
  bitRate: 8,
  maxFps: 60,
  codec: 'h264',
  audio: true,
  audioBitRate: 128,
  audioVolume: 80,
  audioMuted: false,
  clipboardSync: true,
  stayAwake: true,
  turnScreenOff: false,
  alwaysOnTop: false,
  fullscreen: false,
  showTouches: false,
  viewOnly: false,
  powerOffOnClose: false,
  disableScreensaver: true,
  keyboard: 'sdk',
  mouse: 'sdk',
  record: false,
  recordPath: '',
  deviceFrame: 'aurora',
  frameFinish: 'graphite'
};

module.exports = { PRESETS, DEFAULT_OPTIONS };
