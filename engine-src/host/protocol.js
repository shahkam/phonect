'use strict';

/**
 * phonect proprietary mirroring protocol — host side.
 *
 * Clean-room, original implementation of the agreed wire format.
 *
 * Frame layout (both directions), all integers big-endian:
 *
 *   offset  size  field
 *   ------  ----  ------------------------------------------------
 *        0     4  magic: ASCII "PNCT"
 *        4     1  version: 1
 *        5     1  type
 *        6     2  flags
 *        8     8  ptsMicros (unsigned, microseconds)
 *       16     4  payload length in bytes
 *       20     N  payload
 *
 * Design choices worth knowing:
 *
 * - ptsMicros is exposed as a JS Number. Epoch microseconds
 *   (~1.7e15) and monotonic device timestamps both sit far below
 *   Number.MAX_SAFE_INTEGER (~9.0e15), so this is exact for every
 *   realistic clock. Encoding also accepts a BigInt.
 * - The parser is fail-closed: bad magic, an unknown version, or a
 *   payload length above the cap throws instead of attempting to
 *   resynchronise on the next "PNCT" byte pattern. Resync sounds
 *   forgiving but is dangerous here — the magic byte sequence can
 *   legitimately occur inside compressed video payloads, so a
 *   resync scan can silently lock onto payload bytes and emit
 *   garbage frames indefinitely. A corrupt stream means the peer
 *   is not speaking this protocol (or the connection is not what
 *   we think it is); the correct recovery is to drop the
 *   connection and reconnect, which the client does. After an
 *   error the parser is poisoned and keeps throwing until reset()
 *   is called, so a caller cannot accidentally continue with a
 *   half-consumed stream.
 */

const MAGIC = Buffer.from('PNCT', 'ascii');
const VERSION = 1;
const HEADER_SIZE = 20;
const MAX_PAYLOAD = 16 * 1024 * 1024; // 16 MiB

const TYPE = Object.freeze({
  // Server -> host
  HELLO: 0,
  VIDEO: 1,
  LOG: 2,
  PONG: 3,
  AUDIO: 4,
  CLIPBOARD: 5,
  // Host -> server
  TOUCH: 16,
  KEY: 17,
  TEXT: 18,
  SCROLL: 19,
  PING: 20,
  SET_CLIPBOARD: 21,
});

// VIDEO frame flags.
const VIDEO_FLAG = Object.freeze({
  KEYFRAME: 0x0001,
  CODEC_CONFIG: 0x0002,
});

const TOUCH_ACTION = Object.freeze({
  DOWN: 0,
  UP: 1,
  MOVE: 2,
  CANCEL: 3,
});

const KEY_ACTION = Object.freeze({
  DOWN: 0,
  UP: 1,
});

// AUDIO payload: sampleRate(u32) channels(u8) bitsPerSample(u8)
// reserved(u16), then interleaved little-endian PCM samples.
const AUDIO_HEADER_SIZE = 8;
const MAX_CLIPBOARD_BYTES = 256 * 1024;

class ProtocolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtocolError';
  }
}

function checkUint(value, max, name) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer in [0, ${max}], got ${value}`);
  }
  return value;
}

function checkFinite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number, got ${value}`);
  }
  return value;
}

function ptsToBigInt(ptsMicros) {
  if (ptsMicros === undefined || ptsMicros === null) return 0n;
  if (typeof ptsMicros === 'bigint') {
    if (ptsMicros < 0n || ptsMicros > 0xffffffffffffffffn) {
      throw new RangeError(`ptsMicros out of uint64 range: ${ptsMicros}`);
    }
    return ptsMicros;
  }
  if (typeof ptsMicros === 'number' && Number.isFinite(ptsMicros) && ptsMicros >= 0) {
    return BigInt(Math.round(ptsMicros));
  }
  throw new TypeError(`ptsMicros must be a non-negative number or BigInt, got ${ptsMicros}`);
}

/**
 * Encode one frame.
 *
 * @param {number} type   one of TYPE.*
 * @param {number} [flags]
 * @param {number|bigint} [ptsMicros]
 * @param {Buffer|Uint8Array|string} [payload]  strings are UTF-8 encoded
 * @returns {Buffer}
 */
