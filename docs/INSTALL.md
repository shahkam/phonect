# Installing Phonect

Phonect runs on **Windows 10/11 (64-bit)**, **macOS** (Intel and Apple Silicon)
and **Linux (64-bit)**. Mirroring uses Phonect's own proprietary engine,
which ships with the app. You also need **adb** (Android SDK
Platform-Tools) is bundled with Phonect; no separate install is needed. System adb is only a fallback.
https://developer.android.com/tools/releases/platform-tools

Download the latest build from the
[Releases page](https://github.com/shahkam/phonect/releases/latest),
or install with npm (Node.js 18+):

```bash
npm install -g --allow-scripts=phonect,electron phonect
phonect
```

The npm install also creates the Phonect app icon automatically.

## Windows

1. Download `Phonect-*-Windows-x64-Setup.exe` (installer) or
   `Phonect-*-Windows-x64-Portable.exe` (no installation).
2. Run it. If Windows SmartScreen appears, choose **More info → Run anyway**.
3. Phonect starts and looks for your phone automatically.

## macOS

1. Download `Phonect-*-macOS-arm64.dmg` (Apple Silicon) or
   `Phonect-*-macOS-x64.dmg` (Intel).
2. Open the DMG and drag **Phonect** into **Applications**.
3. First launch: right-click Phonect → **Open**, then confirm.

## Linux

**AppImage** (works on most distributions):

```bash
chmod +x Phonect-*-Linux-x86_64.AppImage
./Phonect-*-Linux-x86_64.AppImage
```

**Debian / Ubuntu:**

```bash
sudo apt install ./Phonect-*-Linux-amd64.deb
```

If your phone is not detected on Linux, your user may need udev rules for
Android devices; installing your distribution's `android-sdk-platform-tools-common`
package (or `adb`) usually provides them.

## Prepare your phone (one time)

1. Open **Settings → About phone** and tap **Build number** seven times to
   unlock Developer options.
2. Open **Settings → Developer options** and enable **USB debugging**.
3. Plug the phone into the computer and tap **Allow** on the phone when asked.

For Wi-Fi, enable **Developer options → Wireless debugging** instead and use
the pairing flow inside Phonect (Android 11 or newer).

## Verify your download

Every release includes `SHA256SUMS-*.txt` files. Compare the hash of your
download, for example:

```bash
sha256sum Phonect-*-Linux-x86_64.AppImage        # Linux
shasum -a 256 Phonect-*-macOS-arm64.dmg       # macOS
certutil -hashfile Phonect-Setup.exe SHA256   # Windows
```

## Build from source

```bash
git clone https://github.com/shahkam/phonect.git
cd phonect
npm ci
npm start
```

Package installers for your platform with `npm run dist`
(or `dist:win`, `dist:mac`, `dist:linux`).

## Troubleshooting

| Problem | Fix |
|---|---|
| Phone not listed | Re-plug the cable, unlock the phone, accept the **Allow USB debugging** prompt, then press refresh in Phonect. Try a data-capable cable. |
| "Unauthorized" device | Revoke USB debugging authorizations in Developer options, reconnect, and tap **Allow** again. |
| Wi-Fi connect fails | Phone and computer must share the same network. Re-check the IP and port shown under Wireless debugging; pair again if the port changed. |
| Black screen / no video | Lower the resolution cap in the Quality tab and check the session log — the engine reports the exact capture error there. |
| adb not found | Reinstall Phonect so bundled adb is fetched, or install Android SDK Platform-Tools / set `PHONECT_ADB`, then restart Phonect. |
| Engine server missing | Update/reinstall Phonect (`npm install -g --allow-scripts=phonect,electron phonect@latest`); the engine server ships inside the package. |
