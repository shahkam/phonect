'use strict';

/* Emulator side panel — its own frameless window docked beside the
   mirroring surface. It only exists while a session is live; the main
   page never shows it. All actions go through the same IPC/tool
   backend as the rest of Phonect. */

const $ = (id) => document.getElementById(id);
const api = window.phonect;
const params = new URLSearchParams(location.search);
const serial = params.get('serial') || '';
const demo = params.get('demo');

const ICONS = {
  rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 3v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  power: '<path d="M12 3v8M6.3 6.5a8 8 0 1 0 11.4 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  volUp: '<path d="M4 9v6h4l5 4V5L8 9H4zM16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  volDown: '<path d="M4 9v6h4l5 4V5L8 9H4zM16 9a4 4 0 0 1 0 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9H4zM16 9l6 6M22 9l-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  sun: '<circle cx="12" cy="12" r="4" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.6 4.6l1.8 1.8M17.6 17.6l1.8 1.8M19.4 4.6l-1.8 1.8M6.4 17.6l-1.8 1.8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  gps: '<path d="M12 21s-7-5.6-7-11a7 7 0 0 1 14 0c0 5.4-7 11-7 11z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="10" r="2.8" fill="none" stroke="currentColor" stroke-width="2"/>',
  wifi: '<path d="M2.5 9a15 15 0 0 1 19 0M5.5 12.5a10.5 10.5 0 0 1 13 0M8.6 16a6 6 0 0 1 6.8 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="19.4" r="1.4" fill="currentColor"/>',
  plane: '<path d="M21 15.5v-2l-8.5-5V3.8a1.3 1.3 0 0 0-2.6 0v4.7L1.4 13.5v2l8.5-2.4v5l-2.4 1.7v1.7l3.7-1 3.7 1v-1.7l-2.4-1.7v-5l8.5 2.4z" fill="currentColor"/>',
  bt: '<path d="M7 8l10 8-5 4V4l5 4L7 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  battery: '<rect x="2.5" y="8" width="17" height="9" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M22 11v3" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><rect x="5" y="10.5" width="8" height="4" rx="1" fill="currentColor"/>',
  camera: '<path d="M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="14" r="3.4" fill="none" stroke="currentColor" stroke-width="2"/>',
  record: '<circle cx="12" cy="12" r="8.5" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="4" fill="currentColor"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  pin: '<path d="M9 4h6l-1 6 3.5 3.5V15H6.5v-1.5L10 10 9 4zM12 15v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  clip: '<rect x="6" y="4" width="12" height="17" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9.5 4.5V3h5v1.5M9.5 11h5M9.5 15h5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
  apk: '<path d="M12 3v11M7.5 10L12 14.5 16.5 10M4 19h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  keyboard: '<rect x="2.5" y="6" width="19" height="12" rx="2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14.5h10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  quality: '<path d="M4 18V9M10 18V5M16 18v-8M21 18H3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  back: '<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  home: '<circle cx="12" cy="12" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/>',
  recents: '<rect x="5" y="5" width="14" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.5" fill="currentColor"/>'
};

const emuState = { rotationLocked: false, wifi: true, airplane: false, bluetooth: true, batterySaver: false, muted: false };
let settings = null;
let presets = {};

let statusTimer = null;
function status(message, isError = false) {
  const el = $('status');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.title = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.textContent = ''; }, 5000);
}

async function runTool(label, action, value) {
  if (demo) { status(`${label} (demo)`); return { ok: true }; }
  const res = await api.tool(serial, action, value);
  if (res.ok) status(label + (res.note ? ` — ${res.note}` : ''));
  else status(res.error || `${label} failed`, true);
  return res;
}

async function act(label, fn) {
  if (demo) { status(`${label} (demo)`); return { ok: true }; }
  const res = await fn();
  if (res && res.canceled) return res;
  if (res && res.ok) status(`${label} done`);
  else status((res && (res.error || res.message)) || `${label} failed`, true);
  return res;
}