function encodePacket(type, flags = 0, ptsMicros = 0, payload = Buffer.alloc(0)) {
  checkUint(type, 0xff, 'type');
  checkUint(flags, 0xffff, 'flags');
  let body;
  if (payload === undefined || payload === null) body = Buffer.alloc(0);
  else if (typeof payload === 'string') body = Buffer.from(payload, 'utf8');
  else if (Buffer.isBuffer(payload)) body = payload;
  else if (payload instanceof Uint8Array) {
    body = Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  } else {
    throw new TypeError('payload must be a Buffer, Uint8Array, string, or empty');
  }
  if (body.length > MAX_PAYLOAD) {
    throw new ProtocolError(
      `payload of ${body.length} bytes exceeds the ${MAX_PAYLOAD}-byte cap`,
    );
  }

  const frame = Buffer.allocUnsafe(HEADER_SIZE + body.length);
  MAGIC.copy(frame, 0);
  frame[4] = VERSION;
  frame[5] = type;
  frame.writeUInt16BE(flags, 6);
  frame.writeBigUInt64BE(ptsToBigInt(ptsMicros), 8);
  frame.writeUInt32BE(body.length, 16);
  body.copy(frame, HEADER_SIZE);
  return frame;
}

/**
 * Incremental frame parser. Feed it arbitrary TCP chunks; it returns
 * every complete frame contained in them. Partial headers and
 * partial payloads are buffered internally, and several frames
 * coalesced into one chunk are all returned.
 */
class FrameParser {
  constructor({ maxPayload = MAX_PAYLOAD } = {}) {
    if (!Number.isInteger(maxPayload) || maxPayload < 0) {
      throw new RangeError(`maxPayload must be a non-negative integer, got ${maxPayload}`);
    }
    this.maxPayload = maxPayload;
    this._buffer = Buffer.alloc(0);
    this._failure = null;
  }

  /** Bytes currently buffered waiting for the rest of a frame. */
  get bufferedBytes() {
    return this._buffer.length;
  }

  /** Forget any partial frame and clear a previous failure. */
  reset() {
    this._buffer = Buffer.alloc(0);
    this._failure = null;
  }

  /**
   * @param {Buffer|Uint8Array} chunk
   * @returns {Array<{type:number, flags:number, ptsMicros:number, payload:Buffer}>}
   * @throws {ProtocolError} on bad magic, unsupported version, or an
   *   oversized payload length. The parser stays poisoned (every
   *   later push rethrows) until reset() — see the module header
   *   for why we error rather than resync.
   */
  push(chunk) {
    if (this._failure) throw this._failure;
    if (!chunk || chunk.length === 0) return [];
    const incoming = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    // Avoid a copy in the common case where nothing is left over.
    this._buffer = this._buffer.length === 0
      ? incoming
      : Buffer.concat([this._buffer, incoming]);

    const frames = [];
    try {
      for (;;) {
        const buf = this._buffer;
        if (buf.length < HEADER_SIZE) {
          // Validate as much of the magic/version as has arrived so
          // a wrong-protocol peer fails fast instead of after 20
          // bytes trickle in.
          this._checkPrefix(buf);
          break;
        }
        this._checkPrefix(buf);
        const payloadLength = buf.readUInt32BE(16);
        if (payloadLength > this.maxPayload) {
          throw new ProtocolError(
            `payload length ${payloadLength} exceeds the ${this.maxPayload}-byte cap`,
          );
        }
        const frameLength = HEADER_SIZE + payloadLength;
        if (buf.length < frameLength) break; // wait for the rest
        frames.push({
          type: buf[5],
          flags: buf.readUInt16BE(6),
          ptsMicros: Number(buf.readBigUInt64BE(8)),
          // Copy the payload so callers can retain it (e.g. queue a
          // video AU for the decoder) without pinning a large
          // receive buffer or seeing later mutations.
          payload: Buffer.from(buf.subarray(HEADER_SIZE, frameLength)),
        });
        this._buffer = buf.subarray(frameLength);
      }
    } catch (err) {
      this._failure = err instanceof ProtocolError ? err : new ProtocolError(err.message);
      this._buffer = Buffer.alloc(0);
      throw this._failure;
    }
    // If we consumed everything, drop the reference to the (possibly
    // large) receive chunk.
    if (this._buffer.length === 0) this._buffer = Buffer.alloc(0);
    return frames;
  }

