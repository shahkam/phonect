'use strict';

const PROCESS_START = Date.now(); // cold-start budget clock

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, screen, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Engine } = require('./engine');
const { OwnEngineSession, ownEngineEnabled } = require('./own-engine');
const { DEFAULT_OPTIONS, PRESETS } = require('../core/presets');
const { normalizeOptions } = require('../core/args');
const { isUpdateAvailable, pickLatest } = require('../core/version');
const { decideStage, stageSwitches } = require('../core/launch');
const { dockBounds, panelVisibility, PANEL_WIDTH, PANEL_DRAWER_WIDTH } = require('../core/panel');
const { emulatorContentSize, frameRatio } = require('../core/emulator-size');
const { progressSnapshot } = require('../core/progress');
const { ensureServerJar } = require('../core/server-jar');
const { runSelfUpdate, friendlyUpdateError } = require('../core/self-update');
const { ClipboardSyncGuard, recordingFilename, formatDuration } = require('../core/recording');

const REPO = 'shahkam/phonect';
let win = null;
let engine = null;
let ownEngine = null;
let panelWin = null;
let panelDrawerOpen = false;
let panelHideTimer = null;
let emuWin = null;
let emuSerial = null;
let emuFrame = 'aurora';
let pendingEmuSize = null; // frame size deferred while fullscreen/maximized/minimized
let emuSizeSeq = 0; // supersedes stale resize retries
let stoppingSession = false;
const clipboardGuard = new ClipboardSyncGuard();
let clipboardTimer = null;
let recording = null; // {path, stream, startedAt, bytes, mime, op}

// --- Start-up log + Linux crash self-heal (see src/core/launch.js) ---
// Every launch appends to <userData>/logs/phonect.log so a failed start
// leaves evidence behind instead of a silent core dump.
const logDir = path.join(app.getPath('userData'), 'logs');
const logFile = path.join(logDir, 'phonect.log');
const markerFile = path.join(app.getPath('userData'), 'launch-marker.json');

let logReady = false;
function logLine(message) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  try {
    if (!logReady) {
      fs.mkdirSync(logDir, { recursive: true });
      try {
        if (fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, `${logFile}.old`);
      } catch { /* no log yet */ }
      logReady = true;
    }
    fs.appendFile(logFile, `${line}\n`, () => {}); // async: never block start-up
  } catch { /* logging must never break start-up */ }
}

function readMarker() {
  try { return JSON.parse(fs.readFileSync(markerFile, 'utf8')); } catch { return null; }
}

function writeMarker(stage, clean) {
  try {
    fs.mkdirSync(path.dirname(markerFile), { recursive: true });
    fs.writeFileSync(markerFile, JSON.stringify({ stage, clean, at: new Date().toISOString() }));
  } catch { /* best effort */ }
}

const launchStage = decideStage({
  platform: process.platform,
  argv: process.argv.slice(1),
  marker: readMarker(),
  env: process.env
});
for (const sw of stageSwitches(launchStage)) app.commandLine.appendSwitch(sw);
if (launchStage >= 2) app.disableHardwareAcceleration();
writeMarker(launchStage, false);
logLine(`start version=${app.getVersion()} platform=${process.platform} arch=${process.arch} ` +
  `electron=${process.versions.electron} stage=${launchStage} argv=${process.argv.slice(1).join(' ')}`);
if (launchStage > 0) {
  logLine('previous launch did not reach a window; running with fallback switches ' +
    `(${stageSwitches(launchStage).join(', ')}). Log file: ${logFile}`);
}

process.on('uncaughtException', (err) => logLine(`uncaughtException: ${err.stack || err}`));
process.on('unhandledRejection', (err) => logLine(`unhandledRejection: ${(err && err.stack) || err}`));
app.on('child-process-gone', (_e, details) =>
  logLine(`child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}`));

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function readSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    return normalizeOptions({ ...DEFAULT_OPTIONS, ...raw });
  } catch {
    return { ...DEFAULT_OPTIONS };
  }
}

function writeSettings(settings) {
  const merged = normalizeOptions({ ...DEFAULT_OPTIONS, ...(settings || {}) });
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(merged, null, 2));
  return merged;
}

