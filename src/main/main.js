'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Engine } = require('./engine');
const { DEFAULT_OPTIONS, PRESETS } = require('../core/presets');
const { normalizeOptions } = require('../core/args');
const { isUpdateAvailable } = require('../core/version');

const REPO = 'shahkam/phonect';
let win = null;
let engine = null;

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
    width: shotPath ? 1280 : 1240,
    height: shotPath ? 820 : 800,
    minWidth: 980,
    minHeight: 640,
    show: false,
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
      setTimeout(async () => {
        try {
          const image = await win.webContents.capturePage();
          fs.mkdirSync(path.dirname(shotPath), { recursive: true });
          fs.writeFileSync(shotPath, image.toPNG());
          console.log(`screenshot: ${shotPath}`);
        } catch (err) {
          console.error(`screenshot failed: ${err.message}`);
          process.exitCode = 1;
        }
        app.quit();
      }, 900);
    });
  }
  Menu.setApplicationMenu(null);
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
    query: demo ? { demo } : {}
  });
  if (!shotPath) win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.on('closed', () => { win = null; });
}

function registerIpc() {
  const send = (data) => { if (win && !win.isDestroyed()) win.webContents.send('session:event', data); };

  ipcMain.handle('engine:status', () => engine.status());
  ipcMain.handle('devices:list', () => engine.listDevices());
  ipcMain.handle('devices:connect', (_e, host, port) => engine.connectWifi(host, port));
  ipcMain.handle('devices:pair', (_e, host, port, code) => engine.pairWifi(host, port, code));
  ipcMain.handle('devices:disconnect', (_e, serial) => engine.disconnect(serial));
  ipcMain.handle('devices:tcpip', (_e, serial, port) => engine.enableTcpip(serial, port));
  ipcMain.handle('session:start', (_e, serial, options, title) => engine.startSession(serial, options, title, send));
  ipcMain.handle('session:stop', () => engine.stopSession());
  ipcMain.handle('session:info', () => engine.sessionInfo());
  ipcMain.handle('device:key', (_e, serial, name) => engine.key(serial, name));
  ipcMain.handle('device:text', (_e, serial, text) => engine.sendText(serial, text));
  ipcMain.handle('device:url', (_e, serial, url) => engine.openUrl(serial, url));
  ipcMain.handle('device:reboot', (_e, serial, mode) => engine.reboot(serial, mode));
  ipcMain.handle('settings:get', () => ({ settings: readSettings(), presets: PRESETS }));
  ipcMain.handle('settings:set', (_e, settings) => writeSettings(settings));

  ipcMain.handle('device:screenshot', async (_e, serial) => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save screenshot',
      defaultPath: path.join(app.getPath('pictures'), `phonect-${stamp}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    const res = await engine.screenshot(serial, filePath);
    if (res.ok) shell.showItemInFolder(filePath);
    return res;
  });

  ipcMain.handle('device:push', async (_e, serial) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Send files to phone',
      properties: ['openFile', 'multiSelections']
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    const results = [];
    for (const file of filePaths) results.push({ file: path.basename(file), ...(await engine.pushFile(serial, file)) });
    return { ok: results.every((r) => r.ok), results };
  });

  ipcMain.handle('device:install', async (_e, serial) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Install APK',
      properties: ['openFile'],
      filters: [{ name: 'Android package', extensions: ['apk'] }]
    });
    if (canceled || !filePaths.length) return { ok: false, canceled: true };
    return engine.installApk(serial, filePaths[0]);
  });

  ipcMain.handle('dialog:record', async () => {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Record session to',
      defaultPath: path.join(app.getPath('videos'), `phonect-${stamp}.mp4`),
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }, { name: 'Matroska video', extensions: ['mkv'] }]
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
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'Phonect' }
      });
      if (!res.ok) return { ok: false, error: `GitHub answered ${res.status}` };
      const data = await res.json();
      const latest = String(data.tag_name || '').replace(/^v/, '');
      return {
        ok: true,
        current: app.getVersion(),
        latest,
        updateAvailable: isUpdateAvailable(app.getVersion(), latest),
        url: data.html_url || `https://github.com/${REPO}/releases`
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('app:open-external', (_e, url) => {
    if (/^https:\/\/(github\.com|developer\.android\.com)\//.test(String(url))) {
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
  app.whenReady().then(() => {
    engine = new Engine(app);
    registerIpc();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
  app.on('window-all-closed', () => {
    if (engine) engine.stopSession();
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => { if (engine) engine.stopSession(); });
}
