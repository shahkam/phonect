# Phonect User Guide

Phonect mirrors and controls your Android phone from Windows, macOS and
Linux, using its own proprietary engine. You need **adb** (Android SDK
Platform-Tools) is bundled; no separate adb install is needed.

## Connect your phone

### USB (simplest, fastest)

Enable **USB debugging** on the phone (see the
[Installation guide](INSTALL.md)), plug it in, tap **Allow** on the phone.
Your phone appears in the **Devices** panel with its model, Android version
and battery level.

### Wi-Fi

Two ways:

- **Pair a new phone (Android 11+):** on the phone open
  **Developer options → Wireless debugging → Pair device with pairing code**.
  In Phonect, enter the phone's IP address, the pairing port and the 6-digit
  code, then press **Pair**. Afterwards enter the connection port shown on the
  Wireless debugging screen and press **Connect**.
- **From USB:** select the USB-connected phone and press
  **Switch selected USB phone to Wi-Fi**, unplug, enter the phone's IP address
  and press **Connect** (port 5555).

## Start mirroring

Select the phone and press **Start mirroring**. The video opens in a
**separate emulator window** — the main Phonect window only shows status
and controls, never the video. Control the phone with your mouse and
keyboard in the emulator window (touch, scroll, keys and text typing).
Press **Stop** in Phonect, in the panel, or close the emulator window to
end the session.

### Tools panel

A slim panel window docks beside the emulator window and follows it when
you move or resize it. It offers rotate, power, volume, brightness, GPS,
Wi-Fi, airplane mode, Bluetooth, battery saver, screenshot, fullscreen,
quality, clipboard send, file send, APK install, text typing and
Back / Home / Recents. (GPS on a real phone needs a mock-location app;
Phonect says so instead of faking a location.)

### Device frames

In the **Quality** tab, pick a device frame (Aurora, Slab, Island, Fold,
Tablet or Frameless) and a finish color. The frame applies to the
emulator window, including live while mirroring.

## Quality presets and settings

The **Quality** tab offers four presets — **Balanced**, **Quality**,
**Performance** and **Gaming** — plus resolution cap, video bitrate and
frame-rate sliders. Settings are remembered between launches.

## Quick actions and tools

The toolbar in the main window sends **Back, Home, Recents, Volume −/+ and
Power** to the selected phone, and offers:

- **Screenshot** — save a PNG of the phone screen
- **Send files** — copy files into the phone's **Download** folder
- **Install APK** — install an `.apk` on the phone

File sends and APK installs show a progress dialog with percent, speed
and ETA, and can be cancelled. Other long operations show progress in
the header bar.

## Updates

Press **Check for updates** in the header. Phonect checks both npm and
GitHub Releases; if a newer version exists, the header banner offers
**Update**, which installs it for you and then offers **Restart Phonect**
to finish. (Installer builds without npm link to the GitHub Releases
download instead.) The banner can be closed with its ✕ button.

## Tips

- For gaming, use the **Gaming** preset over USB — Wi-Fi adds latency.
- On slow Wi-Fi, the **Performance** preset keeps the picture smooth.
- If mirroring fails to start, read the session log in the main window —
  the engine reports the exact reason there.

## Audio, clipboard, recording

Use Quality toggles for Phone audio and Clipboard sync. The panel audio button controls desktop volume/mute, the clipboard button toggles sync or sends the desktop clipboard now, and the record button starts/stops a WebM/MP4 recording with progress in the main window. Some phones block playback-audio capture; if so the log says so and mirroring continues without audio.