function createWindow() {
  const demo = process.env.PHONECT_DEMO || '';
  const shotPath = process.env.PHONECT_SHOT || '';
  win = new BrowserWindow({
    width: shotPath ? 1440 : 1440,
    height: shotPath ? 880 : 880,
    minWidth: 1080,
    minHeight: 680,
    // Show immediately: the splash/background paints at once, all
    // checks run async after first paint. Never gate visibility on
    // renderer load, downloads or device checks.
    show: !shotPath,
    backgroundColor: '#0c0f0e',
    title: 'Phonect',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      offscreen: Boolean(shotPath)
    }
  });
  if (shotPath) {
    win.webContents.once('did-finish-load', () => {
      if (process.env.PHONECT_LIVE) { openEmulator('R5CX41ABCDE', readSettings(), demo || 'linux'); openPanel('R5CX41ABCDE', demo || 'linux'); }
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(shotPath), { recursive: true });
          fs.writeFileSync(shotPath, image.toPNG());
          console.log(`screenshot: ${shotPath}`);
          if (emuWin && !emuWin.isDestroyed()) {
            const emuImage = await emuWin.webContents.capturePage();
            const emuPath = shotPath.replace(/\.png$/, '-emulator.png');
            fs.writeFileSync(emuPath, emuImage.toPNG());
            console.log(`screenshot: ${emuPath} bounds=${JSON.stringify(emuWin.getBounds())}`);
          }
          if (panelWin && !panelWin.isDestroyed()) {
            const panelImage = await panelWin.webContents.capturePage();
            const panelPath = shotPath.replace(/\.png$/, '-panel.png');
            fs.writeFileSync(panelPath, panelImage.toPNG());
            console.log(`screenshot: ${panelPath} bounds=${JSON.stringify(panelWin.getBounds())} main=${JSON.stringify(win.getBounds())}`);
          }
        } catch (err) {
          console.error(`screenshot failed: ${err.message}`);
          process.exitCode = 1;
        }
        app.quit();
      }, 1400);
    });
  }
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
    query: demo ? { demo, ...(process.env.PHONECT_FRAME ? { frame: process.env.PHONECT_FRAME } : {}),
      ...(process.env.PHONECT_LIVE ? { live: '1' } : {}),
      ...(process.env.PHONECT_PROGRESS_DEMO ? { progress: process.env.PHONECT_PROGRESS_DEMO } : {}) } : {}
  });
  win.webContents.on('render-process-gone', (_e, details) =>
    logLine(`render-process-gone reason=${details.reason} exitCode=${details.exitCode}`));
  if (!shotPath) {
    win.once('ready-to-show', () => {
      // Window reached: this launch is healthy, reset the fallback stage.
      writeMarker(0, true);
      const ms = Date.now() - PROCESS_START;
      logLine(`window shown in ${ms}ms`);
      if (!win.isVisible()) win.show();
      if (process.env.PHONECT_STARTUP_PROBE) {
        console.log(`PHONECT_WINDOW_VISIBLE_MS=${ms}`);
        setTimeout(() => app.quit(), 50);
      }
    });
  }
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Focusing the main window means the emulator is no longer the
  // active surface, so the panel must not float over it.
  win.on('focus', syncPanelVisibility);
  win.on('blur', syncPanelVisibility);
  win.on('closed', () => { closeEmulator(); closePanel(); win = null; });
}


/* ---------- Emulator panel window ----------
   The emulator tools live in their own frameless window docked
   beside the mirroring surface — never on the main page. It opens
   when a session starts, follows the emulator window when it
   moves/resizes, closes when the session stops, and is visible /
   always-on-top only while the emulator (or panel) is focused —
   see syncPanelVisibility. */
function panelBounds() {
  const width = panelDrawerOpen ? PANEL_DRAWER_WIDTH : PANEL_WIDTH;
  const anchor = (emuWin && !emuWin.isDestroyed()) ? emuWin : win;
  if (!anchor || anchor.isDestroyed()) {
    const area = screen.getPrimaryDisplay().workArea;
    return dockBounds({ x: area.x, y: area.y, width: 0, height: area.height }, area, width, 720);
  }
  const bounds = anchor.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  return dockBounds(bounds, area, width, Math.min(bounds.height, 920));
}

function positionPanel() {
  if (!panelWin || panelWin.isDestroyed()) return;
  const b = panelBounds();
  panelWin.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
}

/* The panel floats above other windows ONLY while the emulator (or
   the panel itself) is active. When the user switches to the main
   window or another app, or minimizes the emulator, the panel hides
   instead of staying on top; it re-docks and returns when the
   emulator is focused/restored. Hiding is debounced briefly because
   clicking a panel tool blurs the emulator before the panel's own
   focus event arrives — hiding instantly would eat that click.
   The panel is always shown with showInactive() so it never steals
   keyboard focus from the emulator. */
function currentPanelVisibility() {
  const emuAlive = Boolean(emuWin && !emuWin.isDestroyed());
  return panelVisibility({
    emuFocused: emuAlive && emuWin.isFocused(),
    panelFocused: Boolean(panelWin && !panelWin.isDestroyed() && panelWin.isFocused()),
    mainFocused: Boolean(win && !win.isDestroyed() && win.isFocused()),
    emuMinimized: emuAlive && emuWin.isMinimized(),
    emuVisible: emuAlive && emuWin.isVisible()
  });
}

function syncPanelVisibility() {
  if (!panelWin || panelWin.isDestroyed()) return;
  const state = currentPanelVisibility();
  // Screenshot runs capture the panel offscreen; keep it visible.
  const visible = state.visible || Boolean(process.env.PHONECT_SHOT);
  if (visible) {
    if (panelHideTimer) { clearTimeout(panelHideTimer); panelHideTimer = null; }
    positionPanel();
    panelWin.setAlwaysOnTop(true, 'floating');
    if (!panelWin.isVisible()) panelWin.showInactive();
    return;
  }
  if (panelHideTimer) return;
  panelHideTimer = setTimeout(() => {
    panelHideTimer = null;
    if (!panelWin || panelWin.isDestroyed()) return;
    // Re-check live focus: focus may have landed on the panel or
    // back on the emulator during the debounce window.
    const now = currentPanelVisibility();
    if (now.visible) { syncPanelVisibility(); return; }
    panelWin.setAlwaysOnTop(false);
    if (panelWin.isVisible()) panelWin.hide();
  }, 120);
}

