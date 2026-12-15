'use strict';

// Phonect's own clean-room mirroring engine (engine-src/). This is the
// DEFAULT mirroring path: the stream renders inside the app's device
// frame next to the emulator panel. If it fails to start, main.js
// falls back to the bundled engine's external window and tells the
// user. Set PHONECT_OWN_ENGINE=0 to skip straight to the bundled
// engine. See engine-src/README.md.

const fs = require('node:fs');
const path = require('node:path');
const { OwnEngineClient } = require('../../engine-src/host/client');
const { extractSpsPps, avcCFromSpsPps, codecStringFromSps, annexBToAvcc } =
  require('../../engine-src/host/annexb');

function ownEngineEnabled(env = process.env) {
  return env.PHONECT_OWN_ENGINE !== '0';
}

function serverJarPath(app) {
  const candidates = [];
  if (process.env.PHONECT_SERVER_JAR) candidates.push(process.env.PHONECT_SERVER_JAR);
  if (app && app.isPackaged) {
    candidates.push(path.join(process.resourcesPath, 'engine', 'phonect-server.jar'));
  }
  candidates.push(path.join(__dirname, '..', '..', 'engine-src', 'dist', 'phonect-server.jar'));
  return candidates.find((p) => fs.existsSync(p)) || candidates[candidates.length - 1];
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

  async start(serial, options, onEvent) {
    if (this.client) return { ok: false, error: 'A session is already running. Stop it first.' };
    const jar = serverJarPath(this.app);
    if (!fs.existsSync(jar)) {
      return { ok: false, error: 'Phonect engine server not built. Run engine-src/build-server.sh.' };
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
      log: this.log
    });
    this.client = client;
    this.serial = serial;
    this.startedAt = Date.now();

    let resolveHello;
    const helloSeen = new Promise((resolve) => { resolveHello = resolve; });
    client.on('hello', (hello) => { resolveHello(hello); onEvent({ type: 'own-hello', ...hello }); });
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
      // ended when main.js is about to fall back to the bundled engine.
      if (wasLive) onEvent({ type: 'closed', code: 0 });
    });

    try {
      await client.start();
      // TCP up is not enough: only call it started once the server
      // actually streams (HELLO). Otherwise main.js falls back to
      // the bundled engine instead of leaving a black frame.
      const hello = await Promise.race([
        helloSeen,
        new Promise((resolve) => setTimeout(() => resolve(null), 12000))
      ]);
      if (!hello) throw new Error('no video stream from the phone within 12s');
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
      default: return { ok: false, error: 'Unknown control message.' };
    }
    return { ok: true };
  }
}

module.exports = { OwnEngineSession, ownEngineEnabled, serverJarPath };
