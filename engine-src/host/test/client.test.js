'use strict';

/**
 * OwnEngineClient lifecycle tests with injected adb/socket fakes —
 * no device, no adb binary, no real sockets.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const { OwnEngineClient, REMOTE_JAR_PATH, remoteJarPathFor, SERVER_MAIN_CLASS } = require('../client');
const FAKE_JAR = Buffer.from('fake-jar-bytes');
const EXPECTED_REMOTE_JAR = remoteJarPathFor(FAKE_JAR);
const { TYPE, VIDEO_FLAG, FrameParser, encodePacket } = require('../protocol');

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

async function waitFor(condition, description, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${description}`);
    await sleep(2);
  }
}

function onceEvent(emitter, name, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`timed out waiting for '${name}'`)),
      timeoutMs,
    );
    emitter.once(name, (value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.writableLength = 0;
    this.writes = [];
    this.noDelay = false;
  }

  setNoDelay(value) { this.noDelay = value; }

  setKeepAlive() {}

  write(packet) {
    this.writes.push(Buffer.from(packet));
    return true;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    queueMicrotask(() => this.emit('close'));
  }

  /** Simulate the peer vanishing. */
  drop() {
    this.destroyed = true;
    this.emit('close');
  }

  feed(buffer) {
    this.emit('data', buffer);
  }
}

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
    this.exitCode = null;
    this.kills = [];
  }

  kill(signal) {
    this.kills.push(signal);
    if (this.exitCode === null) {
      this.exitCode = 0;
      queueMicrotask(() => this.emit('exit', 0, null));
    }
    return true;
  }
}

class FakeServer extends EventEmitter {
  constructor() {
    super();
    this.listening = false;
    this.port = null;
  }

  listen(port, _host, callback) {
    this.port = port;
    this.listening = true;
    queueMicrotask(callback);
  }

  close() {
    this.listening = false;
  }
}

function makeHarness(overrides = {}) {
  const harness = {
    execCalls: [],
    spawnCalls: [],
    sockets: [],
    servers: [],
    children: [],
    connectMode: 'ok', // 'ok' | 'fail' | 'adb-race' (accept then close, N times)
    adbRaceCloses: 0,
    execFailure: null, // (args) => Error | null
    childExitsImmediately: false,
  };
  // Reverse tunnel: the client listens first, then spawns the
  // device server, which connects OUT to the listener. Simulate
  // that device-side connect when the server is spawned (the
  // accept listener is attached by then). In forward-fallback
  // mode the listener is already closed, so this is a no-op.
  harness.deliverReverseConnection = () => {
    const server = harness.servers.at(-1);
    if (!server || !server.listening || harness.connectMode === 'fail') return;
    const socket = new FakeSocket();
    socket.port = server.port;
    socket.host = '127.0.0.1';
    harness.sockets.push(socket);
    queueMicrotask(() => {
      if (socket.destroyed || !server.listening) return;
      server.emit('connection', socket);
      // Real server sends a LOG frame immediately on connect.
      queueMicrotask(() => {
        if (!socket.destroyed) {
          socket.feed(encodePacket(TYPE.LOG, 0, 0, 'host connected'));
        }
      });
    });
  };
  const deps = {
    execFile(file, args, _options, callback) {
      harness.execCalls.push({ file, args: [...args] });
      const failure = harness.execFailure ? harness.execFailure(args) : null;
      process.nextTick(() => {
        if (failure) callback(failure, '', 'adb said no');
        else callback(null, '', '');
      });
    },
    spawn(file, args) {
      harness.spawnCalls.push({ file, args: [...args] });
      const child = new FakeChild();
      harness.children.push(child);
      if (!harness.childExitsImmediately) harness.deliverReverseConnection();
      if (harness.childExitsImmediately) {
        queueMicrotask(() => {
          child.exitCode = 1;
          child.emit('exit', 1, null);
        });
      }
      return child;
    },
    createConnection(port, host) {
      const socket = new FakeSocket();
      socket.port = port;
      socket.host = host;
      harness.sockets.push(socket);
      queueMicrotask(() => {
        if (socket.destroyed) return;
        if (harness.connectMode === 'fail') {
          socket.emit('error', new Error('connect ECONNREFUSED'));
          return;
        }
        socket.emit('connect');
        if (harness.adbRaceCloses > 0) {
          // adb forward accepted locally, device port not ready:
          // connection closes with no frame ever arriving.
          harness.adbRaceCloses -= 1;
          queueMicrotask(() => socket.drop());
          return;
        }
        // Real server sends a LOG frame immediately on accept.
        queueMicrotask(() => {
          if (!socket.destroyed) {
            socket.feed(encodePacket(TYPE.LOG, 0, 0, 'host connected'));
          }
        });
      });
      return socket;
    },
    readFile() { return FAKE_JAR; },
    createServer() {
      const server = new FakeServer();
      harness.servers.push(server);
      return server;
    },
  };
  harness.client = new OwnEngineClient({
    adbPath: '/fake/adb',
    serial: 'emulator-5554',
    serverJarPath: '/fake/phonect-server.jar',
    localPort: 27183,
    devicePort: 27183,
    maxSize: 1600,
    bitRate: 6_000_000,
    fps: 30,
    reconnectInitialDelayMs: 5,
    reconnectMaxDelayMs: 20,
    connectTimeoutMs: 500,
    connectRetryDelayMs: 5,
    deps,
    ...overrides,
  });
  harness.execArgs = () => harness.execCalls.map((c) => c.args.join(' '));
  return harness;
}