function openDrawer(html) {
  const drawer = $('drawer');
  drawer.innerHTML = html;
  drawer.classList.remove('hidden');
  if (api.panelResize) api.panelResize(true);
  return drawer;
}
function closeDrawer() {
  $('drawer').classList.add('hidden');
  if (api.panelResize) api.panelResize(false);
}

async function loadSettings() {
  if (demo || !api.getSettings) return;
  try {
    const data = await api.getSettings();
    settings = data.settings; presets = data.presets || {};
  } catch { /* panel still works without settings */ }
}
async function saveSettings(patch) {
  if (!settings) await loadSettings();
  if (!settings) return;
  settings = { ...settings, ...patch };
  if (!demo && api.setSettings) settings = await api.setSettings(settings);
}

const TOOLS = [
  { id: 'rotate', icon: 'rotate', tip: 'Rotate / auto-rotate toggle', run: async (btn) => {
      const next = !emuState.rotationLocked;
      const res = await runTool(next ? 'Rotation locked (landscape)' : 'Auto-rotate on (portrait)',
        'rotate', next ? 1 : 'auto');
      if (res && res.ok) {
        emuState.rotationLocked = next;
        btn.classList.toggle('on', next);
        btn.setAttribute('aria-pressed', String(next));
      }
  } },
  { id: 'power', icon: 'power', tip: 'Power', run: () => act('Power', () => api.key(serial, 'power')) },
  'sep',
  { id: 'volUp', icon: 'volUp', tip: 'Phone volume up', run: () => runTool('Phone volume up', 'volumeUp') },
  { id: 'volDown', icon: 'volDown', tip: 'Phone volume down', run: () => runTool('Phone volume down', 'volumeDown') },
  { id: 'audio', icon: 'mute', tip: 'Desktop audio volume / mute', run: async () => {
      await loadSettings();
      const drawer = openDrawer(`<h4>Phone audio on desktop</h4>
        <input id="emuAudioVol" type="range" min="0" max="100" value="${settings ? settings.audioVolume ?? 80 : 80}">
        <button id="emuAudioMute" type="button">${settings && settings.audioMuted ? 'Unmute' : 'Mute'}</button>
        <button id="emuAudioClose" type="button">Done</button>
        <p class="note">Audio is captured on the phone (REMOTE_SUBMIX). Some OEM builds block it; Phonect logs that honestly and video continues.</p>`);
      drawer.querySelector('#emuAudioVol').addEventListener('input', async (e) => {
        const volume = Number(e.target.value);
        if (!demo && api.audioControl) await api.audioControl({ audioVolume: volume, audioMuted: false });
        status(`Desktop audio ${volume}%`);
      });
      drawer.querySelector('#emuAudioMute').addEventListener('click', async (e) => {
        await loadSettings();
        const muted = !(settings && settings.audioMuted);
        if (!demo && api.audioControl) await api.audioControl({ audioMuted: muted });
        e.target.textContent = muted ? 'Unmute' : 'Mute';
        status(muted ? 'Desktop audio muted' : 'Desktop audio on');
      });
      drawer.querySelector('#emuAudioClose').addEventListener('click', closeDrawer);
  } },
  { id: 'brightness', icon: 'sun', tip: 'Brightness', run: () => {
      const drawer = openDrawer(`<h4>Brightness</h4>
        <input id="emuBright" type="range" min="1" max="100" value="60">
        <button id="emuBrightClose" type="button">Done</button>
        <p class="note">Sets the phone brightness directly (turns auto-brightness off).</p>`);
      drawer.querySelector('#emuBright').addEventListener('input', (e) =>
        runTool(`Brightness ${e.target.value}%`, 'brightness', Number(e.target.value)));
      drawer.querySelector('#emuBrightClose').addEventListener('click', closeDrawer);
  } },
  'sep',
  { id: 'gps', icon: 'gps', tip: 'GPS location', run: () => {
      const drawer = openDrawer(`<h4>GPS location</h4>
        <label>Latitude<input id="emuLat" type="number" step="0.0001" value="35.6892"></label>
        <label>Longitude<input id="emuLon" type="number" step="0.0001" value="51.3890"></label>
        <button class="primary" id="emuGpsSend" type="button">Send location</button>
        <button id="emuGpsSettings" type="button">Location settings</button>
        <button id="emuGpsClose" type="button">Close</button>
        <p class="note">Emulators accept GPS over adb directly. On a real phone this needs a
        mock-location app set in Developer options — Phonect will tell you honestly instead of faking it.</p>`);
      drawer.querySelector('#emuGpsSend').addEventListener('click', () =>
        runTool('GPS location sent', 'gps', {
          lat: Number(drawer.querySelector('#emuLat').value),
          lon: Number(drawer.querySelector('#emuLon').value)
        }));
      drawer.querySelector('#emuGpsSettings').addEventListener('click', () =>
        runTool('Location settings opened', 'locationSettings'));
      drawer.querySelector('#emuGpsClose').addEventListener('click', closeDrawer);
  } },
  { id: 'wifi', icon: 'wifi', tip: 'Wi-Fi on/off', on: true, run: async (btn) => {
      emuState.wifi = !emuState.wifi; btn.classList.toggle('on', emuState.wifi);
      await runTool(`Wi-Fi ${emuState.wifi ? 'on' : 'off'}`, 'wifi', emuState.wifi);
  } },
  { id: 'airplane', icon: 'plane', tip: 'Airplane mode', run: async (btn) => {
      emuState.airplane = !emuState.airplane; btn.classList.toggle('on', emuState.airplane);
      await runTool(`Airplane mode ${emuState.airplane ? 'on' : 'off'}`, 'airplane', emuState.airplane);
  } },
  { id: 'bluetooth', icon: 'bt', tip: 'Bluetooth on/off', on: true, run: async (btn) => {
      emuState.bluetooth = !emuState.bluetooth; btn.classList.toggle('on', emuState.bluetooth);
      await runTool(`Bluetooth ${emuState.bluetooth ? 'on' : 'off'}`, 'bluetooth', emuState.bluetooth);
  } },
  { id: 'battery', icon: 'battery', tip: 'Battery saver', run: async (btn) => {
      emuState.batterySaver = !emuState.batterySaver; btn.classList.toggle('on', emuState.batterySaver);
      await runTool(`Battery saver ${emuState.batterySaver ? 'on' : 'off'}`, 'batterySaver', emuState.batterySaver);
  } },
  'sep',
  { id: 'shot', icon: 'camera', tip: 'Screenshot', run: () => act('Screenshot', () => api.screenshot(serial)) },
  { id: 'record', icon: 'record', tip: 'Record session (start/stop)', run: async (btn) => {
      if (demo) { btn.classList.toggle('on'); status('Recording (demo)'); return; }
      const current = api.recordStatus ? await api.recordStatus() : { recording: false };
      if (current.recording) {
        const res = await api.recordStop();
        btn.classList.remove('on');
        status(res.ok ? `Recording saved ${res.duration || ''}` : 'Recording stop failed', !res.ok);
      } else {
        await loadSettings();
        const res = await api.recordStart(settings && settings.recordPath ? settings.recordPath : '');
        if (res.canceled) return;
        btn.classList.toggle('on', Boolean(res.ok));
        status(res.ok ? 'Recording… tap again to stop' : (res.error || 'Recording failed'), !res.ok);
      }
  } },
  { id: 'fullscreen', icon: 'full', tip: 'Fullscreen window', run: async (btn) => {
      if (demo) { status('Fullscreen (demo)'); return; }
      const res = await api.windowAction('fullscreen');
      btn.classList.toggle('on', Boolean(res.fullscreen));
  } },
  { id: 'pin', icon: 'pin', tip: 'Always on top', run: async (btn) => {
      await loadSettings();
      const on = !(settings && settings.alwaysOnTop);
      btn.classList.toggle('on', on);
      await saveSettings({ alwaysOnTop: on });
      if (!demo) await api.windowAction('alwaysOnTop');
      status(`Always on top ${on ? 'on' : 'off'}`);
  } },
  { id: 'quality', icon: 'quality', tip: 'Quality preset', run: async () => {
      await loadSettings();
      const order = ['performance', 'balanced', 'quality', 'gaming'];
      const current = (settings && settings.preset) || 'balanced';
      const next = order[(order.indexOf(current) + 1) % order.length] || 'balanced';
      const preset = presets[next];
      if (!preset) { status(`Preset: ${next} (applies to next session)`); return; }
      await saveSettings({ ...preset.options, preset: next });
      status(`Preset: ${preset.name} (applies to next session)`);
  } },
  'sep',
  { id: 'clip', icon: 'clip', tip: 'Clipboard sync', run: async () => {
      await loadSettings();
      const drawer = openDrawer(`<h4>Clipboard sync</h4>
        <button class="primary" id="emuClipToggle" type="button">${settings && settings.clipboardSync === false ? 'Enable sync' : 'Disable sync'}</button>
        <button id="emuClipNow" type="button">Send desktop clipboard now</button>
        <button id="emuClipClose" type="button">Close</button>
        <p class="note">Text copied on either side syncs to the other while mirroring. Loop protection prevents echo.</p>`);
      drawer.querySelector('#emuClipToggle').addEventListener('click', async (e) => {
        await loadSettings();
        const on = settings && settings.clipboardSync === false;
        await saveSettings({ clipboardSync: on });
        e.target.textContent = on ? 'Disable sync' : 'Enable sync';
        status(`Clipboard sync ${on ? 'on' : 'off'} (applies immediately)`);
      });
      drawer.querySelector('#emuClipNow').addEventListener('click', async () => {
        if (demo) { status('Clipboard sent (demo)'); return; }
        const res = api.clipboardSyncNow ? await api.clipboardSyncNow() : { ok: false, error: 'Unavailable' };
        status(res.ok ? 'Clipboard sent to phone' : (res.error || 'Failed'), !res.ok);
      });
      drawer.querySelector('#emuClipClose').addEventListener('click', closeDrawer);
  } },
  { id: 'folder', icon: 'folder', tip: 'Send files', run: () => act('Send files', () => api.pushFiles(serial)) },
  { id: 'apk', icon: 'apk', tip: 'Install APK', run: () => act('Install APK', () => api.installApk(serial)) },
  { id: 'keyboard', icon: 'keyboard', tip: 'Type text', run: () => {
      const drawer = openDrawer(`<h4>Type on phone</h4>
        <label>Text<input id="emuText" type="text" placeholder="Type on the phone…"></label>
        <button class="primary" id="emuTextSend" type="button">Type it</button>
        <button id="emuTextClose" type="button">Close</button>`);
      const input = drawer.querySelector('#emuText');
      input.focus();
      drawer.querySelector('#emuTextSend').addEventListener('click', () =>
        act('Send text', () => api.sendText(serial, input.value)));
      drawer.querySelector('#emuTextClose').addEventListener('click', closeDrawer);
  } },
  'sep',
  { id: 'back', icon: 'back', tip: 'Back', run: () => act('Back', () => api.key(serial, 'back')) },
  { id: 'home', icon: 'home', tip: 'Home', run: () => act('Home', () => api.key(serial, 'home')) },
  { id: 'recents', icon: 'recents', tip: 'Recents', run: () => act('Recents', () => api.key(serial, 'recents')) },
  'sep',
  { id: 'stop', icon: 'stop', tip: 'Stop mirroring', danger: true, run: async () => {
      if (demo) { status('Stop (demo)'); if (api.closePanel) api.closePanel(); return; }
      await api.stopSession();
  } }
];

function renderRail() {
  const rail = $('rail');
  rail.innerHTML = '';
  for (const tool of TOOLS) {
    if (tool === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'emu-sep';
      rail.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emu-btn' + (tool.on ? ' on' : '') + (tool.danger ? ' danger' : '');
    btn.dataset.tool = tool.id;
    btn.title = tool.tip;
    btn.setAttribute('aria-label', tool.tip);
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[tool.icon]}</svg>`;
    btn.addEventListener('click', () => tool.run(btn));
    rail.appendChild(btn);
  }
}

renderRail();
loadSettings();
if (params.get('drawer') === 'gps') {
  const gps = TOOLS.find((t) => t.id === 'gps');
  if (gps) gps.run();
}
