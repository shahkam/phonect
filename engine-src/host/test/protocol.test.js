'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  MAGIC,
  VERSION,
  HEADER_SIZE,
  MAX_PAYLOAD,
  TYPE,
  VIDEO_FLAG,
  ProtocolError,
  encodePacket,
  FrameParser,
  touchPacket,
  keyPacket,
  textPacket,
  scrollPacket,
  pingPacket,
  parseHello,
} = require('../protocol');

test('framing roundtrip preserves type, flags, pts and payload', () => {
  const payload = Buffer.from([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28]);
  const wire = encodePacket(
    TYPE.VIDEO,
    VIDEO_FLAG.KEYFRAME | VIDEO_FLAG.CODEC_CONFIG,
    1_700_000_000_123_456,
    payload,
  );
  assert.equal(wire.length, HEADER_SIZE + payload.length);
  assert.equal(wire.subarray(0, 4).toString('ascii'), 'PNCT');
  assert.deepEqual(wire.subarray(0, 4), MAGIC);
  assert.equal(wire[4], VERSION);
  assert.equal(wire[5], TYPE.VIDEO);
  assert.equal(wire.readUInt16BE(6), 0x0003);
  assert.equal(wire.readBigUInt64BE(8), 1700000000123456n);
  assert.equal(wire.readUInt32BE(16), payload.length);

  const frames = new FrameParser().push(wire);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].type, TYPE.VIDEO);
  assert.equal(frames[0].flags, 0x0003);
  assert.equal(frames[0].ptsMicros, 1_700_000_000_123_456);
  assert.deepEqual(frames[0].payload, payload);
});

test('empty payload and BigInt pts roundtrip', () => {
  const frames = new FrameParser().push(encodePacket(TYPE.PONG, 0, 42n));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].ptsMicros, 42);
  assert.equal(frames[0].payload.length, 0);
});

test('partial frames: byte-by-byte and truncated-then-completed', () => {
  const wire = encodePacket(TYPE.LOG, 0, 7, 'hello device');
  const parser = new FrameParser();
  for (let i = 0; i < wire.length - 1; i += 1) {
    assert.deepEqual(parser.push(wire.subarray(i, i + 1)), [], `byte ${i}`);
  }
  const frames = parser.push(wire.subarray(wire.length - 1));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].payload.toString('utf8'), 'hello device');
  assert.equal(parser.bufferedBytes, 0);

  // Truncated mid-payload, completed by the next chunk.
  const parser2 = new FrameParser();
  assert.deepEqual(parser2.push(wire.subarray(0, HEADER_SIZE + 3)), []);
  assert.equal(parser2.push(wire.subarray(HEADER_SIZE + 3)).length, 1);
});

test('coalesced frames in one chunk are all returned, in order', () => {
  const wire = Buffer.concat([
    encodePacket(TYPE.HELLO, 0, 0, '{"width":1080,"height":2400,"codec":"h264","fps":60}'),
    encodePacket(TYPE.VIDEO, VIDEO_FLAG.KEYFRAME, 1000, Buffer.from([1, 2, 3])),
    encodePacket(TYPE.LOG, 0, 2000, 'ready'),
    encodePacket(TYPE.PONG, 0, 3000),
  ]);
  const frames = new FrameParser().push(wire);
  assert.deepEqual(
    frames.map((f) => f.type),
    [TYPE.HELLO, TYPE.VIDEO, TYPE.LOG, TYPE.PONG],
  );
  assert.deepEqual(frames.map((f) => f.ptsMicros), [0, 1000, 2000, 3000]);
});

test('a frame split across chunk boundaries after a coalesced frame', () => {
  const a = encodePacket(TYPE.LOG, 0, 1, 'first');
  const b = encodePacket(TYPE.LOG, 0, 2, 'second-frame');
  const wire = Buffer.concat([a, b]);
  const parser = new FrameParser();
  const first = parser.push(wire.subarray(0, a.length + 5));
  assert.equal(first.length, 1);
  assert.equal(first[0].payload.toString(), 'first');
  const rest = parser.push(wire.subarray(a.length + 5));
  assert.equal(rest.length, 1);
  assert.equal(rest[0].payload.toString(), 'second-frame');
});

test('bad magic is rejected (no resync) and poisons the parser until reset', () => {
  const parser = new FrameParser();
  const garbage = Buffer.from('GET / HTTP/1.1\r\n\r\n....');
  assert.throws(() => parser.push(garbage), ProtocolError);
  // Even a perfectly good frame afterwards is refused: the stream
  // position is unknowable, so the caller must reconnect/reset.
  assert.throws(() => parser.push(encodePacket(TYPE.PING)), ProtocolError);
  parser.reset();
  assert.equal(parser.push(encodePacket(TYPE.PING)).length, 1);
});

test('magic split across chunks is validated incrementally', () => {
  const parser = new FrameParser();
  assert.deepEqual(parser.push(Buffer.from('PN')), []);
  assert.throws(() => parser.push(Buffer.from('XX')), /bad frame magic/);
});

test('unsupported version is rejected', () => {
  const wire = Buffer.from(encodePacket(TYPE.LOG, 0, 0, 'x'));
  wire[4] = 99;
  assert.throws(() => new FrameParser().push(wire), /unsupported protocol version 99/);
});

test('oversized payload length is rejected from the header alone', () => {
  const header = Buffer.alloc(HEADER_SIZE);
  MAGIC.copy(header, 0);
  header[4] = VERSION;
  header[5] = TYPE.VIDEO;
  header.writeUInt32BE(MAX_PAYLOAD + 1, 16);
  // No payload bytes at all: rejection must not wait for 16 MiB.
  assert.throws(() => new FrameParser().push(header), /exceeds/);

  const huge = Buffer.from(header);
  huge.writeUInt32BE(0xffffffff, 16);
  assert.throws(() => new FrameParser().push(huge), ProtocolError);
});