function openPanel(serial, demo) {
  if (panelWin && !panelWin.isDestroyed()) { positionPanel(); syncPanelVisibility(); return { ok: true }; }
  panelDrawerOpen = false;
  const b = panelBounds();
  panelWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    frame: false, resizable: false, movable: true, minimizable: false,
    maximizable: false, fullscreenable: false, skipTaskbar: true,
    alwaysOnTop: false, show: false, transparent: true,
    backgroundColor: '#00000000', title: 'Phonect tools',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      offscreen: Boolean(process.env.PHONECT_SHOT)
    }
  });
  panelWin.loadFile(path.join(__dirname, '..', 'renderer', 'panel.html'), {
    query: { serial: serial || '', ...(demo ? { demo } : {}),
      ...(process.env.PHONECT_PANEL_DRAWER ? { drawer: process.env.PHONECT_PANEL_DRAWER } : {}) }
  });
  panelWin.once('ready-to-show', () => { positionPanel(); syncPanelVisibility(); });
  panelWin.on('focus', syncPanelVisibility);
  panelWin.on('blur', syncPanelVisibility);
  panelWin.on('closed', () => {
    if (panelHideTimer) { clearTimeout(panelHideTimer); panelHideTimer = null; }
    panelWin = null; panelDrawerOpen = false;
  });
  logLine('emulator panel window opened beside emulator window');
  return { ok: true };
}

function closePanel() {
  if (panelHideTimer) { clearTimeout(panelHideTimer); panelHideTimer = null; }
  if (panelWin && !panelWin.isDestroyed()) panelWin.close();
  panelWin = null; panelDrawerOpen = false;
  return { ok: true };
}

/* ---------- Emulator window ----------
   Mirroring video lives ONLY in this separate window (device frame +
   canvas); the main window shows status/controls, never video. The
   panel docks beside this window and follows it. Closing this window
   stops the session. */
function openEmulator(serial, settings, demo) {
  if (emuWin && !emuWin.isDestroyed()) {
    const cur = normalizeOptions({ ...readSettings(), ...(settings || {}) });
    emuWin.webContents.send('emulator:frame', { frame: cur.deviceFrame, finish: cur.frameFinish });
    resizeEmulatorForFrame(cur.deviceFrame);
    emuWin.show(); emuWin.focus(); return Promise.resolve({ ok: true });
  }
  emuSerial = serial || null;
  const area = screen.getPrimaryDisplay().workArea;
  const startFrame = normalizeOptions({ ...readSettings(), ...(settings || {}) }).deviceFrame;
  emuFrame = startFrame;
  // Size the window FROM the frame model (content size, so the OS
  // title bar cannot eat the bezel): full frame visible on open,
  // no manual enlarging needed.
  const { width, height } = emulatorContentSize({ frame: startFrame, workArea: area });
  emuWin = new BrowserWindow({
    width, height, useContentSize: true, minWidth: 260, minHeight: 420,
    show: false, backgroundColor: '#0c0f0e',
    title: 'Phonect emulator', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      offscreen: Boolean(process.env.PHONECT_SHOT)
    }
  });
  emuWin.setAspectRatio(width / height);
  const s = normalizeOptions({ ...readSettings(), ...(settings || {}),
    ...(demo && process.env.PHONECT_FRAME ? { deviceFrame: process.env.PHONECT_FRAME } : {}),
    ...(demo && process.env.PHONECT_FINISH ? { frameFinish: process.env.PHONECT_FINISH } : {}) });
  const loaded = new Promise((resolve) => emuWin.webContents.once('did-finish-load', resolve));
  emuWin.loadFile(path.join(__dirname, '..', 'renderer', 'emulator.html'), {
    query: { frame: s.deviceFrame || 'aurora', finish: s.frameFinish || 'graphite',
      ...(demo ? { demo } : {}) }
  });
  emuWin.once('ready-to-show', () => {
    if (!emuWin || emuWin.isDestroyed()) return;
    emuWin.show();
    // Re-lock the aspect with the real title-bar size excluded, so
    // the lock describes the CONTENT (frame) ratio on Windows/macOS.
    const b = emuWin.getBounds();
    const [cw, ch] = emuWin.getContentSize();
    if (cw && ch) emuWin.setAspectRatio(cw / ch, { width: b.width - cw, height: b.height - ch });
  });
  emuWin.on('move', positionPanel);
  emuWin.on('resize', positionPanel);
  // A frame picked while fullscreen/maximized/minimized must land
  // the moment the window is windowed again — never "only fullscreen
  // shows the frame". Also heal a windowed aspect that a window
  // manager refused to resize earlier.
  emuWin.on('leave-full-screen', reapplyEmulatorFrameSize);
  emuWin.on('unmaximize', reapplyEmulatorFrameSize);
  emuWin.on('restore', reapplyEmulatorFrameSize);
  // Panel follows emulator focus: shown/docked while active,
  // hidden when the emulator loses focus or is minimized.
  emuWin.on('focus', syncPanelVisibility);
  emuWin.on('blur', syncPanelVisibility);
  emuWin.on('minimize', syncPanelVisibility);
  emuWin.on('restore', syncPanelVisibility);
  emuWin.on('show', syncPanelVisibility);
  emuWin.on('hide', syncPanelVisibility);
  emuWin.on('closed', () => {
    emuWin = null; emuSerial = null;
    closePanel();
    if (!stoppingSession && ownEngine && ownEngine.info().running) {
      stoppingSession = true;
      ownEngine.stop().catch(() => {}).finally(() => { stoppingSession = false; });
      if (win && !win.isDestroyed()) win.webContents.send('session:event', { type: 'closed', code: 0 });
    }
  });
  logLine('emulator window opened (separate from main window)');
  return loaded.then(() => ({ ok: true }));
}

