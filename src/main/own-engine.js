'use strict';

// Phonect's own proprietary mirroring engine (engine-src/) — the only
// mirroring engine in Phonect. The stream renders inside the app's
// device frame next to the emulator panel. See engine-src/README.md.

const fs = require('node:fs');
const path = require('node:path');
const { OwnEngineClient } = require('../../engine-src/host/client');
const { extractSpsPps, avcCFromSpsPps, codecStringFromSps, annexBToAvcc } =
  require('../../engine-src/host/annexb');
const { findServerJar, jarCandidates, MISSING_ERROR } = require('../core/server-jar');

function ownEngineEnabled(env = process.env) {
  return true; // only engine — no third-party fallback
}

function serverJarPath(app, userDataDir) {
  const opts = { app, userDataDir };
  return findServerJar(opts) || jarCandidates(opts).pop();
}

class OwnEngineSession {
  constructor({ app, adbPath, log }) {
    this.app = app;
    this.adbPath = adbPath;
    this.log = log || (() => {});
    this.client = null;
    this.serial = null;
    this.startedAt = null;
    this.description = null;
    this.codec = null;
  }

  async start(serial, options, onEvent, jarPath) {
    if (this.client) return { ok: false, error: 'A session is already running. Stop it first.' };
    const jar = jarPath || serverJarPath(this.app);
    if (!fs.existsSync(jar)) {
      // main.js restores the jar automatically before calling start();
      // reaching here means that restore already failed.
      return { ok: false, error: MISSING_ERROR };
    }
    const client = new OwnEngineClient({
      adbPath: this.adbPath,
      serial,
      serverJarPath: jar,
      maxSize: options && options.maxSize ? Number(options.maxSize) : 1280,
      // Settings store bitrate in Mbps (slider 1-32); the engine wants bps.
      bitRate: options && options.bitRate
        ? (Number(options.bitRate) < 1000 ? Number(options.bitRate) * 1000000 : Number(options.bitRate))
        : 8000000,
      fps: options && options.maxFps ? Number(options.maxFps) : 60,
      audio: !options || options.audio !== false,
      clipboard: !options || options.clipboardSync !== false,
      log: this.log
    });
    this.client = client;
    this.serial = serial;
    this.startedAt = Date.now();

    let resolveHello;
    const helloSeen = new Promise((resolve) => { resolveHello = resolve; });
    client.on('hello', (hello) => { resolveHello(hello); onEvent({ type: 'own-hello', ...hello }); });
    client.on('audio', ({ sampleRate, channels, pcm, ptsMicros }) => onEvent({ type: 'own-audio', sampleRate, channels, ptsMicros, data: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) }));
    client.on('clipboard', (text) => onEvent({ type: 'own-clipboard', text }));
    client.on('log', (line) => onEvent({ type: 'log', line: `[phonect-engine] ${line}` }));
    client.on('video', ({ data, keyframe, config, ptsMicros }) => {
      try {
        const { sps, pps } = extractSpsPps(data);
        if (sps && pps) {
          this.description = avcCFromSpsPps(sps, pps);
          this.codec = codecStringFromSps(sps);
        }
        if (config && !keyframe) return; // config-only packet; description captured above
        onEvent({
          type: 'own-frame',
          keyframe: Boolean(keyframe),
          ptsMicros,
          codec: this.codec,
          description: keyframe && this.description
            ? this.description.buffer.slice(
                this.description.byteOffset,
                this.description.byteOffset + this.description.byteLength)
            : null,
          data: (() => {
            const avcc = annexBToAvcc(data);
            return avcc.buffer.slice(avcc.byteOffset, avcc.byteOffset + avcc.byteLength);
          })()
        });
      } catch (err) {
        this.log(`own-engine frame error: ${err.message}`);
      }
    });
    client.on('disconnect', ({ error, willReconnect }) => {
      onEvent({ type: 'log', line: `[phonect-engine] disconnected: ${error}${willReconnect ? ' (reconnecting…)' : ''}` });
    });
    client.on('close', () => {
      const wasLive = this.live;
      if (this.client === client) { this.client = null; this.serial = null; this.live = false; }
      // A failed start also closes; don't tell the UI the session
      // ended when main.js is about to fall back to the external window.
      if (wasLive) onEvent({ type: 'closed', code: 0 });
    });

    try {
      await client.start();
      // TCP up is not enough: only call it started once the server
      // actually streams (HELLO). Otherwise main.js falls back to
      // the external window instead of leaving a black frame.
      const hello = await Promise.race([
        helloSeen,
        new Promise((resolve) => setTimeout(() => resolve(null), 12000))
      ]);
      if (!hello) {
        const tail = (client.lastServerLogs || []).slice(-3).join(' | ');
        throw new Error('no video stream from the phone within 12s'
          + (tail ? `; server said: ${tail}` : '; server sent no log lines'));
      }
      this.live = true;
      return { ok: true, engine: 'phonect-own', inApp: true };
    } catch (err) {
      await client.stop().catch(() => {});
      if (this.client === client) { this.client = null; this.serial = null; }
      return { ok: false, error: `Phonect engine failed to start: ${err.message}` };
    }
  }

  async stop() {
    const client = this.client;
    this.client = null;
    this.serial = null;
    if (client) await client.stop().catch(() => {});
    return { ok: true };
  }

  info() {
    return this.client
      ? { running: true, serial: this.serial, startedAt: this.startedAt, engine: 'phonect-own' }
      : { running: false };
  }

  control(msg) {
    if (!this.client || !msg) return { ok: false, error: 'No Phonect engine session.' };
    switch (msg.kind) {
      case 'touch': this.client.sendTouch(msg); break;
      case 'key': this.client.sendKey(msg); break;
      case 'text': this.client.sendText(String(msg.text || '')); break;
      case 'scroll': this.client.sendScroll(msg); break;
      case 'clipboard': this.client.sendClipboard(String(msg.text || '')); break;
      default: return { ok: false, error: 'Unknown control message.' };
    }
    return { ok: true };
  }
}

module.exports = { OwnEngineSession, ownEngineEnabled, serverJarPath };