  _checkPrefix(buf) {
    const magicBytes = Math.min(buf.length, MAGIC.length);
    for (let i = 0; i < magicBytes; i += 1) {
      if (buf[i] !== MAGIC[i]) {
        throw new ProtocolError(
          `bad frame magic: expected "PNCT", got ${JSON.stringify(
            buf.subarray(0, magicBytes).toString('latin1'),
          )}`,
        );
      }
    }
    if (buf.length > 4 && buf[4] !== VERSION) {
      throw new ProtocolError(`unsupported protocol version ${buf[4]} (expected ${VERSION})`);
    }
  }
}

// ---------------------------------------------------------------------------
// Host -> server packet builders. Each accepts either a single options
// object (preferred, self-documenting at call sites) or positional
// arguments in payload order.
// ---------------------------------------------------------------------------

function asOptions(args, keys) {
  if (args.length === 1 && args[0] !== null && typeof args[0] === 'object'
      && !Buffer.isBuffer(args[0])) {
    return args[0];
  }
  const out = {};
  keys.forEach((key, i) => {
    if (args[i] !== undefined) out[key] = args[i];
  });
  return out;
}

/**
 * TOUCH payload: action(1) pointerId(1) x(f32) y(f32) pressure(f32).
 * Coordinates are passed through untouched — the caller decides the
 * space (device pixels or normalised) as long as it matches what the
 * server expects. Pressure defaults to 1 for down/move, 0 for
 * up/cancel.
 */
function touchPacket(...args) {
  const o = asOptions(args, ['action', 'pointerId', 'x', 'y', 'pressure', 'ptsMicros']);
  const action = checkUint(o.action ?? TOUCH_ACTION.DOWN, 0xff, 'touch action');
  if (action > TOUCH_ACTION.CANCEL) {
    throw new RangeError(`touch action must be 0..3 (down/up/move/cancel), got ${action}`);
  }
  const pointerId = checkUint(o.pointerId ?? 0, 0xff, 'pointerId');
  const x = checkFinite(o.x ?? 0, 'x');
  const y = checkFinite(o.y ?? 0, 'y');
  const pressure = checkFinite(
    o.pressure ?? (action === TOUCH_ACTION.UP || action === TOUCH_ACTION.CANCEL ? 0 : 1),
    'pressure',
  );
  const payload = Buffer.allocUnsafe(14);
  payload[0] = action;
  payload[1] = pointerId;
  payload.writeFloatBE(x, 2);
  payload.writeFloatBE(y, 6);
  payload.writeFloatBE(pressure, 10);
  return encodePacket(TYPE.TOUCH, 0, o.ptsMicros ?? 0, payload);
}

/** KEY payload: keycode(int32) action(1). Keycodes are Android's. */
function keyPacket(...args) {
  const o = asOptions(args, ['keycode', 'action', 'ptsMicros']);
  if (!Number.isInteger(o.keycode) || o.keycode < -0x80000000 || o.keycode > 0x7fffffff) {
    throw new RangeError(`keycode must be an int32, got ${o.keycode}`);
  }
  const action = checkUint(o.action ?? KEY_ACTION.DOWN, 0xff, 'key action');
  const payload = Buffer.allocUnsafe(5);
  payload.writeInt32BE(o.keycode, 0);
  payload[4] = action;
  return encodePacket(TYPE.KEY, 0, o.ptsMicros ?? 0, payload);
}

/** TEXT payload: UTF-8 bytes of the string. */
function textPacket(text, ptsMicros = 0) {
  if (typeof text !== 'string') throw new TypeError(`text must be a string, got ${typeof text}`);
  return encodePacket(TYPE.TEXT, 0, ptsMicros, Buffer.from(text, 'utf8'));
}

/** SCROLL payload: x, y, dx, dy as float32. */
function scrollPacket(...args) {
  const o = asOptions(args, ['x', 'y', 'dx', 'dy', 'ptsMicros']);
  const payload = Buffer.allocUnsafe(16);
  payload.writeFloatBE(checkFinite(o.x ?? 0, 'x'), 0);
  payload.writeFloatBE(checkFinite(o.y ?? 0, 'y'), 4);
  payload.writeFloatBE(checkFinite(o.dx ?? 0, 'dx'), 8);
  payload.writeFloatBE(checkFinite(o.dy ?? 0, 'dy'), 12);
  return encodePacket(TYPE.SCROLL, 0, o.ptsMicros ?? 0, payload);
}

