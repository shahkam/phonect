# Phonect User Guide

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

Select the phone and press **Start mirroring**. A window with your phone's
screen opens; control it with your mouse and keyboard. Press **Stop** in
Phonect (or close the mirror window) to end the session.

While mirroring, the standard shortcuts work in the mirror window, including
copy/paste between computer and phone, drag-and-drop file transfer onto the
window, and fullscreen toggling.

## Quality presets and settings

The **Quality** tab offers four presets — **Balanced**, **Quality**,
**Performance** and **Gaming** — and fine controls:

- **Resolution cap**, **video bitrate** and **frame rate cap** sliders
- **Video codec:** H.264 (most compatible), H.265 (sharper, less bandwidth),
  AV1 (newest phones)
- **Keyboard / mouse modes:** Standard, Physical (UHID), USB accessory (AOA),
  or Disabled
- **Toggles:** phone audio, keep phone awake, turn phone screen off, always on
  top, start fullscreen, show touches, view-only (no control), power off the
  phone when the session closes
- **Record session:** pick a file and the session is saved as MP4/MKV

Settings are remembered between launches. Changing any control switches the
preset to *Custom*.

## Quick actions and tools

The toolbar under the stage sends **Back, Home, Recents, Volume −/+ and Power**
to the selected phone, and offers:

- **Screenshot** — save a PNG of the phone screen
- **Send files** — copy files into the phone's **Download** folder
- **Install APK** — install an `.apk` on the phone

The **Tools** tab can type text on the phone, open a link on the phone,
disconnect a Wi-Fi device, and reboot the phone (normal, recovery or
bootloader).

## Updates

Press **Check for updates** in the top bar. If a newer release exists,
Phonect opens the download page. The **About** tab shows the app version,
platform and engine versions, and links to releases and issue reporting.

## Tips

- For gaming, use the **Gaming** preset over USB — Wi-Fi adds latency.
- On slow Wi-Fi, the **Performance** preset keeps the picture smooth.
- **Turn phone screen off** saves battery during long sessions; the phone
  keeps mirroring with a dark display.
- **View only** is handy for presentations: the audience sees the screen,
  but nobody can tap through your computer.
