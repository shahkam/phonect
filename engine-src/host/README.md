# phonect engine — host client

Clean-room, original implementation of the phonect proprietary
mirroring protocol (host side). Plain Node.js CommonJS, no
dependencies. Nothing here is derived from any existing mirroring
engine's source.

## Files

- `protocol.js` — wire framing (`PNCT` magic, version 1, 20-byte
  big-endian header), incremental `FrameParser`, host→server packet
  builders (`touchPacket`, `keyPacket`, `textPacket`,
  `scrollPacket`, `pingPacket`), `parseHello`, type/flag constants.
- `client.js` — `OwnEngineClient`: adb push/forward/spawn/connect
  lifecycle, frame dispatch as events, input senders, reconnect
  with exponential backoff, backpressure-aware input dropping,
  clean shutdown.
- `annexb.js` — H.264 Annex-B helpers for the WebCodecs decoder:
  NAL splitting, SPS/PPS extraction, avcC description building,
  Annex-B → length-prefixed conversion, codec string.
- `test/` — `node:test` suites, including device-free client
  lifecycle tests using injected adb/socket fakes.

Run tests from the repo root:

```sh
node --test engine-src/host/test/
```

## Protocol summary

Header (both directions): magic `PNCT` (4), version (1), type (1),
flags (2, BE), ptsMicros (8, BE), payload length (4, BE), payload.
Payloads are capped at 16 MiB.

Server→host: `0` HELLO (JSON `{width,height,codec,fps}`, may be
re-sent on rotation/resize), `1` VIDEO (Annex-B H.264 AU; flag bit0
keyframe, bit1 codec-config), `2` LOG (UTF-8), `3` PONG.

Host→server: `16` TOUCH, `17` KEY, `18` TEXT, `19` SCROLL,
`20` PING. See `protocol.js` for exact payload layouts.

## Design notes

- **Fail-closed parsing.** Bad magic, unknown version, or an
  oversized length throws; the parser never resynchronises by
  scanning for the next magic, because those bytes can occur inside
  compressed video. The client treats a protocol error as a dropped
  connection and reconnects.
- **Reconnect is a full session restart** (kill leftover server,
  remove/re-add the adb forward, respawn, reconnect) minus the jar
  push. Backoff is exponential and capped; the attempt counter
  resets only when a HELLO arrives. Configurable via
  `reconnect`, `reconnectInitialDelayMs`, `reconnectMaxDelayMs`,
  `reconnectMaxAttempts`.
- **Stale forwards** from a crashed previous run are removed before
  every forward is added, and the forward is removed on shutdown.
- **Backpressure.** Senders return the socket write result. Under
  backlog, touch MOVE and SCROLL packets are dropped (stale pointer
  data is worse than none); down/up, keys, and text never are.
  `pause()`/`resume()` expose incoming-stream backpressure.
- **Shutdown.** `stop()` is idempotent, cancels pending reconnects,
  destroys the socket first (the on-device server is expected to
  exit on socket close; killing the local adb client alone does not
  guarantee that), then terminates the adb child and removes the
  forward.
- **WebCodecs path.** On a codec-config/keyframe AU, use
  `extractSpsPps` + `avcCFromSpsPps` + `codecStringFromSps` to
  configure the decoder, then feed `annexBToAvcc(au)` chunks. A
  re-sent HELLO with new geometry (`'resize'` event) means the
  decoder should be reconfigured on the next config AU.
