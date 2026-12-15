<div align="center">

<img src="assets/icon.svg" width="96" height="96" alt="Phonect icon">

# Phonect

**Your phone, on your desk.**

Mirror and control your Android phone from Windows, macOS and Linux —
low-latency video in its own emulator window with a tools panel beside
it, mouse and keyboard control, and file transfer, over USB or Wi-Fi.
Mirroring is powered by Phonect's own proprietary engine.

[![CI](https://github.com/shahkam/phonect/actions/workflows/ci.yml/badge.svg)](https://github.com/shahkam/phonect/actions/workflows/ci.yml)
[![Daily checks](https://github.com/shahkam/phonect/actions/workflows/daily.yml/badge.svg)](https://github.com/shahkam/phonect/actions/workflows/daily.yml)
[![Latest release](https://img.shields.io/github/v/release/shahkam/phonect)](https://github.com/shahkam/phonect/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

## Install

### With npm (Windows, macOS, Linux)

Requires [Node.js](https://nodejs.org) 18 or newer:

```bash
npm install -g --allow-scripts=phonect,electron phonect
phonect
```

Installing also creates the Phonect app icon automatically
(Start Menu on Windows, Applications on macOS, app launcher on Linux).

Or run it without installing:

```bash
npx phonect
```

Mirroring uses Phonect's own proprietary engine, shipped in the package.
You also need **adb** (Android SDK Platform-Tools) installed and on your
PATH: https://developer.android.com/tools/releases/platform-tools
`phonect --help` and `phonect --version` work as expected.

### Installer downloads

Grab the latest build from the
[**Releases page**](https://github.com/shahkam/phonect/releases/latest).
Mirroring uses Phonect's own proprietary engine. You also need adb
adb is bundled; system adb is only a fallback.

| Platform | File |
|---|---|
| Windows 10/11 (64-bit) | `Phonect-*-Windows-x64-Setup.exe` (installer) or `-Portable.exe` |
| macOS Apple Silicon (M1/M2/M3/M4) | `Phonect-*-macOS-arm64.dmg` |
| macOS Intel | `Phonect-*-macOS-x64.dmg` |
| Linux (64-bit) | `Phonect-*-Linux-x86_64.AppImage` or `Phonect-*-Linux-amd64.deb` |

SHA-256 checksums are attached to every release as `SHA256SUMS-*.txt`.

> First launch on Windows/macOS may show an unsigned-app warning:
> choose **More info → Run anyway** (Windows) or right-click → **Open** (macOS).

### From source

```bash
git clone https://github.com/shahkam/phonect.git
cd phonect
npm ci            # installs dependencies (engine ships in the repo)
npm start         # run the app
```

## Screenshots

| Windows | macOS | Linux |
|---|---|---|
| ![Phonect on Windows](docs/screenshots/phonect-windows.svg) | ![Phonect on macOS](docs/screenshots/phonect-macos.svg) | ![Phonect on Linux](docs/screenshots/phonect-linux.svg) |

The interface is identical on every platform; only the native window frame differs.

## Features

- **Separate emulator window** — mirroring opens in its own window with
  the phone's picture and touch control; the main window only shows
  status and controls, never the video
- **Tools panel beside the emulator** — rotate, power, volume,
  brightness, GPS, Wi-Fi, airplane mode, Bluetooth, battery saver,
  screenshot, fullscreen, quality, clipboard send, file send, APK
  install, text typing and Back / Home / Recents
- **Device frames** — six frame styles (Aurora, Slab, Island, Fold,
  Tablet, Frameless) in five finishes, applied to the emulator window
- **USB and Wi-Fi** connections, including Android 11+ wireless pairing
  with a 6-digit code, and switching a USB phone to Wi-Fi
- **Low-latency mirroring** with Phonect's own proprietary engine
  (H.264), mouse/touch, scroll, keyboard and text control
- **One-click tools** — screenshot, send files to the phone and install
  APKs, with a progress dialog (percent, speed, ETA, cancel)
- **Presets** — Balanced, Quality, Performance and Gaming, plus
  resolution/bitrate/frame-rate sliders
- **In-app update** — Phonect checks npm and GitHub Releases and can
  install the new version itself, then restart to finish
- **Instant open** — the window appears immediately; checks run in the
  background with a small progress bar in the header
- **Device details** — model, Android version and battery at a glance;
  settings remembered between launches

## Quick start

1. On the phone, enable **Developer options → USB debugging**.
2. Plug the phone in with a USB cable (or connect over Wi-Fi from the app).
3. Open Phonect, pick your phone and press **Start mirroring** — the
   emulator window opens with the tools panel beside it.

Full instructions: [Installation guide](docs/INSTALL.md) ·
[User guide](docs/USER_GUIDE.md)

## Development

```bash
npm ci            # install dependencies
npm start         # run the app
npm test          # unit tests
npm run check     # static checks
npm run shots     # regenerate the screenshots above
npm run dist      # package for the current platform
```

Releases are built automatically for Windows, macOS (Intel + Apple Silicon)
and Linux by GitHub Actions on every push to `main`, and a daily workflow
re-runs the full check + test suite on all three operating systems.
See [docs/MAINTENANCE.md](docs/MAINTENANCE.md).

## About

Phonect is designed and developed by **Mohammad Reza Hosseini**, a full-stack
developer who built this platform independently, end to end.

## License

Phonect is released under the [MIT License](LICENSE).
Mirroring is powered by Phonect's own proprietary engine
(see `engine-src/LICENSE`). Phonect talks to the phone through your
bundled adb (Android SDK Platform-Tools 37.0.3), with system adb as fallback.

## Audio, clipboard and recording (1.4.0)

- **Phone audio** is captured on-device via REMOTE_SUBMIX and streamed as 48 kHz stereo PCM to WebAudio, with desktop volume/mute in the panel. Some OEM builds block or silence playback capture; Phonect logs that honestly and video continues. It never substitutes microphone audio.
- **Clipboard sync** is two-way text sync (256 KiB cap) with loop protection; toggle it in Quality settings or the panel.
- **Recording** starts/stops from the panel, shows elapsed time/size progress, and saves WebM or MP4 depending on Chromium MediaRecorder support.
- **Unicode typing**: Persian/Arabic/CJK/emoji typed in the emulator window (or sent from the panel) are entered via clipboard paste on-device, preserving and restoring your previous phone clipboard; Latin text goes as real key events.
- **Bundled adb**: packaged builds ship pinned Platform-Tools 37.0.3 in extraResources; npm postinstall fetches the same checksum-verified bundle. Runtime never downloads, so instant open is preserved. Linux arm64/Windows arm64 fall back to system adb.

## MCP server (AI control)

Phonect includes a local MCP server (`phonect-mcp`, stdio, no external
server) so AI assistants like Claude, Cursor and VS Code can control your
phone: screenshot, tap/swipe, type Persian/Unicode text, install and
analyze apps, transfer files, read logcat, record, mirror and more.

```json
{ "mcpServers": { "phonect": { "command": "phonect-mcp" } } }
```

Full tool list, client configs and security notes: [docs/MCP.md](docs/MCP.md).
