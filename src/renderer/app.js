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
  settings: { preset: 'balanced', deviceFrame: 'aurora', frameFinish: 'graphite' },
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

/* ---------- Download progress: top bar + dialog ---------- */
const progressUi = {
  activeId: null, dialogHidden: false, dialogOpenFor: null,
  openTimer: null, finishTimer: null, bannerClosedFor: null
};
function fmtBytes(n) {
  if (n == null || !Number.isFinite(n)) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB'];
  let v = n / 1024; let u = units[0];
  for (let i = 1; i < units.length && v >= 1024; i += 1) { v /= 1024; u = units[i]; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${u}`;
}
function fmtEta(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${Math.max(1, Math.round(sec))}s left`;
  return `${Math.floor(sec / 60)}m ${String(Math.round(sec % 60)).padStart(2, '0')}s left`;
}
// Never show a shell/npm command in the update UI.
function cleanDetail(text) {
  return String(text || '').replace(/npm\s+install[^\n]*/gi, '').trim();
}
function renderProgress(ev) {
  const bar = $('topProgress'); const fill = $('topProgressFill');
  const overlay = $('progressOverlay');
  if (ev.state === 'done' || ev.state === 'error' || ev.state === 'canceled') {
    if (ev.id !== progressUi.activeId) return; // stale finish for an old op
    clearTimeout(progressUi.openTimer); progressUi.openTimer = null;
    if (ev.state === 'done') {
      fill.classList.remove('indeterminate'); fill.style.width = '100%';
      $('progressFill').classList.remove('indeterminate');
      $('progressFill').style.width = '100%';
      $('progressPercent').textContent = '100%';
      if (ev.kind === 'update' || ev.kind === 'update-install') {
        $('updateBannerFill').classList.remove('indeterminate');
        $('updateBannerFill').style.width = '100%';
      }
    }
    if (ev.detail) log(cleanDetail(ev.detail));
    const finishedId = ev.id;
    clearTimeout(progressUi.finishTimer);
    progressUi.finishTimer = setTimeout(() => {
      // A newer operation may have started meanwhile; its dialog /
      // bar must not be hidden by this op's finish timer (that was
      // the appear/disappear flicker).
      if (progressUi.activeId !== finishedId) return;
      bar.classList.add('hidden'); overlay.classList.add('hidden');
      progressUi.activeId = null; progressUi.dialogOpenFor = null;
      progressUi.dialogHidden = false;
    }, ev.state === 'done' ? 650 : 250);
    return;
  }
  const isNewOp = ev.id !== progressUi.activeId;
  if (isNewOp) {
    // New operation: cancel pending hide, reset per-op UI state,
    // and open the dialog ONCE — after a short delay so quick ops
    // (device scan, update check) never flash it. It then stays
    // open, updating in place, until Hide or completion.
    clearTimeout(progressUi.finishTimer); progressUi.finishTimer = null;
    clearTimeout(progressUi.openTimer);
    progressUi.activeId = ev.id;
    progressUi.dialogHidden = false;
    progressUi.dialogOpenFor = null;
    if (ev.kind !== 'update') {
      const opId = ev.id;
      progressUi.openTimer = setTimeout(() => {
        if (progressUi.activeId === opId && !progressUi.dialogHidden) {
          overlay.classList.remove('hidden');
          progressUi.dialogOpenFor = opId;
        }
      }, 500);
    }
  }
  if (bar.classList.contains('hidden')) bar.classList.remove('hidden');
  if (ev.kind === 'update' || ev.kind === 'update-install') {
    const banner = $('updateBanner');
    // Respect the user's ✕ for this operation: progress events
    // must not keep resurrecting a closed banner.
    if (progressUi.bannerClosedFor !== ev.id && banner.classList.contains('hidden')) {
      banner.classList.remove('hidden');
    }
    $('updateBannerTitle').textContent = cleanDetail(ev.title) || 'Checking for updates';
    $('updateBannerDetail').textContent = cleanDetail(ev.detail);
    const bf = $('updateBannerFill');
    bf.classList.toggle('indeterminate', ev.percent == null);
    bf.style.width = ev.percent == null ? '' : `${ev.percent}%`;
  }
  $('progressTitle').textContent = cleanDetail(ev.title) || 'Working…';
  $('progressDetail').textContent = cleanDetail(ev.detail);
  const indeterminate = ev.percent == null;
  for (const el of [fill, $('progressFill')]) {
    el.classList.toggle('indeterminate', indeterminate);
    el.style.width = indeterminate ? '' : `${Math.max(0, Math.min(100, ev.percent)).toFixed(1)}%`;
  }
  $('progressPercent').textContent = indeterminate ? '…' : `${Math.floor(ev.percent)}%`;
  $('progressBytes').textContent = ev.total
    ? `${fmtBytes(ev.received)} / ${fmtBytes(ev.total)}`
    : (ev.received ? fmtBytes(ev.received) : '—');
  $('progressSpeed').textContent = ev.speedBps ? `${fmtBytes(ev.speedBps)}/s` : '—';
  $('progressEta').textContent = fmtEta(ev.etaSec);
  $('progressCancelBtn').disabled = !ev.cancellable;
}

let toastId = null;
let lastToast = { message: '', at: 0 };
function toast(message, isError = false) {
  const now = Date.now();
  if (message === lastToast.message && now - lastToast.at < 5000) return;
  lastToast = { message, at: now };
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
  if (!running) ownEngineStop();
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
  if (demo) { setRunning(true); demoLiveCanvas(); if (api.openPanel) api.openPanel(device.serial, demo); log('Demo session started — emulator panel opened beside the window'); return; }
  const title = `Phonect — ${device.model || device.serial}`;
  log('Starting in-app mirroring inside the device frame…');
  const res = await api.startSession(device.serial, settings, title);
  if (res.ok) {
    setRunning(true);
    log(`Mirroring ${device.model || device.serial} with the Phonect engine — emulator panel opened beside the window.`);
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


function bind() {
  $('refreshBtn').addEventListener('click', () => refreshDevices());
  $('startBtn').addEventListener('click', startSession);
  $('stopBtn').addEventListener('click', async () => {
    if (!demo) await api.stopSession();
    else if (api.closePanel) await api.closePanel();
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
  async function runInAppUpdate(latest) {
    progressUi.bannerClosedFor = null;
    $('updateBanner').classList.remove('hidden');
    const act = $('updateBannerAction');
    act.disabled = true;
    act.textContent = 'Updating…';
    $('updateBannerTitle').textContent = `Updating to Phonect ${latest}`;
    $('updateBannerDetail').textContent = 'Contacting npm registry…';
    log(`Updating Phonect to ${latest}…`);
    let res;
    try { res = await api.installUpdate(latest); }
    catch (e) { res = { ok: false, error: e.message }; }
    if (res.ok) {
      $('updateBannerTitle').textContent = `Phonect ${latest} installed`;
      $('updateBannerDetail').textContent = 'Restart Phonect to finish the update.';
      log(`Phonect ${latest} installed. Restart to finish.`);
      toast(`Phonect ${latest} installed — restart to finish`);
      act.textContent = 'Restart Phonect';
      act.disabled = false;
      act.classList.remove('hidden');
      act.onclick = () => api.restartApp();
    } else if (res.packaged) {
      $('updateBannerTitle').textContent = 'Download the new version';
      $('updateBannerDetail').textContent = res.error;
      act.textContent = 'Open Releases';
      act.disabled = false;
      act.onclick = () => api.openExternal(res.url);
    } else {
      $('updateBannerTitle').textContent = res.canceled ? 'Update canceled' : 'Update failed';
      $('updateBannerDetail').textContent = res.error || 'Update failed. Details are in the log.';
      if (res.output) for (const line of res.output.split('\n').slice(-12)) if (line.trim()) log(line.trim());
      log(res.error || 'Update failed.');
      act.textContent = 'Retry update';
      act.disabled = false;
      act.classList.remove('hidden');
      act.onclick = () => runInAppUpdate(latest);
    }
  }
  $('updateBannerClose').addEventListener('click', () => { progressUi.bannerClosedFor = progressUi.activeId; $('updateBanner').classList.add('hidden'); });
  $('updateBtn').addEventListener('click', async () => {
    progressUi.bannerClosedFor = null;
    const banner = $('updateBanner');
    banner.classList.remove('hidden');
    $('updateBannerTitle').textContent = 'Checking for updates';
    $('updateBannerDetail').textContent = 'Contacting npm and GitHub…';
    $('updateBannerAction').classList.add('hidden');
    if (demo) { $('updateBannerTitle').textContent = 'Phonect is up to date'; $('updateBannerDetail').textContent = ''; return; }
    const res = await api.checkUpdate();
    if (!res.ok) { $('updateBannerTitle').textContent = 'Update check failed'; $('updateBannerDetail').textContent = res.error; }
    else if (res.updateAvailable) {
      $('updateBannerTitle').textContent = `Phonect ${res.latest} is available`;
      $('updateBannerDetail').textContent = 'Click Update — Phonect installs it for you, no terminal needed.';
      const act = $('updateBannerAction');
      act.textContent = 'Update';
      act.disabled = false;
      act.classList.remove('hidden');
      act.onclick = () => runInAppUpdate(res.latest);
    } else { $('updateBannerTitle').textContent = `Phonect ${res.current} is up to date`; $('updateBannerDetail').textContent = ''; }
  });

  $('progressCancelBtn').addEventListener('click', async () => {
    $('progressCancelBtn').disabled = true;
    if (api.cancelProgress) await api.cancelProgress();
  });
  $('progressHideBtn').addEventListener('click', () => {
    progressUi.dialogHidden = true;
    $('progressOverlay').classList.add('hidden');
  });
  $('topProgress').addEventListener('click', () => {
    progressUi.dialogHidden = false;
    if (progressUi.activeId != null) $('progressOverlay').classList.remove('hidden');
  });
  if (api.onProgress) api.onProgress(renderProgress);
  if (params.get('progress') === 'update') {
    renderProgress({ id: 2, kind: 'update', closable: true, state: 'progress', title: 'Checking for updates', detail: 'Contacting npm and GitHub…', percent: null, cancellable: false });
  }
  if (params.get('progress') === 'update-install') {
    $('updateBannerAction').textContent = 'Updating…';
    $('updateBannerAction').disabled = true;
    $('updateBannerAction').classList.remove('hidden');
    renderProgress({ id: 3, kind: 'update-install', closable: true, state: 'progress',
      title: 'Updating to Phonect 1.2.4', detail: 'Downloading the new version…',
      percent: 45, cancellable: true });
  }
  if (params.get('progress') === 'demo') {
    renderProgress({ id: 1, state: 'progress', title: 'Sending files to phone',
      detail: 'video.mp4', received: 7.7 * 1048576, total: 12.4 * 1048576,
      percent: 62, speedBps: 2.3 * 1048576, etaSec: 2, cancellable: true });
  }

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

function hideSplash() {
  const splash = $('splash');
  if (!splash) return;
  splash.classList.add('done');
  setTimeout(() => splash.remove(), 300);
}
// Small top bar (no dialog) while background start-up checks run.
function startupProgress(on) {
  const bar = $('topProgress'); const fill = $('topProgressFill');
  if (!bar || progressUi.activeId) return;
  bar.classList.toggle('hidden', !on);
  fill.classList.toggle('indeterminate', on);
  if (!on) fill.style.width = '0%';
}

async function init() {
  setupDemoChrome();
  const now = new Date();
  $('phoneClock').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  $('phoneDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  bind();
  renderFramePicker();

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
    hideSplash();
    await refreshDevices();
    if (params.get('live')) { setRunning(true); demoLiveCanvas(); log('Demo live session — in-app mirroring'); }
    log('Phonect ready. 2 devices found.');
    log('Tip: pick a preset, then Start mirroring.');
    return;
  }

  // Window + splash are already visible. Everything below (settings,
  // adb presence, device scan) runs async after first paint with the
  // small top progress bar — nothing blocks opening. No download of
  // any kind happens at launch; the engine ships in the package.
  hideSplash();
  startupProgress(true);
  let settings; let presets; let info; let engine;
  try {
    [{ settings, presets }, info, engine] = await Promise.all([
      api.getSettings(), api.appInfo(), api.engineStatus()
    ]);
  } finally {
    startupProgress(false);
  }
  state.settings = settings;
  state.presets = presets;
  $('aboutVersion').textContent = info.version;
  $('aboutPlatform').textContent = `${info.platform} (${info.arch})`;
  const ready = engine.adb.found;
  $('aboutEngine').textContent = ready
    ? `Phonect proprietary engine · adb ${engine.adb.version}` : 'adb not found';
  const badge = $('engineBadge');
  badge.textContent = ready ? 'Phonect engine ready' : 'adb not found — install Platform-Tools';
  badge.classList.add(ready ? 'ok' : 'bad');
  applySettings();
  await refreshDevices(true);
  log(`Phonect ${info.version} ready on ${info.platform}.`);
  if (!ready) log(engine.guidance || 'adb not found. Install Android SDK Platform-Tools.');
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
