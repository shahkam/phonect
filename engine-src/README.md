# Phonect Engine (clean-room, proprietary)

Phonect's own mirroring engine, written from scratch for Phonect.
It is **not** derived from any existing mirroring tool's source code:
the design is based on public Android platform APIs and documentation
(adb / `app_process`, `MediaCodec`, `DisplayManager` / `SurfaceControl`
reflection, `InputManager` input injection, WebCodecs on the host).
Documented behavior and known platform pitfalls of Android screen
capture/encoding informed robustness decisions (rotation handling,
encoder restart, backpressure, repeat-frame for static screens,
SPS/PPS handling); no third-party code, comments, or structure were
copied. Licensed under the proprietary [LICENSE](LICENSE) in this
directory.

Status: **MVP vertical slice, behind a flag.** The bundled engine
remains the default and fallback until this engine is device-tested.

## Architecture

```
Android phone                                   Desktop (Phonect / Electron)
┌──────────────────────────────┐               ┌────────────────────────────┐
│ phonect-server.jar           │  adb forward  │ host/client.js             │
│  (app_process, shell uid)    │◄─────────────►│  push jar, forward port,   │
│                              │  TCP 27183    │  spawn server, parse PNCT  │
│  virtual display (mirror) ──►│               │  frames                    │
│  MediaCodec H.264 encoder    │   video ─────►│        │                   │
│  InputManager injection ◄────│◄─── control   │  renderer: WebCodecs       │
└──────────────────────────────┘               │  VideoDecoder → canvas,    │
                                               │  mouse/keyboard → control  │
                                               └────────────────────────────┘
```

- `server/` — Java sources (`com.phonect.engine.server`), compiled to
  `dist/phonect-server.jar` (dex) by `build-server.sh`, pushed to
  `/data/local/tmp/` and run with `app_process` (no APK install).
- `host/` — dependency-free Node.js: `protocol.js` (framing),
  `client.js` (adb lifecycle + socket + reconnect), `annexb.js`
  (H.264 helpers for WebCodecs), unit tests in `host/test/`.
- Electron integration: `src/main/own-engine.js` + renderer canvas,
  enabled only with `PHONECT_OWN_ENGINE=1`.

## Protocol (PNCT v1)

All messages, both directions, big-endian header (20 bytes):

| field | size | notes |
|---|---|---|
| magic | 4 | ASCII `PNCT` |
| version | 1 | `1` |
| type | 1 | see below |
| flags | 2 | video: bit0 keyframe, bit1 codec-config |
| ptsMicros | 8 | presentation timestamp, 0 if n/a |
| length | 4 | payload length, capped at 16 MiB |

Server → host: `0` HELLO (JSON `{width,height,codec,fps}`, re-sent on
rotation/resize), `1` VIDEO (Annex-B H.264 access unit), `2` LOG
(UTF-8), `3` PONG.

Host → server: `16` TOUCH (action, pointerId, normalized x/y,
pressure), `17` KEY (keycode, action), `18` TEXT (UTF-8), `19` SCROLL
(normalized x/y, dx, dy), `20` PING.

## Build

```sh
engine-src/build-server.sh   # javac + d8 → engine-src/dist/phonect-server.jar
npm run engine:embed         # refresh dist/phonect-server.jar.b64 (commit it!)
node --test engine-src/host/test/
```

The build script locates a JDK, `android.jar`, and `d8` from
`JAVA_HOME` / `ANDROID_JAR` / `D8` or common SDK locations.

End users never build anything: the jar ships in the npm package and
the packaged app (electron-builder `extraResources`), and an embedded
base64 copy (`dist/phonect-server.jar.b64`, committed in git) lets the
app/postinstall restore the jar automatically if it is ever missing.
`prepublishOnly` refuses to publish without a valid jar.

## Run (experimental)

```sh
PHONECT_OWN_ENGINE=1 npm start   # in ~/workspace/phonect
```

Select a USB/Wi-Fi device and press Start; video renders in-app via
WebCodecs and mouse/keyboard on the canvas are forwarded as control
messages. Without the flag, Phonect uses the bundled engine as before.

## Known limits / remaining work

- Needs real-device testing across Android versions: virtual-display
  creation differs (hidden `SurfaceControl` APIs pre-14 vs
  `DisplayManager` later) and shell-uid permissions vary by OEM.
- No audio, clipboard, file transfer, recording, or multi-touch
  gestures yet (single pointer + scroll + keys + text in the MVP).
- Latency/quality tuning (bitrate adaptation, frame pacing, decoder
  queue management) is basic compared to mature engines.
- Secure/DRM surfaces render black (platform restriction).
- Wi-Fi mode works through the same adb forward once the device is
  connected over TCP/IP, but is untested.

Protocol additions in 1.4.0: AUDIO(4) PCM16 payloads, CLIPBOARD(5), SET_CLIPBOARD(21), and `audio=`/`clipboard=` spawn options. AudioCapture uses REMOTE_SUBMIX only (never microphone fallback). ClipboardSync uses a HandlerThread and last-value echo suppression. Text input: mappable characters go as key events; unmappable runs (Persian/Arabic/CJK/emoji) are pasted via clipboard + KEYCODE_PASTE with the previous clip restored, and the host coalesces keystrokes into one TEXT packet per short window.