function helloFrame(width = 1080, height = 2400) {
  return encodePacket(TYPE.HELLO, 0, 0, JSON.stringify({
    width, height, codec: 'h264', fps: 60,
  }));
}

test('constructor rejects unsafe serials and missing jar path', () => {
  const base = { serial: 'abc123', serverJarPath: '/x.jar' };
  assert.throws(() => new OwnEngineClient({ ...base, serial: 'a; rm -rf /' }), TypeError);
  assert.throws(() => new OwnEngineClient({ ...base, serial: '-s evil' }), TypeError);
  assert.throws(() => new OwnEngineClient({ ...base, serial: '' }), TypeError);
  assert.throws(() => new OwnEngineClient({ serial: 'abc123' }), TypeError);
  // Wi-Fi serials are legitimate.
  assert.ok(new OwnEngineClient({ ...base, serial: '192.168.1.5:5555' }));
});

test('start: stale-forward cleanup, push, reverse tunnel, spawn, connect; events; stop', async () => {
  const h = makeHarness();
  const { client } = h;
  const helloPromise = onceEvent(client, 'hello');
  await client.start();

  // Reverse is primary: host listens, device connects out to a
  // per-session abstract socket; the tunnel is removed once the
  // handshake lands.
  const execArgs = h.execArgs();
  assert.equal(execArgs.length, 5);
  assert.equal(execArgs[0], '-s emulator-5554 forward --remove tcp:27183');
  // Stale jars from older versions are deleted from the device,
  // then the current jar is pushed under its content-hash name.
  assert.equal(
    execArgs[1],
    '-s emulator-5554 shell rm -f /data/local/tmp/phonect-server.jar '
      + '/data/local/tmp/phonect-server-*.jar',
  );
  assert.match(EXPECTED_REMOTE_JAR, /^\/data\/local\/tmp\/phonect-server-[0-9a-f]{16}\.jar$/);
  assert.notEqual(EXPECTED_REMOTE_JAR, REMOTE_JAR_PATH);
  assert.equal(
    execArgs[2],
    `-s emulator-5554 push /fake/phonect-server.jar ${EXPECTED_REMOTE_JAR}`,
  );
  const reverseMatch = execArgs[3].match(
    /^-s emulator-5554 reverse localabstract:(phonect_[0-9a-f]+) tcp:27183$/,
  );
  assert.ok(reverseMatch, `reverse tunnel set up: ${execArgs[2]}`);
  assert.equal(
    execArgs[4],
    `-s emulator-5554 reverse --remove localabstract:${reverseMatch[1]}`,
  );
  assert.equal(h.spawnCalls.length, 1);
  assert.equal(h.spawnCalls[0].file, '/fake/adb');
  assert.deepEqual(h.spawnCalls[0].args, [
    '-s', 'emulator-5554', 'shell',
    `CLASSPATH=${EXPECTED_REMOTE_JAR}`,
    'app_process', '/', SERVER_MAIN_CLASS,
    `socket=${reverseMatch[1]}`, 'tunnelForward=false',
    'maxSize=1600', 'bitRate=6000000', 'fps=30', 'audio=true', 'clipboard=true',
  ]);
  assert.equal(h.sockets.length, 1);
  assert.equal(h.sockets[0].host, '127.0.0.1');
  assert.equal(h.sockets[0].port, 27183);
  assert.equal(h.sockets[0].noDelay, true);
  assert.equal(client.connected, true);

  const socket = h.sockets[0];
  socket.feed(helloFrame());
  const hello = await helloPromise;
  assert.deepEqual(
    { width: hello.width, height: hello.height, codec: hello.codec, fps: hello.fps },
    { width: 1080, height: 2400, codec: 'h264', fps: 60 },
  );

  // Video + log frames, coalesced into one chunk.
  const videoPromise = onceEvent(client, 'video');
  const logPromise = onceEvent(client, 'log');
  socket.feed(Buffer.concat([
    encodePacket(TYPE.VIDEO, VIDEO_FLAG.KEYFRAME, 12345, Buffer.from([0, 0, 0, 1, 0x65])),
    encodePacket(TYPE.LOG, 0, 0, 'encoder ready'),
  ]));
  const video = await videoPromise;
  assert.equal(video.keyframe, true);
  assert.equal(video.config, false);
  assert.equal(video.ptsMicros, 12345);
  assert.deepEqual(video.data, Buffer.from([0, 0, 0, 1, 0x65]));
  assert.equal(await logPromise, 'encoder ready');

  // Server stdout is surfaced as log lines too.
  const stdoutLog = onceEvent(client, 'log');
  h.children[0].stdout.emit('data', Buffer.from('listening on 27183\n'));
  assert.equal(await stdoutLog, 'listening on 27183');

  // HELLO re-sent on rotation: 'hello' again plus 'resize'.
  const hello2Promise = onceEvent(client, 'hello');
  const resizePromise = onceEvent(client, 'resize');
  socket.feed(helloFrame(2400, 1080));
  assert.equal((await hello2Promise).width, 2400);
  assert.equal((await resizePromise).height, 1080);
  assert.equal(client.hello.width, 2400);

  // Input packets land on the socket in wire format.
  assert.equal(client.sendTouch({ action: 0, pointerId: 0, x: 10, y: 20 }), true);
  assert.equal(client.sendKey({ keycode: 66, action: 0 }), true);
  assert.equal(client.sendText('hi'), true);
  assert.equal(client.sendScroll({ x: 1, y: 2, dx: 0, dy: -3 }), true);
  assert.equal(client.ping(), true);
  const sent = new FrameParser().push(Buffer.concat(socket.writes));
  assert.deepEqual(
    sent.map((f) => f.type),
    [TYPE.PING, TYPE.TOUCH, TYPE.KEY, TYPE.TEXT, TYPE.SCROLL, TYPE.PING], // first PING = handshake
  );

  // PONG echoing the ping timestamp yields an RTT.
  const pongPromise = onceEvent(client, 'pong');
  socket.feed(encodePacket(TYPE.PONG, 0, sent[5].ptsMicros));
  const pong = await pongPromise;
  assert.equal(pong.ptsMicros, sent[5].ptsMicros);
  assert.ok(pong.rttMs >= 0 && pong.rttMs < 1000);

  // Clean shutdown: socket destroyed, child terminated, single
  // 'close', and no reconnect afterwards. The reverse tunnel was
  // already removed when the handshake landed, so stop() issues
  // no further adb commands.
  const closePromise = onceEvent(client, 'close');
  await client.stop();
  await closePromise;
  assert.equal(socket.destroyed, true);
  assert.deepEqual(h.children[0].kills, ['SIGTERM']);
  assert.match(h.execArgs().at(-1), /reverse --remove localabstract:phonect_[0-9a-f]+$/);
  assert.equal(client.connected, false);
  assert.equal(client.sendTouch({ action: 0, x: 0, y: 0 }), false);
  await sleep(40);
  assert.equal(h.sockets.length, 1, 'no reconnect after intentional stop');
  await client.stop(); // idempotent
});

