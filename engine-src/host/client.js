'use strict';

/**
 * Host client for the phonect mirroring engine.
 *
 * Clean-room, original implementation. The client owns the whole
 * device session lifecycle:
 *
 *   1. remove any stale adb forward on our local port (left behind
 *      by a crashed previous run — otherwise `adb forward` fails
 *      with "cannot bind listener" and the session never starts),
 *   2. push the server jar to /data/local/tmp/,
 *   3. set up `adb forward tcp:<local> tcp:<device>`,
 *   4. spawn the server via `adb shell ... app_process`,
 *   5. connect to 127.0.0.1:<local> with retries while the server
 *      comes up, then speak the protocol in protocol.js.
 *
 * Robustness behaviour:
 *
 * - Unexpected socket drop: by default the client reconnects with
 *   exponential backoff (configurable, can be disabled). A
 *   reconnect is a full session restart — old server process
 *   killed, stale forward removed and re-added, server respawned —
 *   but the jar is not re-pushed (it is already on the device).
 *   The attempt counter resets once a HELLO arrives, so a server
 *   that accepts TCP but never speaks does not reset the backoff.
 * - HELLO may be re-sent at any time (rotation / resize). Every
 *   HELLO emits 'hello' again with the new geometry; a 'resize'
 *   event is additionally emitted when dimensions or codec change.
 * - Backpressure: send methods return the socket's write() result.
 *   When the socket buffer is over the high-water mark, stale
 *   input that is worthless if delayed (touch MOVE, SCROLL) is
 *   dropped instead of queueing latency; discrete input (down/up,
 *   keys, text) is never dropped. pause()/resume() let the
 *   renderer apply backpressure to the incoming video stream.
 * - Clean shutdown: stop() is idempotent, cancels any pending
 *   reconnect, destroys the socket, terminates the spawned
 *   `adb shell` child (SIGTERM, escalating to SIGKILL), and
 *   removes the adb forward. Note that killing the local adb
 *   client does not by itself guarantee the on-device process
 *   dies; the server is expected to exit when its socket closes,
 *   which is why the socket is destroyed first.
 * - 'error' is only emitted when a listener is attached
 *   (EventEmitter throws on an unlistened 'error'); failures are
 *   always logged and also surfaced via 'disconnect' /
 *   'reconnecting' / 'close'.
 *
 * Events:
 *   'hello'        (hello object)   every HELLO, incl. re-sends
 *   'resize'       (hello object)   HELLO with changed geometry
 *   'video'        ({data, keyframe, config, ptsMicros, flags})
 *   'log'          (string)         server LOG frame / server output
 *   'pong'         ({ptsMicros, rttMs})
 *   'disconnect'   ({error, willReconnect})
 *   'reconnecting' ({attempt, delayMs, error})
 *   'reconnected'  ({attempt})
 *   'drain'        ()               socket buffer drained
 *   'error'        (Error)
 *   'close'        ()               terminal: stopped, or dropped
 *                                   with no (more) reconnects
 *
 * The adb/socket primitives can be injected via `deps`
 * ({spawn, execFile, createConnection}) so the lifecycle —
 * including reconnect — is testable without a device.
 */

const { EventEmitter } = require('node:events');
const net = require('node:net');
const { spawn: defaultSpawn, execFile: defaultExecFile } = require('node:child_process');

const {
  TYPE,
  VIDEO_FLAG,
  TOUCH_ACTION,
  FrameParser,
  touchPacket,
  keyPacket,
  textPacket,
  scrollPacket,
  pingPacket,
  parseHello,
} = require('./protocol');

const REMOTE_JAR_PATH = '/data/local/tmp/phonect-server.jar';
const SERVER_MAIN_CLASS = 'com.phonect.engine.server.Main';