function closeEmulator() {
  pendingEmuSize = null; emuSizeSeq++;
  if (emuWin && !emuWin.isDestroyed()) emuWin.close();
  emuWin = null; emuSerial = null;
  return { ok: true };
}

function applyEmulatorSize(size, attempt = 0, seq = ++emuSizeSeq) {
  if (!emuWin || emuWin.isDestroyed() || !size) return;
  // Electron silently ignores resizes of fullscreen/maximized/
  // minimized windows, which left a newly picked frame unapplied
  // in windowed mode. Defer it; reapplyEmulatorFrameSize lands it
  // as soon as the window is windowed again.
  if (emuWin.isFullScreen() || emuWin.isMaximized() || emuWin.isMinimized()) {
    pendingEmuSize = size;
    return;
  }
  pendingEmuSize = null;
  const area = screen.getDisplayMatching(emuWin.getBounds()).workArea;
  const b = emuWin.getBounds();
  const [cw, ch] = emuWin.getContentSize();
  // Title bar / window frame: excluded from the content (frame)
  // size and from the aspect lock, or Windows enforces the ratio
  // on the whole window and the frame inside comes out wrong.
  const extraW = Math.max(0, b.width - cw);
  const extraH = Math.max(0, b.height - ch);
  const width = size.width + extraW;
  const height = size.height + extraH;
  const x = Math.max(area.x, Math.min(b.x, area.x + area.width - width));
  const y = Math.max(area.y, Math.min(b.y, area.y + area.height - height));
  // Clear the aspect lock first: some window managers refuse a
  // programmatic resize that violates the locked aspect, which left
  // the frame change unapplied until the user went fullscreen.
  // Size+position go in ONE setBounds call (separate setContentSize
  // then setPosition calls get coalesced/clamped on Windows).
  emuWin.setAspectRatio(0);
  emuWin.setBounds({ x, y, width, height });
  const [nw, nh] = emuWin.getContentSize();
  if ((Math.abs(nw - size.width) > 2 || Math.abs(nh - size.height) > 2) && attempt < 3) {
    // The WM refused/coalesced the resize: keep the lock cleared
    // and retry shortly instead of locking the wrong aspect in.
    setTimeout(() => { if (seq === emuSizeSeq) applyEmulatorSize(size, attempt + 1, seq); }, 120);
    return;
  }
  emuWin.setAspectRatio(size.width / size.height, { width: extraW, height: extraH });
  positionPanel();
}

/** Lands a deferred frame size, or heals a mismatched window aspect. */
function reapplyEmulatorFrameSize() {
  if (!emuWin || emuWin.isDestroyed()) return;
  if (pendingEmuSize) { applyEmulatorSize(pendingEmuSize); return; }
  const [cw, ch] = emuWin.getContentSize();
  if (!cw || !ch) return;
  // Only intervene when the windowed aspect clearly is not the
  // selected frame's (a refused resize); a user-shrunk window that
  // still matches the frame ratio is left alone.
  if (Math.abs(cw / ch - frameRatio(emuFrame)) > 0.04) resizeEmulatorForFrame(emuFrame);
}

function resizeEmulatorForStream(w, h) {
  if (!emuWin || emuWin.isDestroyed() || !w || !h) return;
  const area = screen.getDisplayMatching(emuWin.getBounds()).workArea;
  const landscape = w > h;
  applyEmulatorSize(emulatorContentSize({
    frame: emuFrame, workArea: area, streamRatio: w / h,
    preferredHeight: landscape ? 560 : 880
  }));
}

/** Resizes the emulator window to the selected frame model's aspect. */
function resizeEmulatorForFrame(frame) {
  emuFrame = frame || 'aurora';
  if (!emuWin || emuWin.isDestroyed()) return;
  const area = screen.getDisplayMatching(emuWin.getBounds()).workArea;
  const [, contentH] = emuWin.getContentSize();
  applyEmulatorSize(emulatorContentSize({
    frame: emuFrame, workArea: area,
    // Restore a full-size window if it was left shrunk, so the new
    // frame is fully visible immediately.
    preferredHeight: Math.max(contentH, Math.min(860, area.height - 48))
  }));
}

/* ---------- Download / transfer progress ----------
   One active operation at a time drives the thin top progress bar and
   the progress dialog in the renderer via 'progress:event'. Cancel
   kills the underlying child process (engine fetch / adb transfer). */
let activeProgress = null; // { id, title, startedAt, child, canceled }
let progressSeq = 0;

