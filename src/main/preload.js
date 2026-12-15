'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('phonect', {
  engineStatus: () => ipcRenderer.invoke('engine:status'),
  cancelProgress: () => ipcRenderer.invoke('progress:cancel'),
  onProgress: (cb) => ipcRenderer.on('progress:event', (_e, data) => cb(data)),
  listDevices: () => ipcRenderer.invoke('devices:list'),
  connectWifi: (host, port) => ipcRenderer.invoke('devices:connect', host, port),
  pairWifi: (host, port, code) => ipcRenderer.invoke('devices:pair', host, port, code),
  disconnect: (serial) => ipcRenderer.invoke('devices:disconnect', serial),
  enableTcpip: (serial, port) => ipcRenderer.invoke('devices:tcpip', serial, port),
  startSession: (serial, options, title) => ipcRenderer.invoke('session:start', serial, options, title),
  stopSession: () => ipcRenderer.invoke('session:stop'),
  sessionInfo: () => ipcRenderer.invoke('session:info'),
  ownControl: (msg) => ipcRenderer.invoke('own:control', msg),
  onSessionEvent: (cb) => ipcRenderer.on('session:event', (_e, data) => cb(data)),
  key: (serial, name) => ipcRenderer.invoke('device:key', serial, name),
  sendText: (serial, text) => ipcRenderer.invoke('device:text', serial, text),
  openUrl: (serial, url) => ipcRenderer.invoke('device:url', serial, url),
  screenshot: (serial) => ipcRenderer.invoke('device:screenshot', serial),
  pushFiles: (serial) => ipcRenderer.invoke('device:push', serial),
  installApk: (serial) => ipcRenderer.invoke('device:install', serial),
  reboot: (serial, mode) => ipcRenderer.invoke('device:reboot', serial, mode),
  tool: (serial, action, value) => ipcRenderer.invoke('device:tool', serial, action, value),
  windowAction: (action) => ipcRenderer.invoke('app:window', action),
  openPanel: (serial, demo) => ipcRenderer.invoke('panel:open', serial, demo),
  closePanel: () => ipcRenderer.invoke('panel:close'),
  panelResize: (drawerOpen) => ipcRenderer.invoke('panel:resize', drawerOpen),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (settings) => ipcRenderer.invoke('settings:set', settings),
  pickRecordPath: () => ipcRenderer.invoke('dialog:record'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.invoke('app:update'),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  platform: process.platform
});