// Conservative adb serial: USB serials, "emulator-5554", and
// "host:port" for Wi-Fi devices. No whitespace or shell
// metacharacters, and no leading '-' (which adb would read as a
// flag). We never run through a local shell, but the serial is
// also forwarded into the device shell command line by adb, so
// strictness here is cheap insurance.
const SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function positiveInt(value, fallback, name, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new RangeError(`${name} must be an integer in [1, ${max}], got ${value}`);
  }
  return value;
}

function nonNegativeNumber(value, fallback, name) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative number, got ${value}`);
  }
  return value;
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

class OwnEngineClient extends EventEmitter {
  constructor(options = {}) {
    super();
    const {
      adbPath = 'adb',
      serial,
      serverJarPath,
      localPort = 27183,
      devicePort = 27183,
      maxSize = 1920,
      bitRate = 8_000_000,
      fps = 60,
      log,
      reconnect = true,
      reconnectInitialDelayMs = 500,
      reconnectMaxDelayMs = 8_000,
      reconnectMaxAttempts = Infinity,
      connectTimeoutMs = 10_000,
      connectRetryDelayMs = 150,
      highWaterMarkBytes = 256 * 1024,
      deps = {},
    } = options;

    if (typeof serial !== 'string' || !SERIAL_PATTERN.test(serial)) {
      throw new TypeError(`serial must match ${SERIAL_PATTERN}, got ${JSON.stringify(serial)}`);
    }
    if (typeof serverJarPath !== 'string' || serverJarPath.length === 0) {
      throw new TypeError('serverJarPath must be a non-empty string');
    }
    if (typeof adbPath !== 'string' || adbPath.length === 0) {
      throw new TypeError('adbPath must be a non-empty string');
    }

    this.adbPath = adbPath;
    this.serial = serial;
    this.serverJarPath = serverJarPath;
    this.localPort = positiveInt(localPort, 27183, 'localPort', 65535);
    this.devicePort = positiveInt(devicePort, 27183, 'devicePort', 65535);
    this.maxSize = positiveInt(maxSize, 1920, 'maxSize');
    this.bitRate = positiveInt(bitRate, 8_000_000, 'bitRate');
    this.fps = positiveInt(fps, 60, 'fps', 1000);
    this._logOption = log;

    this.reconnect = reconnect !== false;
    this.reconnectInitialDelayMs = nonNegativeNumber(
      reconnectInitialDelayMs, 500, 'reconnectInitialDelayMs',
    );
    this.reconnectMaxDelayMs = nonNegativeNumber(
      reconnectMaxDelayMs, 8_000, 'reconnectMaxDelayMs',
    );
    if (reconnectMaxAttempts !== Infinity
        && (!Number.isInteger(reconnectMaxAttempts) || reconnectMaxAttempts < 0)) {
      throw new RangeError(
        `reconnectMaxAttempts must be a non-negative integer or Infinity, got ${reconnectMaxAttempts}`,
      );
    }
    this.reconnectMaxAttempts = reconnectMaxAttempts;
    this.connectTimeoutMs = positiveInt(connectTimeoutMs, 10_000, 'connectTimeoutMs');
    this.connectRetryDelayMs = nonNegativeNumber(
      connectRetryDelayMs, 150, 'connectRetryDelayMs',
    );
    this.highWaterMarkBytes = nonNegativeNumber(
      highWaterMarkBytes, 256 * 1024, 'highWaterMarkBytes',
    );

    this._spawn = deps.spawn || defaultSpawn;
    this._execFile = deps.execFile || defaultExecFile;
    this._createConnection = deps.createConnection
      || ((port, host) => net.createConnection(port, host));

    this.state = 'idle'; // idle|starting|connected|reconnecting|stopping|stopped
    this.hello = null;
    this.stats = {
      framesReceived: 0,
      videoFrames: 0,
      bytesReceived: 0,
      droppedInputs: 0,
      reconnects: 0,
    };

    this._socket = null;
    this._child = null;
    this._parser = new FrameParser();
    this._forwardActive = false;
    this._startPromise = null;
    this._stopPromise = null;
    this._generation = 0; // bumped by stop() to cancel in-flight work
    this._intentionalClose = false;
    this._closeEmitted = false;
    this._reconnectTimer = null;
    this._reconnectAttempt = 0;
    this._lastSocketError = null;
    this._childExitInfo = null;
    this._lastPingPts = null;
    this.lastServerLogs = [];
  }

  get connected() {
    return this._socket !== null && !this._socket.destroyed;
  }

  _log(level, message) {
    const sink = this._logOption;
    if (!sink) return;
    try {
      if (typeof sink === 'function') sink(level, message);
      else if (sink === true) console.error(`[phonect-engine:${level}] ${message}`);
      else if (typeof sink[level] === 'function') sink[level](message);
      else if (typeof sink.log === 'function') sink.log(message);
    } catch {
      // A broken logger must never break the session.
    }
  }

  _rememberServerLog(line) {
    this.lastServerLogs.push(line);
    if (this.lastServerLogs.length > 20) this.lastServerLogs.shift();
  }

  _emitError(err) {
    this._log('error', err && err.message ? err.message : String(err));
    if (this.listenerCount('error') > 0) this.emit('error', err);
  }

  _emitCloseOnce() {
    if (this._closeEmitted) return;
    this._closeEmitted = true;
    this.emit('close');
  }

  // ------------------------------------------------------------ lifecycle

  /**
   * Push the jar, forward the port, spawn the server, and connect.
   * Resolves once the TCP connection is up; wait for 'hello' for
   * the stream geometry. Rejects (after cleaning up the forward
   * and child) if the initial session cannot be established —
   * reconnect/backoff applies to drops of an established session,
   * not to a device that was never reachable. Calling start()
   * again while running returns the same promise. If stop() is
   * called while start() is in flight, start() rejects.
   */
  start() {
    if (this._startPromise) return this._startPromise;
    this._intentionalClose = false;
    this._closeEmitted = false;
    this._stopPromise = null;
    this._reconnectAttempt = 0;
    const generation = this._generation;
    this.state = 'starting';
    this._startPromise = (async () => {
      try {
        await this._bringUp(generation, { pushJar: true });
        this.state = 'connected';
      } catch (err) {
        await this._cleanupSession().catch(() => {});
        if (this.state !== 'stopped') this.state = 'idle';
        this._startPromise = null;
        throw err;
      }
    })();
    return this._startPromise;
  }

  /**
   * Idempotent clean shutdown. Safe to call when never started,
   * while starting, while reconnecting, or repeatedly.
   */
  stop() {
    if (this._stopPromise) return this._stopPromise;
    const wasActive = this.state !== 'idle' && this.state !== 'stopped';
    this._intentionalClose = true;
    this._generation += 1;
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this.state = 'stopping';
    this._stopPromise = (async () => {
      const socket = this._socket;
      this._socket = null;
      if (socket) {
        try { socket.destroy(); } catch { /* already gone */ }
      }
      await this._cleanupSession().catch(() => {});
      this.state = 'stopped';
      this._startPromise = null;
      if (wasActive) this._emitCloseOnce();
    })();
    return this._stopPromise;
  }

  _checkGeneration(generation) {
    if (generation !== this._generation || this._intentionalClose) {
      const err = new Error('phonect engine client stopped during startup');
      err.code = 'ERR_PHONECT_STOPPED';
      throw err;
    }
  }

  /**
   * One full session bring-up: stale-forward cleanup, optional jar
   * push, forward, server spawn, TCP connect with retries.
   */
  async _bringUp(generation, { pushJar }) {
    // A previous crashed run may have left our forward bound;
    // removing first (ignoring "not found") makes start idempotent.
    await this._removeForward();
    this._checkGeneration(generation);

    if (pushJar) {
      await this._execAdb(['push', this.serverJarPath, REMOTE_JAR_PATH]);
      this._checkGeneration(generation);
    }

    await this._execAdb(['forward', `tcp:${this.localPort}`, `tcp:${this.devicePort}`]);
    this._forwardActive = true;
    this._checkGeneration(generation);

    this._childExitInfo = null;
    this._spawnServer();
    this._checkGeneration(generation);

    const { socket, frames } = await this._connectWithRetry(generation);
    this._checkGeneration(generation);
    this._attachSocket(socket, frames);
  }

  async _cleanupSession() {
    await this._killChild();
    if (this._forwardActive) {
      this._forwardActive = false;
      await this._removeForward();
    }
  }

  // ------------------------------------------------------------ adb helpers

  _execAdb(args) {
    const fullArgs = ['-s', this.serial, ...args];
    return new Promise((resolve, reject) => {
      this._execFile(
        this.adbPath,
        fullArgs,
        { windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            const detail = String(stderr || stdout || '').trim();
            reject(new Error(
              `adb ${args.join(' ')} failed: ${err.message}${detail ? ` — ${detail}` : ''}`,
            ));
          } else {
            resolve(String(stdout || ''));
          }
        },
      );
    });
  }

  async _removeForward() {
    try {
      await this._execAdb(['forward', '--remove', `tcp:${this.localPort}`]);
    } catch (err) {
      // Expected when no forward exists; never fatal.
      this._log('debug', `forward --remove: ${err.message}`);
    }
    this._forwardActive = false;
  }

  _spawnServer() {
    const args = [
      '-s', this.serial,
      'shell',
      `CLASSPATH=${REMOTE_JAR_PATH}`,
      'app_process',
      '/',
      SERVER_MAIN_CLASS,
      `port=${this.devicePort}`,
      `maxSize=${this.maxSize}`,
      `bitRate=${this.bitRate}`,
      `fps=${this.fps}`,
    ];
    this._log('info', `spawning engine server on ${this.serial} (port ${this.devicePort})`);
    const child = this._spawn(this.adbPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this._child = child;

    const forwardLines = (stream, level) => {
      if (!stream || typeof stream.on !== 'function') return;
      let pending = '';
      stream.on('data', (chunk) => {
        pending += chunk.toString('utf8');
        let idx;
        while ((idx = pending.indexOf('\n')) >= 0) {
          const line = pending.slice(0, idx).replace(/\r$/, '');
          pending = pending.slice(idx + 1);
          if (line.length > 0) {
            this._rememberServerLog(line);
            this._log(level, `server: ${line}`);
            this.emit('log', line);
          }
        }
        // Guard against a server spewing without newlines.
        if (pending.length > 64 * 1024) pending = pending.slice(-1024);
      });
    };
    forwardLines(child.stdout, 'info');
    forwardLines(child.stderr, 'warn');

    let exitHandled = false;
    const onExit = (info) => {
      if (exitHandled) return;
      exitHandled = true;
      if (this._child === child) this._child = null;
      this._childExitInfo = info;
      if (this._intentionalClose) return;
      this._log('warn', `engine server process ended (${info.description})`);
      // The server is gone; if TCP still looks open it is a
      // half-open corpse. Destroying the socket routes us through
      // the normal disconnect/reconnect path.
      if (this._socket) {
        try { this._socket.destroy(); } catch { /* already gone */ }
      }
    };
    child.on('error', (err) => onExit({ error: err, description: `spawn error: ${err.message}` }));
    child.on('exit', (code, signal) => onExit({
      code,
      signal,
      description: signal ? `signal ${signal}` : `exit code ${code}`,
    }));
  }

  async _killChild() {
    const child = this._child;
    if (!child) return;
    this._child = null;
    if (child.exitCode !== null && child.exitCode !== undefined) return;
    const exited = new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      if (typeof child.once === 'function') {
        child.once('exit', finish);
        child.once('error', finish);
      }
      setTimeout(finish, 2000).unref?.();
    });
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
    const graceful = await Promise.race([
      exited.then(() => true),
      sleep(1200).then(() => false),
    ]);
    if (!graceful) {
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
      await Promise.race([exited, sleep(500)]);
    }
  }

  // ------------------------------------------------------------ socket

  /**
   * Connect AND handshake. A bare TCP connect proves nothing here:
   * `adb forward` accepts the local connection immediately, before
   * the on-device server (a JVM started via app_process, hundreds
   * of ms) is listening, then closes it when the device port
   * refuses. Treating that local accept as an established session
   * made every start "disconnect" and respawn the server in a
   * loop. So an attempt only succeeds once a real protocol frame
   * arrives (the server sends a LOG frame on accept; we also PING
   * and accept PONG). Attempts that close early are retried
   * against the SAME server process and forward — no respawn.
   */
  _connectWithRetry(generation) {
    const deadline = Date.now() + this.connectTimeoutMs;
    const attempt = (attemptDeadline) => new Promise((resolve, reject) => {
      let settled = false;
      const parser = new FrameParser();
      const socket = this._createConnection(this.localPort, '127.0.0.1');
      const timer = setTimeout(() => {
        fail(new Error('no frame from engine server (handshake timeout)'));
      }, Math.max(1, attemptDeadline - Date.now()));
      const cleanup = () => {
        clearTimeout(timer);
        socket.removeListener('error', fail);
        socket.removeListener('close', onClose);
        socket.removeListener('data', onData);
        socket.removeListener('connect', onConnect);
      };
      const fail = (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        try { socket.destroy(); } catch { /* ignore */ }
        reject(err);
      };
      const onClose = () => fail(new Error(
        'connection closed before engine server handshake '
        + '(adb forward accepted locally but device port not ready yet)',
      ));
      const onData = (chunk) => {
        let frames;
        try {
          frames = parser.push(chunk);
        } catch (err) {
          fail(err);
          return;
        }
        if (frames.length === 0 || settled) return;
        settled = true;
        cleanup();
        resolve({ socket, frames });
      };
      const onConnect = () => {
        try { socket.write(pingPacket(Date.now() * 1000)); } catch { /* close will fire */ }
      };
      socket.once('error', fail);
      socket.once('close', onClose);
      socket.on('data', onData);
      socket.once('connect', onConnect);
    });

    return (async () => {
      let lastError = null;
      for (;;) {
        this._checkGeneration(generation);
        if (this._childExitInfo) {
          throw new Error(
            `engine server exited before accepting a connection (${this._childExitInfo.description})`
            + (this.lastServerLogs.length
              ? `; last server log: ${this.lastServerLogs[this.lastServerLogs.length - 1]}`
              : ''),
          );
        }
        try {
          // Per-attempt cap: a half-open adb forward must not eat
          // the whole budget; retrying is cheap and the server
          // keeps starting in the meantime.
          return await attempt(Math.min(deadline, Date.now() + 2500));
        } catch (err) {
          lastError = err;
          this._log('debug', `handshake attempt failed: ${err.message}`);
        }
        if (Date.now() >= deadline) break;
        await sleep(Math.min(this.connectRetryDelayMs, Math.max(0, deadline - Date.now())));
      }
      throw new Error(
        `could not handshake with engine server at 127.0.0.1:${this.localPort} `
        + `within ${this.connectTimeoutMs}ms`
        + (lastError ? `: ${lastError.message}` : '')
        + (this.lastServerLogs.length
          ? `; last server log: ${this.lastServerLogs[this.lastServerLogs.length - 1]}`
          : ''),
      );
    })();
  }

  _attachSocket(socket, initialFrames = []) {
    this._socket = socket;
    this._parser.reset();
    this._lastSocketError = null;
    if (typeof socket.setNoDelay === 'function') socket.setNoDelay(true);
    if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(true, 10_000);

    socket.on('data', (chunk) => {
      if (socket !== this._socket) return;
      this.stats.bytesReceived += chunk.length;
      let frames;
      try {
        frames = this._parser.push(chunk);
      } catch (err) {
        // Corrupt / wrong-protocol stream. The parser deliberately
        // does not resync (see protocol.js); drop and reconnect.
        // The error rides the disconnect path so it is surfaced
        // exactly once, not here and again on close.
        this._lastSocketError = err;
        this._log('error', `protocol error: ${err.message}`);
        try { socket.destroy(); } catch { /* ignore */ }
        return;
      }
      for (const frame of frames) this._dispatch(frame);
    });
    socket.on('error', (err) => {
      // 'close' always follows; record and let close drive policy
      // so listeners see one disconnect, not error+close pairs.
      this._lastSocketError = err;
      this._log('warn', `socket error: ${err.message}`);
    });
    socket.on('drain', () => this.emit('drain'));
    socket.on('close', () => this._onSocketClose(socket));
    for (const frame of initialFrames) this._dispatch(frame);
  }

  _onSocketClose(socket) {
    if (socket !== this._socket) return;
    this._socket = null;
    this._parser.reset();
    if (this._intentionalClose) return; // stop() emits 'close'

    const error = this._lastSocketError
      || new Error('connection to engine server closed');
    this._lastSocketError = null;
    const willReconnect = this.reconnect
      && this._reconnectAttempt < this.reconnectMaxAttempts;
    this.emit('disconnect', { error, willReconnect });
    if (willReconnect) {
      this._scheduleReconnect(error);
    } else {
      this._finishAfterDrop(error);
    }
  }

  _scheduleReconnect(error) {
    this._reconnectAttempt += 1;
    const attempt = this._reconnectAttempt;
    const delayMs = Math.min(
      this.reconnectMaxDelayMs,
      this.reconnectInitialDelayMs * 2 ** (attempt - 1),
    );
    this.state = 'reconnecting';
    this._log('warn', `reconnect attempt ${attempt} in ${delayMs}ms (${error.message})`);
    this.emit('reconnecting', { attempt, delayMs, error });
    const generation = this._generation;
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._reconnect(generation, attempt).catch((err) => this._emitError(err));
    }, delayMs);
  }

  async _reconnect(generation, attempt) {
    if (generation !== this._generation || this._intentionalClose) return;
    try {
      // The server process survives a host disconnect (it accepts
      // the next connection), so first reconnect the socket only —
      // killing/respawning the server on every drop caused the
      // listen/close loop. Full respawn only if socket reconnect
      // fails (server actually dead).
      try {
        const { socket, frames } = await this._connectWithRetry(generation);
        this._checkGeneration(generation);
        this._attachSocket(socket, frames);
      } catch (socketErr) {
        if (generation !== this._generation || this._intentionalClose) throw socketErr;
        this._log('warn', `socket reconnect failed (${socketErr.message}); respawning server`);
        await this._killChild();
        this._childExitInfo = null;
        await this._bringUp(generation, { pushJar: false });
      }
    } catch (err) {
      if (generation !== this._generation || this._intentionalClose) return;
      await this._cleanupSession().catch(() => {});
      if (this.reconnect && this._reconnectAttempt < this.reconnectMaxAttempts) {
        this._scheduleReconnect(err);
      } else {
        this._finishAfterDrop(err);
      }
      return;
    }
    if (generation !== this._generation || this._intentionalClose) return;
    this.state = 'connected';
    this.stats.reconnects += 1;
    this._log('info', `reconnected (attempt ${attempt})`);
    this.emit('reconnected', { attempt });
  }

  _finishAfterDrop(error) {
    this.state = 'idle';
    this._startPromise = null;
    this._cleanupSession()
      .catch(() => {})
      .then(() => {
        this._emitError(error);
        this._emitCloseOnce();
      });
  }

  _dispatch(frame) {
    this.stats.framesReceived += 1;
    switch (frame.type) {
      case TYPE.HELLO: {
        let hello;
        try {
          hello = parseHello(frame.payload);
        } catch (err) {
          this._lastSocketError = err;
          this._log('error', `invalid HELLO: ${err.message}`);
          if (this._socket) {
            try { this._socket.destroy(); } catch { /* ignore */ }
          }
          return;
        }
        const previous = this.hello;
        this.hello = hello;
        // A speaking server proves the session is healthy; the
        // next drop starts backoff from the beginning again.
        this._reconnectAttempt = 0;
        this._log('info', `hello ${hello.width}x${hello.height} ${hello.codec} fps=${hello.fps}`);
        this.emit('hello', hello);
        if (previous && (previous.width !== hello.width
            || previous.height !== hello.height
            || previous.codec !== hello.codec)) {
          this.emit('resize', hello);
        }
        break;
      }
      case TYPE.VIDEO:
        this.stats.videoFrames += 1;
        this.emit('video', {
          data: frame.payload,
          keyframe: (frame.flags & VIDEO_FLAG.KEYFRAME) !== 0,
          config: (frame.flags & VIDEO_FLAG.CODEC_CONFIG) !== 0,
          ptsMicros: frame.ptsMicros,
          flags: frame.flags,
        });
        break;
      case TYPE.LOG: {
        const line = frame.payload.toString('utf8').replace(/\r?\n$/, '');
        this._rememberServerLog(line);
        this.emit('log', line);
        break;
      }
      case TYPE.PONG: {
        let rttMs = null;
        if (frame.ptsMicros > 0) {
          const diffMicros = Date.now() * 1000 - frame.ptsMicros;
          if (diffMicros >= 0 && diffMicros < 60_000_000) rttMs = diffMicros / 1000;
        }
        this.emit('pong', { ptsMicros: frame.ptsMicros, rttMs });
        break;
      }
      default:
        // Forward compatibility: ignore frame types we do not know
        // rather than tearing down a working session.
        this._log('warn', `ignoring unknown frame type ${frame.type}`);
    }
  }

  // ------------------------------------------------------------ sending

  _send(packet, { droppable = false } = {}) {
    const socket = this._socket;
    if (!socket || socket.destroyed) {
      this._log('warn', 'dropping input: not connected');
      return false;
    }
    if (droppable && (socket.writableLength || 0) > this.highWaterMarkBytes) {
      // A delayed move/scroll is worse than a dropped one: it
      // would replay stale pointer positions after the backlog
      // clears. Discrete events are never dropped this way.
      this.stats.droppedInputs += 1;
      return false;
    }
    try {
      return socket.write(packet);
    } catch (err) {
      this._emitError(err);
      return false;
    }
  }

  /** @returns {boolean} false when disconnected, dropped, or backpressured */
  sendTouch(touch) {
    const packet = touchPacket(touch); // throws on invalid input
    const action = (touch && touch.action) ?? TOUCH_ACTION.DOWN;
    return this._send(packet, { droppable: action === TOUCH_ACTION.MOVE });
  }

  sendKey(key) {
    return this._send(keyPacket(key));
  }

  sendText(text) {
    if (typeof text !== 'string' || text.length === 0) return false;
    return this._send(textPacket(text));
  }

  sendScroll(scroll) {
    return this._send(scrollPacket(scroll), { droppable: true });
  }

  ping() {
    const ptsMicros = Date.now() * 1000;
    this._lastPingPts = ptsMicros;
    return this._send(pingPacket(ptsMicros));
  }

  /** Apply renderer backpressure to the incoming stream. */
  pause() {
    if (this._socket && typeof this._socket.pause === 'function') this._socket.pause();
  }

  resume() {
    if (this._socket && typeof this._socket.resume === 'function') this._socket.resume();
  }
}

module.exports = {
  OwnEngineClient,
  REMOTE_JAR_PATH,
  SERVER_MAIN_CLASS,
  SERIAL_PATTERN,
};