test('unexpected drop reconnects with backoff and re-pushes the jar', async () => {
  const h = makeHarness();
  const { client } = h;
  await client.start();
  const helloPromise = onceEvent(client, 'hello');
  h.sockets[0].feed(helloFrame());
  await helloPromise;

  const disconnectPromise = onceEvent(client, 'disconnect');
  const reconnectingPromise = onceEvent(client, 'reconnecting');
  const reconnectedPromise = onceEvent(client, 'reconnected');
  const hello2Promise = onceEvent(client, 'hello');
  h.sockets[0].drop();

  const disconnect = await disconnectPromise;
  assert.equal(disconnect.willReconnect, true);
  const reconnecting = await reconnectingPromise;
  assert.equal(reconnecting.attempt, 1);
  assert.equal(reconnecting.delayMs, 5);

  await waitFor(() => h.sockets.length === 2 && client.connected, 'second socket');
  h.sockets[1].feed(helloFrame());
  await hello2Promise;
  assert.equal((await reconnectedPromise).attempt, 1);
  assert.equal(client.stats.reconnects, 1);
  assert.equal(
    h.execArgs().filter((a) => a.includes(' push ')).length,
    2,
    'jar re-pushed on reconnect too (never trust a device-side copy)',
  );
  // The device server serves one session and exits, so a
  // reconnect respawns it (fresh abstract socket + tunnel) and
  // re-pushes the jar under its content-hash name.
  assert.equal(h.spawnCalls.length, 2, 'server respawned for the new session');
  await client.stop();
});