function clipboardPacket(text, ptsMicros = 0) {
  if (typeof text !== 'string') throw new TypeError(`clipboard text must be a string, got ${typeof text}`);
  const payload = Buffer.from(text, 'utf8');
  if (payload.length > MAX_CLIPBOARD_BYTES) throw new ProtocolError('clipboard text exceeds 256 KiB cap');
  return encodePacket(TYPE.SET_CLIPBOARD, 0, ptsMicros, payload);
}

function parseAudio(payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  if (buf.length < AUDIO_HEADER_SIZE) throw new ProtocolError('short AUDIO payload');
  const sampleRate = buf.readUInt32BE(0);
  const channels = buf[4];
  const bitsPerSample = buf[5];
  if (!sampleRate || channels < 1 || channels > 2 || bitsPerSample !== 16) {
    throw new ProtocolError(`unsupported AUDIO format ${sampleRate}Hz/${channels}ch/${bitsPerSample}bit`);
  }
  const pcm = buf.subarray(AUDIO_HEADER_SIZE);
  if (pcm.length % (channels * 2) !== 0) throw new ProtocolError('AUDIO PCM is not frame aligned');
  return { sampleRate, channels, bitsPerSample, pcm: Buffer.from(pcm) };
}

function parseClipboard(payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);
  if (buf.length > MAX_CLIPBOARD_BYTES) throw new ProtocolError('clipboard payload exceeds 256 KiB cap');
  return buf.toString('utf8');
}

/**
 * PING with an empty payload. The ptsMicros field carries the send
 * timestamp so a PONG that echoes it yields a round-trip time; it
 * defaults to the current wall clock in microseconds.
 */
function pingPacket(ptsMicros = Date.now() * 1000) {
  return encodePacket(TYPE.PING, 0, ptsMicros, Buffer.alloc(0));
}

/**
 * Parse and validate a HELLO payload: UTF-8 JSON
 * {width, height, codec, fps}. Unknown extra fields are preserved
 * (forward compatibility); the known fields are type-checked.
 */
function parseHello(payload) {
  const text = Buffer.isBuffer(payload) || payload instanceof Uint8Array
    ? Buffer.from(payload.buffer ?? payload, payload.byteOffset ?? 0, payload.byteLength).toString('utf8')
    : String(payload);
  let hello;
  try {
    hello = JSON.parse(text);
  } catch (err) {
    throw new ProtocolError(`HELLO payload is not valid JSON: ${err.message}`);
  }
  if (hello === null || typeof hello !== 'object' || Array.isArray(hello)) {
    throw new ProtocolError('HELLO payload must be a JSON object');
  }
  for (const field of ['width', 'height']) {
    if (!Number.isInteger(hello[field]) || hello[field] <= 0) {
      throw new ProtocolError(`HELLO ${field} must be a positive integer, got ${hello[field]}`);
    }
  }
  if (hello.codec !== undefined && typeof hello.codec !== 'string') {
    throw new ProtocolError(`HELLO codec must be a string, got ${typeof hello.codec}`);
  }
  if (hello.fps !== undefined
      && (typeof hello.fps !== 'number' || !Number.isFinite(hello.fps) || hello.fps <= 0)) {
    throw new ProtocolError(`HELLO fps must be a positive number, got ${hello.fps}`);
  }
  return {
    ...hello,
    width: hello.width,
    height: hello.height,
    codec: hello.codec ?? 'h264',
    fps: hello.fps ?? null,
  };
}

module.exports = {
  MAGIC,
  VERSION,
  HEADER_SIZE,
  MAX_PAYLOAD,
  TYPE,
  VIDEO_FLAG,
  TOUCH_ACTION,
  KEY_ACTION,
  ProtocolError,
  encodePacket,
  FrameParser,
  touchPacket,
  keyPacket,
  textPacket,
  scrollPacket,
  pingPacket,
  clipboardPacket,
  parseAudio,
  parseClipboard,
  AUDIO_HEADER_SIZE,
  MAX_CLIPBOARD_BYTES,
  parseHello,
};
