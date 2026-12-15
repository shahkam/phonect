# phonect device server (Android)

Original clean-room implementation of the on-device half of the phonect
mirroring engine, written from public Android platform API knowledge
(`app_process`, `MediaCodec`, display and input services). It captures the
main display, encodes H.264, streams it to the host over a loopback TCP
socket reached through `adb forward`, and injects host touch/key/text/scroll
input back into the device.

## Build

```sh
engine-src/build-server.sh
# -> engine-src/dist/phonect-server.jar   (jar containing classes.dex)
```

The script locates `javac`, `android.jar` and `d8` from
`JAVA_HOME` / `ANDROID_JAR` / `D8`, the workspace toolchain under
`~/workspace/balad-lite/.tools`, or a standard Android SDK install.
Sources compile with `--release 8` and dex with `--min-api 26`.

## Run on a phone

```sh
adb push engine-src/dist/phonect-server.jar /data/local/tmp/
adb shell CLASSPATH=/data/local/tmp/phonect-server.jar \
    app_process / com.phonect.engine.server.Main \
    port=27183 maxSize=1280 bitRate=8000000 fps=60
adb forward tcp:27183 tcp:27183
```

Options are `key=value`: `port` (default 27183), `maxSize` (long-edge cap
for the encoded picture, default 1280, `0` = no cap), `bitRate` (default
8000000), `fps` (default 60). A bare number is accepted as the port.
The server binds `127.0.0.1` only, serves one host at a time, and accepts a
new host after a disconnect instead of exiting.

## Wire protocol (version 1)

Both directions use the same framing, all integers big-endian:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | magic `PNCT` |
| 4 | 1 | version = 1 |
| 5 | 1 | type |
| 6 | 2 | flags |
| 8 | 8 | pts, microseconds (0 if n/a) |
| 16 | 4 | payload length |
| 20 | n | payload |

Server → host:

- `0` HELLO — UTF-8 JSON `{"width":W,"height":H,"codec":"h264","fps":F}`
  with the encoded dimensions. Sent on connect and again after rotation.
- `1` VIDEO — one Annex-B H.264 access unit. Flags bit0 = keyframe,
  bit1 = codec configuration (SPS/PPS). SPS/PPS are also prepended to
  keyframes that lack them.
- `2` LOG — UTF-8 text.
- `3` PONG — empty payload, reply to PING.

Host → server:

- `16` TOUCH — `1B action (0 down, 1 up, 2 move, 3 cancel)`,
  `1B pointerId`, `4B float x`, `4B float y` (normalised 0..1),
  `4B float pressure`.
- `17` KEY — `4B keycode` (Android `KeyEvent` code), `1B action (0 down, 1 up)`.
- `18` TEXT — UTF-8 text to type.
- `19` SCROLL — `4B float x`, `4B float y`, `4B float dx`, `4B float dy`.
- `20` PING — empty payload.

## Behaviour notes

- Display size comes from the display service via the system context,
  falling back to `wm size`, then 1080×2400. Encoded dimensions preserve
  aspect, cap the long edge at `maxSize`, and are rounded to even.
- Capture mirrors the main display into the encoder's input surface,
  trying the compositor's reflective display creation first and
  `DisplayManager.createVirtualDisplay` with auto-mirror second; each
  failure is logged (stdout and LOG) before falling through.
- Encoder: AVC, surface input, CBR where accepted, 2 s keyframe interval,
  repeat-previous-frame after 100 ms so static screens still emit frames,
  low-latency hints with plainer-format retries for picky vendor encoders.
- Backpressure: producers never block on the socket. A bounded outbound
  queue drops ordinary video when full and requests a sync frame;
  keyframes/config/control evict stale queued video instead of being lost.
- Rotation/resize is polled once a second; on change the pipeline is
  rebuilt and a fresh HELLO precedes the new stream. Encoder failure
  triggers the same restart path with throttling, and a pipeline that
  cannot start is retried while ping/input keep working.
- Input is injected asynchronously via the input manager service:
  multi-pointer touch with coherent pointer-down/up actions, scroll axes,
  key events, and text through the virtual-keyboard character map
  (unmappable characters are skipped and logged). Coordinates are scaled
  by display size, not encoder size.

## Known risks / needs a real phone

- Hidden platform APIs (compositor display creation, input injection,
  system context) differ across Android versions and OEM builds; the
  reflective lookups cover the shapes known from public platform
  documentation, but only on-device runs can confirm each release. In
  particular, newer Android releases have been tightening shell access to
  display creation, so both mirroring strategies failing on some build is
  possible — the LOG output will say which step refused.
- Secure/DRM content may render black depending on which mirroring
  strategy and secure flag the device accepts.
- Encoder quirks: some vendor encoders ignore repeat-previous-frame or
  low-latency keys, reject CBR, or need dimensions aligned beyond even.
  The configure-retry ladder handles rejection; silent ignoring can only
  be observed on hardware.
- Text injection cannot type characters with no key mapping (many emoji,
  some scripts); a clipboard-based path would be a separate feature.
- Scroll sign/magnitude conventions and pressure defaults need checking
  against the host's expectations on a real device.
