'use strict';

const $ = (id) => document.getElementById(id);
const api = window.phonect || {
  openExternal: (url) => window.open(url, '_blank'),
  onSessionEvent: null
};
const params = new URLSearchParams(location.search);
const demo = params.get('demo');

const state = {
  devices: [],
  selected: null,
  settings: null,
  presets: {},
  running: false,
  startedAt: null,
  timerId: null
};

const DEMO_DEVICES = [
  { serial: 'R5CX41ABCDE', state: 'device', transport: 'usb', manufacturer: 'Samsung', model: 'Galaxy S24', android: '15', battery: { level: 86, charging: true } },
  { serial: '192.168.1.42:5555', state: 'device', transport: 'wifi', manufacturer: 'Google', model: 'Pixel 9', android: '15', battery: { level: 64, charging: false } }
];

function log(line) {
  const el = $('log');
  const time = new Date().toLocaleTimeString([], { hour12: false });
  el.textContent += `[${time}] ${line}\n`;
  el.scrollTop = el.scrollHeight;
}

let toastId = null;
function toast(message, isError = false) {
  const el = $('toast');
  el.textContent = message;
  el.classList.toggle('error', isError);
  el.classList.remove('hidden');
  clearTimeout(toastId);
  toastId = setTimeout(() => el.classList.add('hidden'), 4200);
}

function selectedDevice() {
  return state.devices.find((d) => d.serial === state.selected) || null;
}

function renderDevices() {
  const list = $('deviceList');
  list.innerHTML = '';
  $('deviceEmpty').classList.toggle('hidden', state.devices.length > 0);
  for (const device of state.devices) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'device' + (device.serial === state.selected ? ' selected' : '');
    const ready = device.state === 'device';
    const battery = device.battery && device.battery.level != null
      ? ` · Battery ${device.battery.level}%${device.battery.charging ? ' (charging)' : ''}` : '';
    btn.innerHTML = `
      <span class="name"><span></span><span class="pill${ready ? '' : ' warn'}">${ready ? (device.transport === 'wifi' ? 'Wi-Fi' : 'USB') : device.state}</span></span>
      <span class="meta"></span>`;
    btn.querySelector('.name span').textContent =
      [device.manufacturer, device.model].filter(Boolean).join(' ') || device.serial;
    btn.querySelector('.meta').textContent =
      `${device.serial}${device.android ? ` · Android ${device.android}` : ''}${battery}` +
      (device.state === 'unauthorized' ? ' · Tap "Allow" on the phone' : '');
    btn.addEventListener('click', () => selectDevice(device.serial));
    list.appendChild(btn);
  }
  updateStage();
}

function selectDevice(serial) {
  state.selected = serial;
  renderDevices();
}

function updateStage() {
  const device = selectedDevice();
  const ready = device && device.state === 'device';
  $('startBtn').disabled = !ready || state.running;
  if (state.running) {
    $('stageEyebrow').textContent = 'Live session';
    $('stageTitle').textContent = `Mirroring ${device ? device.model : 'your phone'}`;
    $('phoneStatus').textContent = '● Live';
  } else if (ready) {
    $('stageEyebrow').textContent = 'Device ready';
    $('stageTitle').textContent = `${[device.manufacturer, device.model].filter(Boolean).join(' ') || 'Your phone'} is connected`;
    $('phoneStatus').textContent = `${device.transport === 'wifi' ? 'Wi-Fi' : 'USB'} · Android ${device.android || ''}`;
  } else if (device) {
    $('stageEyebrow').textContent = 'Action needed';
    $('stageTitle').textContent = 'Unlock the phone and allow debugging';
    $('phoneStatus').textContent = device.state;
  } else {
    $('stageEyebrow').textContent = 'Ready when you are';
    $('stageTitle').textContent = 'Mirror your Android phone';
    $('phoneStatus').textContent = 'Waiting for a device';
  }
}

