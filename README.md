<div align="center">

<img src="assets/icon.svg" width="96" height="96" alt="Phonect icon">

# Phonect

**Your phone, on your desk.**

Mirror and control your Android phone from Windows, macOS and Linux —
low-latency video, real audio, mouse and keyboard control, clipboard sync,
file transfer and recording, over USB or Wi-Fi.

[![CI](https://github.com/shahkam/phonect/actions/workflows/ci.yml/badge.svg)](https://github.com/shahkam/phonect/actions/workflows/ci.yml)
[![Daily checks](https://github.com/shahkam/phonect/actions/workflows/daily.yml/badge.svg)](https://github.com/shahkam/phonect/actions/workflows/daily.yml)
[![Latest release](https://img.shields.io/github/v/release/shahkam/phonect)](https://github.com/shahkam/phonect/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

## Install

### With npm (Windows, macOS, Linux)

Requires [Node.js](https://nodejs.org) 18 or newer:

```bash
npm install -g phonect
phonect
```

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
(Android SDK Platform-Tools) installed and on your PATH.

| Platform | File |
|---|---|
| Windows 10/11 (64-bit) | `Phonect-*-Windows-x64-Setup.exe` (installer) or `-Portable.exe` |
| macOS Apple Silicon (M1/M2/M3/M4) | `Phonect-*-macOS-arm64.dmg` |
| macOS Intel | `Phonect-*-macOS-x64.dmg` |
| Linux (64-bit) | `Phonect-*-Linux-x64.AppImage` or `.deb` |

SHA-256 checksums are attached to every release as `SHA256SUMS-*.txt`.

> First launch on Windows/macOS may show an unsigned-app warning:
> choose **More info → Run anyway** (Windows) or right-click → **Open** (macOS).

### From source

```bash
git clone https://github.com/shahkam/phonect.git
cd phonect
npm ci            # installs dependencies and fetches the engine
npm start         # run the app
```

## Screenshots

| Windows | macOS | Linux |
|---|---|---|
| ![Phonect on Windows](docs/screenshots/phonect-windows.svg) | ![Phonect on macOS](docs/screenshots/phonect-macos.svg) | ![Phonect on Linux](docs/screenshots/phonect-linux.svg) |

The interface is identical on every platform; only the native window frame differs.

## Features

- **USB and Wi-Fi** connections, including Android 11+ wireless pairing with a 6-digit code
- **Low-latency mirroring** up to 120 fps, H.264 / H.265 / AV1 codecs
- **Phone audio** forwarded to your computer speakers
- **Full control** — mouse, keyboard (standard, UHID and AOA modes), clipboard sync
- **One-click tools** — screenshot, send files to the phone, install APKs,
  type text, open links, Back / Home / Recents / volume / power keys
- **Recording** to MP4/MKV while mirroring
- **Presets** — Balanced, Quality, Performance and Gaming, plus fine-grained sliders
- **Device details** — model, Android version and battery at a glance
- **Update check** built in, settings remembered between launches

## Quick start

1. On the phone, enable **Developer options → USB debugging**.
2. Plug the phone in with a USB cable (or connect over Wi-Fi from the app).
3. Open Phonect, pick your phone and press **Start mirroring**.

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
system adb (Android SDK Platform-Tools), which is not bundled.