test('payload exactly at the cap is accepted by the encoder', () => {
  const wire = encodePacket(TYPE.VIDEO, 0, 0, Buffer.alloc(MAX_PAYLOAD, 0x61));
  const frames = new FrameParser().push(wire);
  assert.equal(frames[0].payload.length, MAX_PAYLOAD);
  assert.throws(
    () => encodePacket(TYPE.VIDEO, 0, 0, Buffer.alloc(MAX_PAYLOAD + 1)),
    ProtocolError,
  );
});

test('parser payloads are copies, not views into the receive buffer', () => {
  const wire = encodePacket(TYPE.LOG, 0, 0, 'mutable');
  const [frame] = new FrameParser().push(wire);
  wire.fill(0x7a, HEADER_SIZE);
  assert.equal(frame.payload.toString(), 'mutable');
});

test('encodePacket validates its inputs', () => {
  assert.throws(() => encodePacket(256), RangeError);
  assert.throws(() => encodePacket(TYPE.LOG, 0x10000), RangeError);
  assert.throws(() => encodePacket(TYPE.LOG, 0, -1), TypeError);
  assert.throws(() => encodePacket(TYPE.LOG, 0, 0, 1234), TypeError);
});

// ------------------------------------------------------------- builders

function decodeOne(packet) {
  const frames = new FrameParser().push(packet);
  assert.equal(frames.length, 1);
  return frames[0];
}

test('touchPacket layout: action, pointerId, x/y/pressure float32BE', () => {
  const frame = decodeOne(touchPacket({
    action: 2, pointerId: 3, x: 540.5, y: 1200.25, pressure: 0.75,
  }));
  assert.equal(frame.type, TYPE.TOUCH);
  assert.equal(frame.payload.length, 14);
  assert.equal(frame.payload[0], 2);
  assert.equal(frame.payload[1], 3);
  assert.equal(frame.payload.readFloatBE(2), 540.5);
  assert.equal(frame.payload.readFloatBE(6), 1200.25);
  assert.equal(frame.payload.readFloatBE(10), 0.75);

  // Positional form and pressure defaults.
  const down = decodeOne(touchPacket(0, 0, 10, 20));
  assert.equal(down.payload.readFloatBE(10), 1);
  const up = decodeOne(touchPacket({ action: 1, x: 10, y: 20 }));
  assert.equal(up.payload.readFloatBE(10), 0);

  assert.throws(() => touchPacket({ action: 9, x: 0, y: 0 }), RangeError);
  assert.throws(() => touchPacket({ action: 0, pointerId: 256, x: 0, y: 0 }), RangeError);
  assert.throws(() => touchPacket({ action: 0, x: NaN, y: 0 }), TypeError);
});

test('keyPacket layout: int32BE keycode + action byte', () => {
  const frame = decodeOne(keyPacket({ keycode: 66, action: 0 })); // ENTER down
  assert.equal(frame.type, TYPE.KEY);
  assert.equal(frame.payload.length, 5);
  assert.equal(frame.payload.readInt32BE(0), 66);
  assert.equal(frame.payload[4], 0);
  const up = decodeOne(keyPacket(4, 1)); // BACK up, positional
  assert.equal(up.payload.readInt32BE(0), 4);
  assert.equal(up.payload[4], 1);
  assert.throws(() => keyPacket({ keycode: 1.5 }), RangeError);
});

test('textPacket carries UTF-8, including non-ASCII', () => {
  const frame = decodeOne(textPacket('سلام phonect 👋'));
  assert.equal(frame.type, TYPE.TEXT);
  assert.equal(frame.payload.toString('utf8'), 'سلام phonect 👋');
  assert.throws(() => textPacket(42), TypeError);
});

test('scrollPacket layout: four float32BE values', () => {
  const frame = decodeOne(scrollPacket({ x: 100, y: 200, dx: -1.5, dy: 42 }));
  assert.equal(frame.type, TYPE.SCROLL);
  assert.equal(frame.payload.length, 16);
  assert.deepEqual(
    [0, 4, 8, 12].map((o) => frame.payload.readFloatBE(o)),
    [100, 200, -1.5, 42],
  );
});

test('pingPacket is an empty PING frame carrying the timestamp', () => {
  const frame = decodeOne(pingPacket(123_456_789));
  assert.equal(frame.type, TYPE.PING);
  assert.equal(frame.ptsMicros, 123_456_789);
  assert.equal(frame.payload.length, 0);
});

test('parseHello parses, defaults, preserves extras, and validates', () => {
  const hello = parseHello(Buffer.from(
    '{"width":1080,"height":2400,"codec":"h264","fps":60,"density":420}',
    'utf8',
  ));
  assert.deepEqual(hello, {
    width: 1080, height: 2400, codec: 'h264', fps: 60, density: 420,
  });

  const minimal = parseHello(Buffer.from('{"width":720,"height":1280}'));
  assert.equal(minimal.codec, 'h264');
  assert.equal(minimal.fps, null);

  assert.throws(() => parseHello(Buffer.from('not json')), ProtocolError);
  assert.throws(() => parseHello(Buffer.from('[1,2]')), ProtocolError);
  assert.throws(() => parseHello(Buffer.from('{"width":0,"height":10}')), ProtocolError);
  assert.throws(() => parseHello(Buffer.from('{"width":10}')), ProtocolError);
  assert.throws(
    () => parseHello(Buffer.from('{"width":10,"height":10,"fps":-1}')),
    ProtocolError,
  );
});