function sendProgress(data) {
  if (win && !win.isDestroyed()) win.webContents.send('progress:event', data);
}
function startProgress(title, detail, kind) {
  const op = { id: ++progressSeq, title, kind: kind || 'task', startedAt: Date.now(), child: null, canceled: false };
  activeProgress = op;
  sendProgress({ id: op.id, kind: op.kind, closable: op.kind === 'update' || op.kind === 'update-install', state: 'start', title, detail: detail || '',
    received: 0, total: null, percent: null, speedBps: null, etaSec: null, cancellable: true });
  return op;
}
function updateProgress(op, patch) {
  if (!op || activeProgress !== op) return;
  const snap = progressSnapshot({ received: patch.received || 0, total: patch.total || null,
    startedAt: op.startedAt });
  sendProgress({ id: op.id, kind: op.kind, closable: op.kind === 'update' || op.kind === 'update-install', state: 'progress', title: patch.title || op.title,
    detail: patch.detail || '', received: snap.received, total: snap.total,
    percent: patch.percent != null ? patch.percent : snap.percent,
    speedBps: patch.speedBps != null ? patch.speedBps : snap.speedBps,
    etaSec: snap.etaSec, cancellable: true });
}
function finishProgress(op, state, message) {
  if (!op || activeProgress !== op) return;
  activeProgress = null;
  sendProgress({ id: op.id, kind: op.kind, closable: op.kind === 'update' || op.kind === 'update-install', state, title: op.title, detail: message || '',
    percent: state === 'done' ? 100 : null, cancellable: false });
}

