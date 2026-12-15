# Third-party notices

Phonect itself is MIT-licensed (see `LICENSE`). This file covers
third-party binaries Phonect redistributes.

## Android SDK Platform-Tools — `adb`

Phonect bundles Google's official `adb` binary so mirroring works out
of the box, without a separate Android SDK Platform-Tools install:

- **Version:** 37.0.3 (stable channel)
- **License:** Apache License, Version 2.0. The full license and
  third-party notices ship verbatim as `NOTICE.txt` next to the binary
  (`vendor/platform-tools/NOTICE.txt` in an npm/dev install,
  `resources/platform-tools/NOTICE.txt` in the packaged app), exactly
  as in Google's archive, together with `LICENSE.txt`,
  `source.properties` and a `phonect-adb.json` provenance manifest.
- **What is redistributed:** only `adb` (`adb.exe` on Windows) and the
  libraries it requires — `AdbWinApi.dll` + `AdbWinUsbApi.dll` on
  Windows, `lib64/libc++.dylib` on macOS, `lib64/libc++.so` on Linux —
  plus the license/provenance files above. The rest of Platform-Tools
  (`fastboot`, `sqlite3`, …) is **not** redistributed.
- **Source:** official archives from
  <https://dl.google.com/android/repository/>, pinned in
  `src/core/adb-bundle.js` and fetched by `scripts/fetch-adb.mjs`
  (npm postinstall / CI / release packaging only — the app never
  downloads at launch). Corresponding source is available from the
  Android Open Source Project (<https://source.android.com/>).
- **Platform coverage:** Windows x64, macOS universal (x64 + arm64),
  Linux x64. Google publishes no archive for Linux arm64 or Windows
  arm64/ia32; on those, Phonect uses a system `adb` instead.

Pinned archives (SHA-1 and size from Google's official repository
index <https://dl.google.com/android/repository/repository2-3.xml>,
stable channel-0 `platform-tools` 37.0.3, verified 2026-12-15;
SHA-256 computed from the downloaded archives after their SHA-1 and
size matched the index; the fetch script verifies all three):

| Archive | Size (bytes) | SHA-1 (official index) | SHA-256 |
| --- | ---: | --- | --- |
| `platform-tools_r37.0.3-win.zip` | 8188601 | `7fea85bc18d0480bc81d3603952d666f49496e5a` | `89d108360a3bf2924d3bea837239edaccc22fd6ff5befd3787c4348a9fe4f09d` |
| `platform-tools_r37.0.3-darwin.zip` | 16597626 | `d48920e2650321710b4d15d3acd9e277d59cd55b` | `df21339b9371fef9b19264404338dc686f59a88a1dce634b963da344909001d6` |
| `platform-tools_r37.0.3-linux.zip` | 9571024 | `e1579b288a7ae4e9bc28dedec6a154d78b3c04ed` | `214548146cadb2ca3508143d8a1d4be4c59de5bb837253e3ede89ed74cf450d1` |

To update the pin: read the new stable revision, sizes and SHA-1s
from the repository index, download each archive from
`dl.google.com`, confirm size + SHA-1, compute SHA-256, then update
`src/core/adb-bundle.js` and this table together.

Android is a trademark of Google LLC. Phonect is an independent
project and is not affiliated with or endorsed by Google.