test('backoff grows and caps while reconnect attempts keep failing; stop cancels', async () => {
  const h = makeHarness({
    reconnectInitialDelayMs: 5,
    reconnectMaxDelayMs: 12,
    connectTimeoutMs: 30,
  });
  const { client } = h;
  await client.start();
  const helloPromise = onceEvent(client, 'hello');
  h.sockets[0].feed(helloFrame());
  await helloPromise;

  const delays = [];
  client.on('reconnecting', ({ delayMs }) => delays.push(delayMs));
  h.connectMode = 'fail';
  h.sockets[0].drop();

  await waitFor(() => delays.length >= 3, 'three reconnect schedules');
  assert.deepEqual(delays.slice(0, 3), [5, 10, 12]);

  await client.stop();
  const socketCount = h.sockets.length;
  await sleep(80);
  assert.equal(h.sockets.length, socketCount, 'stop cancels pending reconnects');
});

test('reconnect disabled: drop is terminal, error then close, tunnel removed', async () => {
  const h = makeHarness({ reconnect: false });
  const { client } = h;
  await client.start();
  const errorPromise = onceEvent(client, 'error');
  const closePromise = onceEvent(client, 'close');
  h.sockets[0].drop();
  assert.match((await errorPromise).message, /closed/);
  await closePromise;
  // Tunnel was removed at handshake time; nothing left to clean.
  assert.match(h.execArgs().at(-1), /reverse --remove localabstract:phonect_[0-9a-f]+$/);
  await sleep(30);
  assert.equal(h.sockets.length, 1);
});

test('garbage from the server is a protocol error, surfaced once, then close', async () => {
  const h = makeHarness({ reconnect: false });
  const { client } = h;
  const errors = [];
  client.on('error', (err) => errors.push(err));
  await client.start();
  const closePromise = onceEvent(client, 'close');
  h.sockets[0].feed(Buffer.from('HTTP/1.1 200 OK\r\n\r\nnot a phonect server'));
  await closePromise;
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /bad frame magic/);
});

test('backpressure drops stale moves/scrolls but never discrete input', async () => {
  const h = makeHarness();
  const { client } = h;
  await client.start();
  const socket = h.sockets[0];
  socket.writes.length = 0; // drop handshake PING
  socket.writableLength = 10 * 1024 * 1024; // way over the high-water mark

  assert.equal(client.sendTouch({ action: 2, x: 1, y: 1 }), false, 'move dropped');
  assert.equal(client.sendScroll({ x: 1, y: 1, dx: 0, dy: 1 }), false, 'scroll dropped');
  assert.equal(client.stats.droppedInputs, 2);
  assert.equal(socket.writes.length, 0);

  assert.equal(client.sendTouch({ action: 0, x: 1, y: 1 }), true, 'down kept');
  assert.equal(client.sendTouch({ action: 1, x: 1, y: 1 }), true, 'up kept');
  assert.equal(client.sendKey({ keycode: 4, action: 0 }), true, 'key kept');
  assert.equal(client.sendText('x'), true, 'text kept');
  client.flushText(); // typed text is coalesced briefly; flush to observe it
  assert.equal(socket.writes.length, 4);
  await client.stop();
});