async function refreshDevices(quiet = false) {
  if (demo) { state.devices = DEMO_DEVICES; if (!state.selected) state.selected = DEMO_DEVICES[0].serial; renderDevices(); return; }
  const btn = $('refreshBtn');
  btn.classList.add('spin');
  try {
    const res = await api.listDevices();
    if (!res.ok) { if (!quiet) toast(res.error || 'Could not list devices', true); log(res.error || 'Device scan failed'); }
    state.devices = res.devices || [];
    if (!state.devices.some((d) => d.serial === state.selected)) {
      const first = state.devices.find((d) => d.state === 'device') || state.devices[0];
      state.selected = first ? first.serial : null;
    }
    renderDevices();
  } finally {
    btn.classList.remove('spin');
  }
}

/* ---------- device frames ---------- */
const FRAMES = [
  { id: 'aurora', name: 'Aurora' },
  { id: 'slab', name: 'Slab' },
  { id: 'island', name: 'Island' },
  { id: 'fold', name: 'Fold' },
  { id: 'tablet', name: 'Tablet' },
  { id: 'frameless', name: 'Frameless' }
];
const FINISHES = [
  { id: 'graphite', name: 'Graphite' },
  { id: 'sage', name: 'Sage' },
  { id: 'sand', name: 'Sand' },
  { id: 'sky', name: 'Sky' },
  { id: 'blush', name: 'Blush' }
];

function applyFrame() {
  const phone = $('phonePreview');
  phone.dataset.frame = state.settings.deviceFrame || 'aurora';
  phone.dataset.finish = state.settings.frameFinish || 'graphite';
  document.querySelectorAll('.frame-option').forEach((el) =>
    el.classList.toggle('selected', el.dataset.frame === phone.dataset.frame));
  document.querySelectorAll('.finish-dot').forEach((el) =>
    el.classList.toggle('selected', el.dataset.finish === phone.dataset.finish));
}

function renderFramePicker() {
  const grid = $('frameGrid');
  grid.innerHTML = '';
  for (const frame of FRAMES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'frame-option';
    btn.dataset.frame = frame.id;
    btn.setAttribute('role', 'radio');
    btn.innerHTML = `<span class="frame-mini m-${frame.id}"></span><span>${frame.name}</span>`;
    btn.addEventListener('click', () => {
      state.settings.deviceFrame = frame.id;
      applyFrame();
      saveSettings();
      log(`Device frame: ${frame.name}`);
    });
    grid.appendChild(btn);
  }
  const row = $('finishRow');
  row.innerHTML = '';
  for (const finish of FINISHES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `finish-dot f-${finish.id}`;
    btn.dataset.finish = finish.id;
    btn.title = finish.name;
    btn.setAttribute('aria-label', `${finish.name} finish`);
    btn.setAttribute('role', 'radio');
    btn.addEventListener('click', () => {
      state.settings.frameFinish = finish.id;
      applyFrame();
      saveSettings();
    });
    row.appendChild(btn);
  }
}

/* ---------- settings ---------- */
const TOGGLES = ['audio', 'stayAwake', 'turnScreenOff', 'alwaysOnTop', 'fullscreen', 'showTouches', 'viewOnly', 'powerOffOnClose', 'record'];
const SELECTS = ['codec', 'keyboard', 'mouse'];
const SLIDERS = ['maxSize', 'bitRate', 'maxFps'];

function applySettings() {
  const s = state.settings;
  for (const id of TOGGLES) $(id).checked = Boolean(s[id]);
  for (const id of SELECTS) $(id).value = s[id];
  for (const id of SLIDERS) $(id).value = s[id];
  $('recordPath').value = s.recordPath || '';
  applyFrame();
  renderPresets();
  renderOutputs();
}

function collectSettings() {
  const s = { ...state.settings };
  for (const id of TOGGLES) s[id] = $(id).checked;
  for (const id of SELECTS) s[id] = $(id).value;
  for (const id of SLIDERS) s[id] = Number($(id).value);
  s.recordPath = $('recordPath').value;
  state.settings = s;
  return s;
}

async function saveSettings() {
  collectSettings();
  renderPresets();
  renderOutputs();
  if (!demo) await api.setSettings(state.settings);
}