async function withProgress(title, detail, kind, fn) {
  const op = startProgress(title, detail, kind);
  try { const r = await fn(op); finishProgress(op, op.canceled ? 'canceled' : 'done', ''); return r; }
  catch (e) { finishProgress(op, 'error', e.message); throw e; }
}
function startClipboardWatch() {
  stopClipboardWatch();
  clipboardGuard.reset();
  try { clipboardGuard.last = clipboard.readText(); } catch { /* ignore */ }
  clipboardTimer = setInterval(() => {
    if (!ownEngine || !ownEngine.info().running || !readSettings().clipboardSync) return;
    let text = '';
    try { text = clipboard.readText(); } catch { return; }
    if (text && clipboardGuard.shouldSendToDevice(text)) {
      ownEngine.control({ kind: 'clipboard', text });
      logLine('clipboard synced to phone');
    }
  }, 700);
}
function stopClipboardWatch() {
  if (clipboardTimer) clearInterval(clipboardTimer);
  clipboardTimer = null;
}
async function finishRecording(message) {
  if (!recording) return { ok: true, recording: false };
  const rec = recording; recording = null;
  await new Promise((resolve) => rec.stream.end(resolve));
  const duration = formatDuration(Date.now() - rec.startedAt);
  if (rec.op) finishProgress(rec.op, 'done', `Saved ${rec.path} (${duration})`);
  logLine(`recording saved ${rec.path} bytes=${rec.bytes} duration=${duration}`);
  if (win && !win.isDestroyed()) win.webContents.send('session:event', { type: 'log', line: `Recording saved: ${rec.path} (${duration})` });
  shell.showItemInFolder(rec.path);
  return { ok: true, recording: false, path: rec.path, bytes: rec.bytes, duration, message };
}
async function startRecording(requestedPath) {
  if (recording) return { ok: false, error: 'Recording already running.' };
  if (!emuWin || emuWin.isDestroyed()) return { ok: false, error: 'Start mirroring first.' };
  let filePath = requestedPath || readSettings().recordPath || '';
  if (!filePath) {
    const picked = await dialog.showSaveDialog(win, {
      title: 'Record session to',
      defaultPath: path.join(app.getPath('videos'), recordingFilename(new Date(), 'video/webm')),
      filters: [{ name: 'WebM video', extensions: ['webm'] }, { name: 'MP4 video', extensions: ['mp4'] }]
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    filePath = picked.filePath;
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const op = startProgress('Recording session', filePath, 'record');
  recording = { path: filePath, stream: fs.createWriteStream(filePath), startedAt: Date.now(), bytes: 0, mime: '', op };
  emuWin.webContents.send('record:start', { path: filePath });
  updateProgress(op, { percent: null, detail: 'Recording… 00:00' });
  return { ok: true, recording: true, path: filePath };
}
function registerIpc() {
  const send = (data) => {
    // Video frames/hello go ONLY to the emulator window; the main
    // window receives status/log/error/closed, never video.
    if (data && (data.type === 'own-frame' || data.type === 'own-hello' || data.type === 'own-audio')) {
      if (data.type === 'own-hello') resizeEmulatorForStream(data.width, data.height);
      if (emuWin && !emuWin.isDestroyed()) emuWin.webContents.send('session:event', data);
      if (data.type === 'own-hello' && win && !win.isDestroyed()) {
        win.webContents.send('session:event', { type: 'log', line: `Phonect engine stream ${data.width}x${data.height} (emulator window)` });
      }
      return;
    }
    if (data && data.type === 'own-clipboard') {
      if (readSettings().clipboardSync && clipboardGuard.shouldApplyFromDevice(data.text)) {
        clipboard.writeText(data.text);
        if (win && !win.isDestroyed()) win.webContents.send('session:event', { type: 'log', line: 'Clipboard synced from phone' });
      }
      return;
    }
    if (data && (data.type === 'closed' || data.type === 'error')) { stopClipboardWatch(); closeEmulator(); closePanel(); }
    if (emuWin && !emuWin.isDestroyed() && data && data.type === 'status') {
      emuWin.webContents.send('session:event', data);
    }
    if (win && !win.isDestroyed()) win.webContents.send('session:event', data);
  };

  ipcMain.handle('engine:status', () => engine.status());
  ipcMain.handle('progress:cancel', () => {
    if (activeProgress && (activeProgress.child || activeProgress.abort)) {
      activeProgress.canceled = true;
      if (activeProgress.child) activeProgress.child.kill();
      if (activeProgress.abort) activeProgress.abort();
      return { ok: true };
    }
    return { ok: false };
  });
  ipcMain.handle('devices:list', () => withProgress('Scanning for devices', 'Looking for phones…', 'scan', () => engine.listDevices()));
  ipcMain.handle('devices:connect', (_e, host, port) => withProgress('Connecting over Wi-Fi', `${host}:${port}`, 'connect', () => engine.connectWifi(host, port)));
  ipcMain.handle('devices:pair', (_e, host, port, code) => withProgress('Pairing phone', `${host}:${port}`, 'connect', () => engine.pairWifi(host, port, code)));
  ipcMain.handle('devices:disconnect', (_e, serial) => engine.disconnect(serial));
  ipcMain.handle('devices:tcpip', (_e, serial, port) => engine.enableTcpip(serial, port));
  // Mirroring uses Phonect's own proprietary engine only — no
  // third-party engine, no external-window fallback. On failure the
  // user gets a clear error and the log keeps the details.
  ipcMain.handle('session:start', async (_e, serial, options) => {
    if (!ownEngine) ownEngine = new OwnEngineSession({ app, adbPath: engine.adb, log: logLine });
    await openEmulator(serial, options);
    send({ type: 'status', message: 'Starting Phonect engine…' });
    const res = await withProgress('Starting mirroring', 'Sending Phonect server to phone…', 'session', async (op) => {
      // The engine server jar ships with the app; if it is somehow
      // missing it is restored automatically (embedded copy, else a
      // download shown in the header progress bar + dialog).
      const controller = new AbortController();
      op.abort = () => controller.abort();
      const jar = await ensureServerJar({
        app, userDataDir: app.getPath('userData'), log: logLine,
        signal: controller.signal,
        onProgress: ({ received, total }) => updateProgress(op, {
          title: 'Downloading Phonect engine', detail: 'Restoring engine component…',
          received, total
        })
      });
      if (!jar.ok) return jar;
      if (jar.restored !== 'existing') {
        updateProgress(op, { title: 'Starting mirroring', detail: 'Sending Phonect server to phone…' });
      }
      return ownEngine.start(serial, options, send, jar.path);
    });
    if (res.ok) { openPanel(serial); startClipboardWatch(); if (options && options.record) await startRecording(options.recordPath); return { ...res, emulatorWindow: true }; }
    closeEmulator(); closePanel();
    const message = `Phonect engine could not start: ${res.error}. ` +
      'Check the phone connection and USB debugging, then try again. Details are in the session log.';
    logLine(message);
    send({ type: 'error', message });
    return { ok: false, error: message };
  });
  ipcMain.handle('session:stop', async () => {
    stoppingSession = true;
    stopClipboardWatch();
    if (recording && emuWin && !emuWin.isDestroyed()) emuWin.webContents.send('record:stop');
    await new Promise((r) => setTimeout(r, recording ? 600 : 0));
    await finishRecording();
    closeEmulator(); closePanel();
    const res = ownEngine ? await ownEngine.stop() : { ok: true };
    stoppingSession = false;
    return res;
  });
  ipcMain.handle('emulator:frame', (_e, frame, finish) => {
    // Main process is the source of truth: validate + persist, then
    // live-forward the normalized values to the emulator window.
    const saved = writeSettings({ ...readSettings(), deviceFrame: frame, frameFinish: finish });
    if (emuWin && !emuWin.isDestroyed()) {
      emuWin.webContents.send('emulator:frame', { frame: saved.deviceFrame, finish: saved.frameFinish });
    }
    resizeEmulatorForFrame(saved.deviceFrame);
    return { ok: true, frame: saved.deviceFrame, finish: saved.frameFinish };
  });
  ipcMain.handle('session:info', () => (ownEngine ? ownEngine.info() : { running: false }));
  ipcMain.handle('own:control', (_e, msg) => (ownEngine ? ownEngine.control(msg) : { ok: false, error: 'No Phonect engine session.' }));
  ipcMain.handle('record:start', (_e, requestedPath) => startRecording(requestedPath));
  ipcMain.handle('record:stop', async () => {
    if (emuWin && !emuWin.isDestroyed()) emuWin.webContents.send('record:stop');
    await new Promise((r) => setTimeout(r, recording ? 600 : 0));
    return finishRecording();
  });
  ipcMain.handle('record:status', () => recording
    ? { ok: true, recording: true, path: recording.path, bytes: recording.bytes, duration: formatDuration(Date.now() - recording.startedAt) }
    : { ok: true, recording: false });
  ipcMain.on('record:chunk', (_e, chunk) => {
    if (!recording || !chunk) return;
    const buf = Buffer.from(chunk);
    recording.bytes += buf.length;
    recording.stream.write(buf);
    if (recording.op) updateProgress(recording.op, { percent: null,
      detail: `Recording… ${formatDuration(Date.now() - recording.startedAt)} · ${(recording.bytes / 1048576).toFixed(1)} MB` });
  });
  ipcMain.on('record:started', (_e, info) => {
    if (recording && info) { recording.mime = info.mime || ''; logLine(`recording started mime=${recording.mime}`); }
  });
  ipcMain.on('record:error', (_e, message) => {
    logLine(`recording error: ${message}`);
    if (win && !win.isDestroyed()) win.webContents.send('session:event', { type: 'log', line: `Recording error: ${message}` });
    finishRecording();
  });
  ipcMain.handle('audio:control', (_e, patch) => {
    const settings = writeSettings({ ...readSettings(), ...(patch || {}) });
    if (emuWin && !emuWin.isDestroyed()) emuWin.webContents.send('audio:control', {
      volume: settings.audioVolume, muted: settings.audioMuted });
    return { ok: true, volume: settings.audioVolume, muted: settings.audioMuted };
  });
  ipcMain.handle('clipboard:sync-now', () => {
    const text = clipboard.readText();
    if (!text) return { ok: false, error: 'Host clipboard is empty.' };
    clipboardGuard.last = text;
    return ownEngine ? ownEngine.control({ kind: 'clipboard', text }) : { ok: false, error: 'No session.' };
  });
  ipcMain.handle('device:key', (_e, serial, name) => engine.key(serial, name));
  ipcMain.handle('device:text', (_e, serial, text) => {
    // Prefer the live engine session: it types arbitrary Unicode
    // (Persian/Arabic/CJK/emoji via clipboard paste on-device).
    // `adb shell input text` silently drops those characters, so it
    // is only the no-session fallback.
    if (ownEngine && ownEngine.info().running && ownEngine.info().serial === serial) {
      return ownEngine.control({ kind: 'text', text: String(text || '').slice(0, 500) });
    }
    return engine.sendText(serial, text);
  });
  ipcMain.handle('device:url', (_e, serial, url) => engine.openUrl(serial, url));
  ipcMain.handle('device:reboot', (_e, serial, mode) => withProgress('Restarting phone', mode || '', 'task', () => engine.reboot(serial, mode)));
  ipcMain.handle('device:tool', (_e, serial, action, value) => engine.tool(serial, action, value));
  ipcMain.handle('app:window', (_e, action) => {
    // The panel docks beside the EMULATOR window, so its fullscreen /
    // always-on-top buttons act on the emulator (the mirroring
    // surface), not the main window behind it. Fall back to the main
    // window only when no session/emulator exists.
    const target = (emuWin && !emuWin.isDestroyed()) ? emuWin
      : (win && !win.isDestroyed()) ? win : null;
    if (!target) return { ok: false };
    if (action === 'fullscreen') target.setFullScreen(!target.isFullScreen());
    if (action === 'alwaysOnTop') target.setAlwaysOnTop(!target.isAlwaysOnTop());
    return { ok: true, fullscreen: target.isFullScreen(), alwaysOnTop: target.isAlwaysOnTop() };
  });
  ipcMain.handle('panel:open', (_e, serial, demo) => openPanel(serial, demo));
  ipcMain.handle('panel:close', () => closePanel());
  ipcMain.handle('panel:resize', (_e, drawerOpen) => {
    panelDrawerOpen = Boolean(drawerOpen);
    positionPanel();
    return { ok: true };
  });
  ipcMain.handle('settings:get', () => ({ settings: readSettings(), presets: PRESETS }));
  ipcMain.handle('settings:set', (_e, settings) => {
    const saved = writeSettings(settings);
    if (emuWin && !emuWin.isDestroyed()) {
      emuWin.webContents.send('emulator:frame', { frame: saved.deviceFrame, finish: saved.frameFinish });
    }
    if (saved.deviceFrame !== emuFrame) resizeEmulatorForFrame(saved.deviceFrame);
    return saved;
  });

  ipcMain.handle('device:screenshot', async (_e, serial) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save screenshot',
      defaultPath: path.join(app.getPath('pictures'), `phonect-${stamp}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    const res = await withProgress('Saving screenshot', filePath, 'task', () => engine.screenshot(serial, filePath));
    if (res.ok) shell.showItemInFolder(filePath);
    return res;
  });

  ipcMain.handle('device:push', async (_e, serial) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Send files to phone',
      properties: ['openFile', 'multiSelections']
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    const totalBytes = filePaths.reduce((sum, f) => sum + (fs.existsSync(f) ? fs.statSync(f).size : 0), 0);
    const op = startProgress('Sending files to phone', `${filePaths.length} file(s)`);
    const results = [];
    let doneBytes = 0;
    for (const file of filePaths) {
      const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
      const res = await engine.pushFile(serial, file, {
        onChild: (child) => { op.child = child; },
        onProgress: (percent) => updateProgress(op, {
          detail: path.basename(file),
          received: doneBytes + (size * percent) / 100, total: totalBytes })
      });
      results.push({ file: path.basename(file), ...res });
      doneBytes += size;
      updateProgress(op, { detail: path.basename(file), received: doneBytes, total: totalBytes });
      if (op.canceled) break;
    }
    const ok = results.every((r) => r.ok);
    finishProgress(op, op.canceled ? 'canceled' : ok ? 'done' : 'error',
      op.canceled ? 'Transfer canceled' : ok ? 'Files sent' : 'Transfer failed');
    return { ok, canceled: op.canceled, results };
  });

  ipcMain.handle('device:install', async (_e, serial) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Install APK',
      properties: ['openFile'],
      filters: [{ name: 'Android package', extensions: ['apk'] }]
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    const file = filePaths[0];
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    const op = startProgress('Installing APK', path.basename(file));
    updateProgress(op, { detail: 'Transferring to phone…', received: 0, total: size || null });
    const res = await engine.installApk(serial, file, {
      onChild: (child) => { op.child = child; },
      onProgress: (percent) => updateProgress(op, {
        detail: path.basename(file), received: (size * percent) / 100, total: size || null })
    });
    finishProgress(op, op.canceled ? 'canceled' : res.ok ? 'done' : 'error',
      op.canceled ? 'Install canceled' : res.ok ? 'APK installed' : (res.message || 'Install failed'));
    return { ...res, canceled: op.canceled };
  });

  ipcMain.handle('dialog:record', async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Record session to',
      defaultPath: path.join(app.getPath('videos'), `phonect-${stamp}.webm`),
      filters: [{ name: 'WebM video', extensions: ['webm'] }, { name: 'MP4 video', extensions: ['mp4'] }]
    });
    return { ok: !canceled && Boolean(filePath), path: filePath || '' };
  });

  ipcMain.handle('app:info', () => ({
    name: 'Phonect',
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    repo: `https://github.com/${REPO}`
  }));

  ipcMain.handle('app:update', async () => {
    const op = startProgress('Checking for updates', 'Contacting npm and GitHub…', 'update');
    const sources = [
      fetch('https://registry.npmjs.org/phonect/latest', { headers: { accept: 'application/json', 'user-agent': 'Phonect' } })
        .then(async (r) => (r.ok ? (await r.json()).version : null)).catch(() => null),
      fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'Phonect' } })
        .then(async (r) => (r.ok ? (await r.json()).tag_name : null)).catch(() => null)
    ];
    const latest = pickLatest(await Promise.all(sources));
    finishProgress(op, latest ? 'done' : 'error', latest ? '' : 'Could not reach npm or GitHub');
    if (!latest) return { ok: false, error: 'Could not reach npm or GitHub' };
    return {
      ok: true, current: app.getVersion(), latest,
      updateAvailable: isUpdateAvailable(app.getVersion(), latest),
      url: 'https://www.npmjs.com/package/phonect'
    };
  });

  // In-app update: the header Update button runs the npm install
  // itself with header progress + dialog; no terminal needed.
  ipcMain.handle('app:update-install', async (_e, targetVersion) => {
    if (activeProgress && activeProgress.kind === 'update-install') {
      return { ok: false, error: 'An update is already running.' };
    }
    if (app.isPackaged) {
      // A packaged binary cannot be replaced by npm; send the user to
      // the release downloads instead of pretending to update.
      return { ok: false, packaged: true,
        error: 'This is the packaged app; download the new version from GitHub Releases.',
        url: `https://github.com/${REPO}/releases` };
    }
    const version = /^\d+\.\d+\.\d+$/.test(String(targetVersion || '')) ? String(targetVersion) : null;
    logLine('self-update started');
    const op = startProgress(version ? `Updating to Phonect ${version}` : 'Updating Phonect',
      'Contacting npm registry…', 'update-install');
    const result = await runSelfUpdate({
      onChild: (child) => { op.child = child; },
      onLine: (line) => logLine(`[update] ${line}`),
      onProgress: ({ percent, detail }) => updateProgress(op, { percent, detail })
    });
    if (op.canceled) {
      finishProgress(op, 'canceled', 'Update canceled.');
      logLine('self-update canceled by user');
      return { ok: false, canceled: true, error: 'Update canceled.' };
    }
    if (result.ok) {
      finishProgress(op, 'done', version ? `Phonect ${version} installed.` : 'Update installed.');
      logLine('self-update finished OK; restart required');
      return { ok: true, version, needsRestart: true };
    }
    const error = friendlyUpdateError(result.output, result.code);
    finishProgress(op, 'error', error);
    logLine(`self-update failed code=${result.code}: ${error}`);
    return { ok: false, error, output: result.output.slice(-4000) };
  });

  ipcMain.handle('app:restart', () => {
    logLine('restarting Phonect after update');
    app.relaunch();
    app.quit();
    return { ok: true };
  });

  ipcMain.handle('app:open-external', (_e, url) => {
    if (/^https:\/\/(github\.com|developer\.android\.com|www\.npmjs\.com)\//.test(String(url))) {
      shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false };
  });
}

if (process.env.PHONECT_SHOT) app.disableHardwareAcceleration();
const gotLock = process.env.PHONECT_SHOT ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  // Switching to another app entirely: no Phonect window is focused,
  // so the panel hides instead of floating over that app.
  app.on('browser-window-blur', syncPanelVisibility);
  app.on('browser-window-focus', syncPanelVisibility);
  app.whenReady().then(() => {
    engine = new Engine(app);
    registerIpc();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => {
    closeEmulator(); closePanel();
    if (ownEngine) ownEngine.stop().catch(() => {});
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    closeEmulator(); closePanel();
    if (ownEngine) ownEngine.stop().catch(() => {});
  });
}