test('initial push failure rejects start and spawns nothing', async () => {
  const h = makeHarness();
  h.execFailure = (args) => (args.includes('push') ? new Error('no device') : null);
  await assert.rejects(h.client.start(), /adb push .* failed: no device/);
  assert.equal(h.spawnCalls.length, 0);
  assert.equal(h.sockets.length, 0);
  assert.equal(h.client.state, 'idle');
});

test('server exiting during startup fails fast instead of timing out', async () => {
  const h = makeHarness({ connectTimeoutMs: 5000 });
  h.childExitsImmediately = true;
  h.connectMode = 'fail';
  const started = Date.now();
  await assert.rejects(h.client.start(), /exited before accepting/);
  assert.ok(Date.now() - started < 2000, 'failed fast');
  // Forward cleaned up after the failed start.
  assert.equal(h.execArgs().at(-1), '-s emulator-5554 forward --remove tcp:27183');
});

test('adb-forward race: early closes retry handshake without respawning server', async () => {
  const h = makeHarness({ connectTimeoutMs: 3000 });
  // Force the forward fallback: reverse tunnel setup unavailable.
  h.execFailure = (args) => (
    args.includes('reverse') && !args.includes('--remove')
      ? new Error('reverse not supported')
      : null
  );
  h.adbRaceCloses = 3; // first 3 attempts accepted-then-closed by adb
  const disconnects = [];
  h.client.on('disconnect', (d) => disconnects.push(d));
  await h.client.start();
  assert.equal(h.client.connected, true);
  assert.equal(h.spawnCalls.length, 1, 'server spawned once despite race closes');
  assert.equal(h.sockets.length, 4, 'handshake retried on fresh sockets');
  assert.equal(disconnects.length, 0, 'race closes are not session disconnects');
  // PING was written on the successful socket.
  const sent = new FrameParser().push(Buffer.concat(h.sockets[3].writes));
  assert.deepEqual(sent.map((f) => f.type), [TYPE.PING]);
  await h.client.stop();
});

test('handshake never speaks: start fails with server log tail, no respawn loop', async () => {
  const h = makeHarness({ connectTimeoutMs: 120 });
  // Forward fallback path (reverse unavailable), server silent.
  h.execFailure = (args) => (
    args.includes('reverse') && !args.includes('--remove')
      ? new Error('reverse not supported')
      : null
  );
  h.adbRaceCloses = 100;
  await assert.rejects(h.client.start(), /could not handshake/);
  assert.equal(h.spawnCalls.length, 1);
});

test('typed Unicode text is coalesced into one packet, flushed before keys', async () => {
  const h = makeHarness();
  const { client } = h;
  await client.start();
  const socket = h.sockets[0];
  socket.writes.length = 0; // drop handshake PING

  // One call per keystroke, as the renderer sends them.
  for (const ch of 'سلام') assert.equal(client.sendText(ch), true);
  assert.equal(socket.writes.length, 0, 'still coalescing');
  await sleep(60); // unicode idle window is 400ms: not flushed yet
  assert.equal(socket.writes.length, 0, 'word still batching, no per-key paste');
  client.sendText(' '); // space does not flush unicode (one paste per sentence)
  assert.equal(socket.writes.length, 0, 'space keeps batching');
  await sleep(500); // idle window elapses: single flush
  let sent = new FrameParser().push(Buffer.concat(socket.writes));
  assert.equal(sent.length, 1, 'one TEXT packet for the whole word');
  assert.equal(sent[0].type, TYPE.TEXT);
  assert.equal(sent[0].payload.toString('utf8'), 'سلام ');

  // A following key flushes pending text first, preserving order.
  socket.writes.length = 0;
  client.sendText('دنیا');
  client.sendKey({ keycode: 66, action: 0 });
  sent = new FrameParser().push(Buffer.concat(socket.writes));
  assert.deepEqual(sent.map((f) => f.type), [TYPE.TEXT, TYPE.KEY]);
  assert.equal(sent[0].payload.toString('utf8'), 'دنیا');
  await client.stop();
});