function renderOutputs() {
  $('maxSizeOut').textContent = `${$('maxSize').value}px`;
  $('bitRateOut').textContent = `${$('bitRate').value} Mbps`;
  $('maxFpsOut').textContent = `${$('maxFps').value} fps`;
}

function renderPresets() {
  const grid = $('presetGrid');
  grid.innerHTML = '';
  for (const preset of Object.values(state.presets)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset' + (state.settings.preset === preset.id ? ' selected' : '');
    btn.innerHTML = '<b></b><span></span>';
    btn.querySelector('b').textContent = preset.name;
    btn.querySelector('span').textContent = preset.hint;
    btn.addEventListener('click', () => {
      state.settings = { ...state.settings, ...preset.options, preset: preset.id };
      applySettings();
      saveSettings();
      log(`Preset: ${preset.name}`);
    });
    grid.appendChild(btn);
  }
}

/* ---------- session ---------- */
function setRunning(running) {
  state.running = running;
  document.body.classList.toggle('live', running);
  const bar = $('emuBar');
  if (bar) bar.setAttribute('aria-hidden', running ? 'false' : 'true');
  if (!running) { ownEngineStop(); closeDrawer(); }
  $('startBtn').classList.toggle('hidden', running);
  $('stopBtn').classList.toggle('hidden', !running);
  $('sessionTimer').classList.toggle('hidden', !running);
  if (running) {
    state.startedAt = Date.now();
    state.timerId = setInterval(() => {
      const sec = Math.floor((Date.now() - state.startedAt) / 1000);
      $('sessionTimer').textContent =
        `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    }, 500);
  } else {
    clearInterval(state.timerId);
  }
  updateStage();
}

async function startSession() {
  const device = selectedDevice();
  if (!device) return;
  const settings = collectSettings();
  if (settings.record && !settings.recordPath) { toast('Choose a recording file first', true); return; }
  if (demo) { setRunning(true); demoLiveCanvas(); log('Demo session started — in-app mirroring'); return; }
  const title = `Phonect — ${device.model || device.serial}`;
  log('Starting in-app mirroring inside the device frame…');
  const res = await api.startSession(device.serial, settings, title);
  if (res.ok) {
    setRunning(true);
    log(res.inApp
      ? `Mirroring ${device.model || device.serial} in-app — use the panel beside the phone.`
      : `Mirroring ${device.model || device.serial} in the bundled engine window (fallback).`);
    if (!res.inApp) toast('In-app mirroring unavailable — using bundled engine window', true);
  }
  else { toast(res.error || 'Could not start', true); log(res.error || 'Start failed'); }
}

/* ---------- actions ---------- */
function needDevice() {
  const device = selectedDevice();
  if (!device || device.state !== 'device') { toast('Select a connected phone first', true); return null; }
  return device;
}

async function act(label, fn) {
  const device = needDevice();
  if (!device) return;
  if (demo) { toast(`${label} (demo)`); log(label); return; }
  const res = await fn(device);
  if (res && res.canceled) return;
  if (res && res.ok) { toast(`${label} done`); log(`${label} done`); }
  else { toast((res && (res.error || res.message)) || `${label} failed`, true); log(`${label} failed: ${(res && (res.error || res.message)) || ''}`); }
  return res;
}


/* ---------- emulator tool bar ---------- */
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
  recents: '<rect x="5" y="5" width="14" height="14" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/>'
};

const emuState = { rotation: 0, wifi: true, airplane: false, bluetooth: true, batterySaver: false, muted: false };

async function runTool(label, action, value) {
  const device = needDevice();
  if (!device) return null;
  if (demo) { toast(`${label} (demo)`); log(label); return { ok: true }; }
  const res = await api.tool(device.serial, action, value);
  if (res.ok) { toast(label); log(label + (res.note ? ` — ${res.note}` : '')); }
  else { toast(res.error || `${label} failed`, true); log(`${label} failed: ${res.error || ''}`); }
  return res;
}

function openDrawer(html) {
  const drawer = $('emuDrawer');
  drawer.innerHTML = html;
  drawer.classList.remove('hidden');
  return drawer;
}
function closeDrawer() { $('emuDrawer').classList.add('hidden'); }

const EMU_TOOLS = [
  { id: 'rotate', icon: 'rotate', tip: 'Rotate screen', run: async (btn) => {
      emuState.rotation = (emuState.rotation + 1) % 4;
      btn.classList.toggle('on', emuState.rotation !== 0);
      await runTool(`Rotation ${emuState.rotation * 90}°`, 'rotate', emuState.rotation);
  } },
  { id: 'power', icon: 'power', tip: 'Power', run: () => act('Power', (d) => api.key(d.serial, 'power')) },
  'sep',
  { id: 'volUp', icon: 'volUp', tip: 'Volume up', run: () => runTool('Volume up', 'volumeUp') },
  { id: 'volDown', icon: 'volDown', tip: 'Volume down', run: () => runTool('Volume down', 'volumeDown') },
  { id: 'mute', icon: 'mute', tip: 'Mute', run: async (btn) => {
      emuState.muted = !emuState.muted; btn.classList.toggle('on', emuState.muted);
      await runTool(emuState.muted ? 'Muted' : 'Unmuted', 'mute');
  } },
  { id: 'brightness', icon: 'sun', tip: 'Brightness', run: () => {
      const drawer = openDrawer(`<h4>Brightness</h4>
        <input id="emuBright" type="range" min="1" max="100" value="60">
        <button class="secondary" id="emuBrightClose" type="button">Done</button>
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
        <button class="secondary" id="emuGpsSettings" type="button">Location settings</button>
        <button class="secondary" id="emuGpsClose" type="button">Close</button>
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
  { id: 'shot', icon: 'camera', tip: 'Screenshot', run: () => act('Screenshot', (d) => api.screenshot(d.serial)) },
  { id: 'record', icon: 'record', tip: 'Record session', run: async (btn) => {
      const on = !$('record').checked;
      $('record').checked = on; btn.classList.toggle('on', on); saveSettings();
      toast(on ? 'Recording on — starts with the session' : 'Recording off');
      log(`Record ${on ? 'on (applies to next session)' : 'off'}`);
  } },
  { id: 'fullscreen', icon: 'full', tip: 'Fullscreen window', run: async (btn) => {
      if (demo) { toast('Fullscreen (demo)'); return; }
      const res = await api.windowAction('fullscreen');
      btn.classList.toggle('on', Boolean(res.fullscreen));
  } },
  { id: 'pin', icon: 'pin', tip: 'Always on top', run: async (btn) => {
      $('alwaysOnTop').checked = !$('alwaysOnTop').checked;
      btn.classList.toggle('on', $('alwaysOnTop').checked); saveSettings();
      if (!demo) await api.windowAction('alwaysOnTop');
      toast(`Always on top ${$('alwaysOnTop').checked ? 'on' : 'off'}`);
  } },
  { id: 'quality', icon: 'quality', tip: 'Quality preset', run: () => {
      const order = ['performance', 'balanced', 'quality', 'gaming'];
      const next = order[(order.indexOf(state.settings.preset) + 1) % order.length] || 'balanced';
      const preset = state.presets[next];
      if (!preset) return;
      state.settings = { ...state.settings, ...preset.options, preset: next };
      applySettings(); saveSettings();
      toast(`Preset: ${preset.name} (applies to next session)`);
      log(`Preset: ${preset.name}`);
  } },
  'sep',
  { id: 'clip', icon: 'clip', tip: 'Send clipboard text', run: async () => {
      let text = '';
      try { text = await navigator.clipboard.readText(); } catch { /* clipboard blocked */ }
      if (!text) { toast('Clipboard is empty or blocked', true); return; }
      const device = needDevice(); if (!device) return;
      if (demo) { toast('Clipboard sent (demo)'); return; }
      const res = await api.sendText(device.serial, text);
      toast(res.ok ? 'Clipboard text typed on phone' : (res.error || 'Failed'), !res.ok);
  } },
  { id: 'folder', icon: 'folder', tip: 'Send files', run: () => act('Send files', (d) => api.pushFiles(d.serial)) },
  { id: 'apk', icon: 'apk', tip: 'Install APK', run: () => act('Install APK', (d) => api.installApk(d.serial)) },
  { id: 'keyboard', icon: 'keyboard', tip: 'Type text', run: () => {
      const drawer = openDrawer(`<h4>Type on phone</h4>
        <label>Text<input id="emuText" type="text" placeholder="Type on the phone…"></label>
        <button class="primary" id="emuTextSend" type="button">Type it</button>
        <button class="secondary" id="emuTextClose" type="button">Close</button>`);
      const input = drawer.querySelector('#emuText');
      input.focus();
      drawer.querySelector('#emuTextSend').addEventListener('click', () =>
        act('Send text', (d) => api.sendText(d.serial, input.value)));
      drawer.querySelector('#emuTextClose').addEventListener('click', closeDrawer);
  } },
  'sep',
  { id: 'back', icon: 'back', tip: 'Back', run: () => act('Back', (d) => api.key(d.serial, 'back')) },
  { id: 'home', icon: 'home', tip: 'Home', run: () => act('Home', (d) => api.key(d.serial, 'home')) },
  { id: 'recents', icon: 'recents', tip: 'Recents', run: () => act('Recents', (d) => api.key(d.serial, 'recents')) }
];

function renderEmuBar() {
  const bar = $('emuBar');
  bar.innerHTML = '';
  for (const tool of EMU_TOOLS) {
    if (tool === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'emu-sep';
      bar.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'emu-btn' + (tool.on ? ' on' : '');
    btn.dataset.tool = tool.id;
    btn.setAttribute('aria-label', tool.tip);
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[tool.icon]}</svg><span class="tip">${tool.tip}</span>`;
    btn.addEventListener('click', () => tool.run(btn));
    bar.appendChild(btn);
  }
}

function bind() {
  $('refreshBtn').addEventListener('click', () => refreshDevices());
  $('startBtn').addEventListener('click', startSession);
  $('stopBtn').addEventListener('click', async () => {
    if (!demo) await api.stopSession();
    setRunning(false);
    log('Session stopped');
  });

  document.querySelectorAll('.quickbar [data-key]').forEach((btn) => {
    btn.addEventListener('click', () => act(btn.textContent, (d) => api.key(d.serial, btn.dataset.key)));
  });
  $('shotBtn').addEventListener('click', () => act('Screenshot', (d) => api.screenshot(d.serial)));
  $('pushBtn').addEventListener('click', () => act('Send files', (d) => api.pushFiles(d.serial)));
  $('apkBtn').addEventListener('click', () => act('Install APK', (d) => api.installApk(d.serial)));

  $('wifiConnectBtn').addEventListener('click', async () => {
    const host = $('wifiHost').value.trim();
    const port = Number($('wifiPort').value);
    if (demo) { toast('Connected (demo)'); return; }
    log(`Connecting to ${host}:${port}…`);
    const res = await api.connectWifi(host, port);
    toast(res.ok ? 'Phone connected over Wi-Fi' : (res.error || res.message || 'Connection failed'), !res.ok);
    log(res.message || res.error || '');
    if (res.ok) refreshDevices(true);
  });

  $('pairBtn').addEventListener('click', async () => {
    const host = $('wifiHost').value.trim();
    const res = demo ? { ok: true, message: 'Paired (demo)' }
      : await api.pairWifi(host, Number($('pairPort').value), $('pairCode').value.trim());
    toast(res.ok ? 'Paired. Now tap Connect.' : (res.error || res.message || 'Pairing failed'), !res.ok);
    log(res.message || res.error || '');
  });

  $('tcpipBtn').addEventListener('click', async () => {
    const device = needDevice();
    if (!device) return;
    if (device.transport === 'wifi') { toast('This phone is already on Wi-Fi'); return; }
    const res = demo ? { ok: true } : await api.enableTcpip(device.serial, 5555);
    toast(res.ok
      ? 'Wi-Fi mode on. Unplug USB, enter the phone IP above and tap Connect.'
      : (res.error || res.message || 'Failed'), !res.ok);
  });

  $('disconnectBtn').addEventListener('click', async () => {
    const device = needDevice();
    if (!device) return;
    if (!demo) await api.disconnect(device.serial);
    toast('Disconnected');
    refreshDevices(true);
  });
  $('rebootBtn').addEventListener('click', () => act('Reboot', (d) => api.reboot(d.serial)));
  $('recoveryBtn').addEventListener('click', () => act('Reboot to recovery', (d) => api.reboot(d.serial, 'recovery')));
  $('bootloaderBtn').addEventListener('click', () => act('Reboot to bootloader', (d) => api.reboot(d.serial, 'bootloader')));

  $('sendTextBtn').addEventListener('click', () => act('Send text', (d) => api.sendText(d.serial, $('sendText').value)));
  $('sendUrlBtn').addEventListener('click', () => act('Open link', (d) => api.openUrl(d.serial, $('sendUrl').value)));

  for (const id of [...TOGGLES, ...SELECTS, ...SLIDERS]) {
    $(id).addEventListener('input', () => { state.settings.preset = 'custom'; saveSettings(); });
  }
  $('recordPickBtn').addEventListener('click', async () => {
    if (demo) { $('recordPath').value = 'phonect-session.mp4'; $('record').checked = true; saveSettings(); return; }
    const res = await api.pickRecordPath();
    if (res.ok) { $('recordPath').value = res.path; $('record').checked = true; saveSettings(); }
  });

  document.querySelectorAll('.tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
      for (const page of ['quality', 'tools', 'about']) {
        $(`tab-${page}`).classList.toggle('hidden', page !== tab.dataset.tab);
      }
    });
  });

  $('clearLogBtn').addEventListener('click', () => { $('log').textContent = ''; });
  $('githubBtn').addEventListener('click', () => api.openExternal('https://github.com/shahkam/phonect'));
  $('releasesBtn').addEventListener('click', () => api.openExternal('https://github.com/shahkam/phonect/releases'));
  $('issuesBtn').addEventListener('click', () => api.openExternal('https://github.com/shahkam/phonect/issues'));
  $('updateBtn').addEventListener('click', async () => {
    if (demo) { toast('Phonect 1.0.0 is the latest version'); return; }
    toast('Checking for updates…');
    const res = await api.checkUpdate();
    if (!res.ok) toast(`Update check failed: ${res.error}`, true);
    else if (res.updateAvailable) { toast(`Phonect ${res.latest} is available`); api.openExternal(res.url); }
    else toast(`Phonect ${res.current} is up to date`);
  });

  if (api.onSessionEvent) {
    api.onSessionEvent((event) => {
      if (event.type === 'log') log(event.line);
      if (event.type === 'status') { log(event.message); $('phoneStatus').textContent = event.message; }
      if (event.type === 'fallback') { toast(event.message, true); log(event.message); $('stageText').textContent = event.message; }
      if (event.type === 'error') { toast(event.message, true); log(event.message); setRunning(false); }
      if (event.type === 'closed') { log(`Session closed (code ${event.code})`); setRunning(false); ownEngineStop(); }
      if (event.type === 'own-hello') ownEngineHello(event);
      if (event.type === 'own-frame') ownEngineFrame(event);
    });
  }
}

function setupDemoChrome() {
  if (!demo) return;
  const chrome = $('chrome');
  chrome.classList.remove('hidden');
  chrome.classList.add(demo);
  if (demo === 'macos') {
    chrome.innerHTML = '<span class="dot dot-red"></span><span class="dot dot-yellow"></span><span class="dot dot-green"></span><span class="title title-mac">Phonect</span>';
  } else if (demo === 'windows') {
    chrome.innerHTML = '<span class="title">Phonect</span><span class="win-btns">— ▢ ✕</span>';
  } else {
    chrome.innerHTML = '<span class="title">Phonect</span><span class="win-btns">— ▢ ✕</span>';
  }
  $('wifiHost').value = '192.168.1.42';
}

async function init() {
  setupDemoChrome();
  const now = new Date();
  $('phoneClock').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  $('phoneDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  bind();
  renderFramePicker();
  renderEmuBar();

  if (demo) {
    state.presets = {
      balanced: { id: 'balanced', name: 'Balanced', hint: 'Smooth everyday mirroring', options: {} },
      quality: { id: 'quality', name: 'Quality', hint: 'Sharpest picture, more bandwidth', options: {} },
      performance: { id: 'performance', name: 'Performance', hint: 'Light on slow Wi-Fi and older PCs', options: {} },
      gaming: { id: 'gaming', name: 'Gaming', hint: 'Low latency, high frame rate', options: {} }
    };
    state.settings = {
      preset: 'balanced', maxSize: 1280, bitRate: 8, maxFps: 60, codec: 'h264',
      keyboard: 'sdk', mouse: 'sdk', audio: true, stayAwake: true, turnScreenOff: false,
      alwaysOnTop: false, fullscreen: false, showTouches: false, viewOnly: false,
      powerOffOnClose: false, disableScreensaver: true, record: false, recordPath: '', deviceFrame: params.get('frame') || 'aurora', frameFinish: params.get('finish') || 'graphite'
    };
    $('engineBadge').textContent = 'Engine ready';
    $('engineBadge').classList.add('ok');
    $('aboutVersion').textContent = '1.0.0';
    $('aboutPlatform').textContent = demo === 'macos' ? 'macOS' : demo === 'windows' ? 'Windows' : 'Linux';
    $('aboutEngine').textContent = 'Phonect engine · adb';
    applySettings();
    await refreshDevices();
    if (params.get('live')) { setRunning(true); demoLiveCanvas(); log('Demo live session — in-app mirroring'); }
    log('Phonect ready. 2 devices found.');
    log('Tip: pick a preset, then Start mirroring.');
    return;
  }

  const [{ settings, presets }, info, engine] = await Promise.all([
    api.getSettings(), api.appInfo(), api.engineStatus()
  ]);
  state.settings = settings;
  state.presets = presets;
  $('aboutVersion').textContent = info.version;
  $('aboutPlatform').textContent = `${info.platform} (${info.arch})`;
  const ready = engine.mirror.found && engine.adb.found;
  $('aboutEngine').textContent = ready
    ? `Phonect engine ${engine.mirror.version} · adb ${engine.adb.version}` : 'Not found';
  const badge = $('engineBadge');
  badge.textContent = ready ? `Engine ready · Phonect engine ${engine.mirror.version}` : 'Engine missing — reinstall Phonect';
  badge.classList.add(ready ? 'ok' : 'bad');
  applySettings();
  await refreshDevices(true);
  log(`Phonect ${info.version} ready on ${info.platform}.`);
  if (!ready) log('Mirroring engine not found. Reinstall Phonect, or reinstall Phonect.');
  setInterval(() => { if (!state.running) refreshDevices(true); }, 6000);
}

/* ---------- Phonect own engine (default in-app): WebCodecs canvas ---------- */
const own = { canvas: null, ctx: null, decoder: null, configured: false, width: 0, height: 0 };

function ownEngineCanvas() {
  if (own.canvas) return own.canvas;
  const screen = document.querySelector('.phone-screen');
  const canvas = document.createElement('canvas');
  canvas.id = 'ownCanvas';
  canvas.tabIndex = 0;
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000;z-index:5;touch-action:none;outline:none';
  screen.appendChild(canvas);
  own.canvas = canvas;
  own.ctx = canvas.getContext('2d');
  const pos = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
             y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  let down = false;
  canvas.addEventListener('pointerdown', (e) => { down = true; canvas.setPointerCapture(e.pointerId); canvas.focus();
    api.ownControl({ kind: 'touch', action: 0, pointerId: 0, ...pos(e), pressure: 1 }); });
  canvas.addEventListener('pointermove', (e) => { if (down)
    api.ownControl({ kind: 'touch', action: 2, pointerId: 0, ...pos(e), pressure: 1 }); });
  const up = (e) => { if (!down) return; down = false;
    api.ownControl({ kind: 'touch', action: 1, pointerId: 0, ...pos(e), pressure: 0 }); };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', (e) => { e.preventDefault();
    api.ownControl({ kind: 'scroll', ...pos(e), dx: -e.deltaX / 100, dy: -e.deltaY / 100 }); }, { passive: false });
  const KEYS = { Backspace: 67, Enter: 66, Escape: 4, Tab: 61, ArrowUp: 19, ArrowDown: 20,
    ArrowLeft: 21, ArrowRight: 22, Delete: 112, Home: 122, End: 123 };
  canvas.addEventListener('keydown', (e) => {
    if (KEYS[e.key]) { e.preventDefault();
      api.ownControl({ kind: 'key', keycode: KEYS[e.key], action: 0 });
      api.ownControl({ kind: 'key', keycode: KEYS[e.key], action: 1 });
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      api.ownControl({ kind: 'text', text: e.key });
    }
  });
  return canvas;
}

function ownEngineHello(event) {
  const canvas = ownEngineCanvas();
  own.width = event.width; own.height = event.height;
  canvas.width = event.width; canvas.height = event.height;
  own.configured = false;
  log(`Phonect engine stream ${event.width}x${event.height}`);
}

function ownEngineFrame(event) {
  if (!('VideoDecoder' in window)) { log('WebCodecs not available in this build'); return; }
  if (!own.decoder || own.decoder.state === 'closed') {
    own.decoder = new VideoDecoder({
      output: (frame) => { own.ctx.drawImage(frame, 0, 0, own.canvas.width, own.canvas.height); frame.close(); },
      error: (err) => log(`Decoder error: ${err.message}`)
    });
    own.configured = false;
  }
  if (!own.configured) {
    if (!event.keyframe || !event.description || !event.codec) return;
    own.decoder.configure({ codec: event.codec, codedWidth: own.width, codedHeight: own.height,
      description: event.description, optimizeForLatency: true });
    own.configured = true;
  }
  if (own.decoder.decodeQueueSize > 8 && !event.keyframe) return; // drop to stay live
  own.decoder.decode(new EncodedVideoChunk({
    type: event.keyframe ? 'key' : 'delta',
    timestamp: Number(event.ptsMicros) || performance.now() * 1000,
    data: event.data
  }));
}

// Demo only: paint a fake phone screen into the same canvas the real
// stream uses, so screenshots show the true in-app layout.
function demoLiveCanvas() {
  const canvas = ownEngineCanvas();
  canvas.width = 540; canvas.height = 1170;
  const c = own.ctx;
  const g = c.createLinearGradient(0, 0, 540, 1170);
  g.addColorStop(0, '#1d4a3a'); g.addColorStop(.55, '#0e2a22'); g.addColorStop(1, '#243312');
  c.fillStyle = g; c.fillRect(0, 0, 540, 1170);
  c.fillStyle = '#eef3ec'; c.font = '800 92px system-ui'; c.textAlign = 'center';
  c.fillText($('phoneClock').textContent, 270, 240);
  c.font = '600 34px system-ui'; c.fillStyle = '#57d9c5';
  c.fillText($('phoneDate').textContent, 270, 300);
  const colors = ['#c8f169', '#57d9c5', '#ffb86b', '#ff7a6b', '#8ec5ff', '#d3a6ff', '#f2f2f2', '#ffd166'];
  for (let i = 0; i < 16; i++) {
    const x = 52 + (i % 4) * 118; const y = 430 + Math.floor(i / 4) * 138;
    c.fillStyle = colors[i % colors.length];
    c.beginPath(); c.roundRect(x, y, 84, 84, 22); c.fill();
  }
  c.fillStyle = 'rgba(0,0,0,.45)';
  c.beginPath(); c.roundRect(36, 1030, 468, 104, 34); c.fill();
  for (let i = 0; i < 4; i++) {
    c.fillStyle = colors[(i + 2) % colors.length];
    c.beginPath(); c.roundRect(66 + i * 118, 1042, 80, 80, 22); c.fill();
  }
}

function ownEngineStop() {
  if (own.decoder && own.decoder.state !== 'closed') own.decoder.close();
  own.decoder = null; own.configured = false;
  if (own.canvas) { own.canvas.remove(); own.canvas = null; own.ctx = null; }
}

init();
