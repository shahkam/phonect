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
  if (demo) { setRunning(true); log('Demo session started'); return; }
  const title = `Phonect — ${device.model || device.serial}`;
  const res = await api.startSession(device.serial, settings, title);
  if (res.ok) { setRunning(true); log(`Mirroring ${device.model || device.serial}…`); }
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
      if (event.type === 'error') { toast(event.message, true); log(event.message); setRunning(false); }
      if (event.type === 'closed') { log(`Session closed (code ${event.code})`); setRunning(false); }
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
      powerOffOnClose: false, disableScreensaver: true, record: false, recordPath: ''
    };
    $('engineBadge').textContent = 'Engine ready';
    $('engineBadge').classList.add('ok');
    $('aboutVersion').textContent = '1.0.0';
    $('aboutPlatform').textContent = demo === 'macos' ? 'macOS' : demo === 'windows' ? 'Windows' : 'Linux';
    $('aboutEngine').textContent = 'scrcpy · adb';
    applySettings();
    await refreshDevices();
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
  const ready = engine.scrcpy.found && engine.adb.found;
  $('aboutEngine').textContent = ready
    ? `scrcpy ${engine.scrcpy.version} · adb ${engine.adb.version}` : 'Not found';
  const badge = $('engineBadge');
  badge.textContent = ready ? `Engine ready · scrcpy ${engine.scrcpy.version}` : 'Engine missing — reinstall Phonect';
  badge.classList.add(ready ? 'ok' : 'bad');
  applySettings();
  await refreshDevices(true);
  log(`Phonect ${info.version} ready on ${info.platform}.`);
  if (!ready) log('Mirroring engine not found. Reinstall Phonect, or install scrcpy + adb and add them to PATH.');
  setInterval(() => { if (!state.running) refreshDevices(true); }, 6000);
}

init();
