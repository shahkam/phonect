'use strict';

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseDevices, parseBattery, parseProps, summarizeProps, parseVersion } = require('../core/parse');
const { KEY_EVENTS } = require('../core/args');
const { isSerial, isHost, isPort, isPairingCode } = require('../core/validate');
const { buildToolArgs } = require('../core/tools');
const { parseAdbPercent } = require('../core/progress');

const exe = (name) => (process.platform === 'win32' ? `${name}.exe` : name);

/** Quote a value for the Android device shell (adb joins args into a shell line). */
function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/** Encode text for `adb shell input text` (%s = space, escape shell metacharacters). */
function encodeInputText(value) {
  return String(value)
    .replace(/%/g, '%%')
    .replace(/ /g, '%s')
    .replace(/([&|;<>()$`\\"'])/g, '\\$1');
}

const os = require('node:os');

/** Locate adb: explicit env, then common Android SDK locations, then PATH.
 *  Phonect does not bundle adb; install Android SDK Platform-Tools. */
function findAdb() {
  const candidates = [];
  if (process.env.PHONECT_ADB) candidates.push(process.env.PHONECT_ADB);
  if (process.env.ADB) candidates.push(process.env.ADB);
  const home = os.homedir();
  const sdkRoots = [
    process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    path.join(home, 'Android', 'Sdk'),
    path.join(home, 'Library', 'Android', 'sdk'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk'),
    '/usr/lib/android-sdk', '/opt/android-sdk', '/usr/local/lib/android-sdk'
  ].filter(Boolean);
  for (const rootDir of sdkRoots) candidates.push(path.join(rootDir, 'platform-tools', exe('adb')));
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return exe('adb'); // fall back to PATH
}

function run(file, args, { timeout = 20000, binary = false } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout,
      maxBuffer: 64 * 1024 * 1024,
      encoding: binary ? 'buffer' : 'utf8',
      windowsHide: true
    }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error && typeof error.code === 'number' ? error.code : 0,
        stdout: stdout || (binary ? Buffer.alloc(0) : ''),
        stderr: stderr ? String(stderr) : '',
        error: error ? error.message : ''
      });
    });
  });
}

/** Run adb streaming output; reports adb's own [ nn%] progress and
 *  hands the child to onChild so the caller can cancel it. */
function runStreaming(file, args, { timeout = 10 * 60 * 1000, onProgress, onChild } = {}) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { windowsHide: true });
    if (onChild) onChild(child);
    let stdout = ''; let stderr = ''; let settled = false;
    const timer = setTimeout(() => child.kill(), timeout);
    const onData = (buf, isErr) => {
      const text = String(buf);
      if (isErr) stderr += text; else stdout += text;
      const percent = parseAdbPercent(text);
      if (percent != null && onProgress) onProgress(percent);
    };
    child.stdout.on('data', (b) => onData(b, false));
    child.stderr.on('data', (b) => onData(b, true));
    child.on('error', (err) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ ok: false, code: 0, stdout, stderr, error: err.message, canceled: child.killed });
    });
    child.on('close', (code) => {
      if (settled) return; settled = true; clearTimeout(timer);
      resolve({ ok: code === 0, code: code || 0, stdout, stderr, error: '', canceled: child.killed && code !== 0 });
    });
  });
}

class Engine {
  constructor(app, log) {
    this.app = app;
    this.log = log || (() => {});
    this.adb = findAdb();
  }

  async status() {
    const adb = await run(this.adb, ['version'], { timeout: 8000 });
    return {
      adb: { found: adb.ok, version: parseVersion(adb.stdout), path: this.adb },
      guidance: adb.ok ? '' :
        'adb not found. Install Android SDK Platform-Tools and make sure adb is on your PATH: https://developer.android.com/tools/releases/platform-tools',
      platform: process.platform,
      arch: process.arch
    };
  }

  adbRun(args, opts) {
    return run(this.adb, args, opts);
  }

  async listDevices() {
    const res = await this.adbRun(['devices', '-l'], { timeout: 10000 });
    if (!res.ok && !res.stdout) {
      return { ok: false, error: cleanError(res), devices: [] };
    }
    const devices = parseDevices(res.stdout);
    await Promise.all(devices.map(async (device) => {
      if (device.state !== 'device') return;
      const [props, battery] = await Promise.all([
        this.adbRun(['-s', device.serial, 'shell', 'getprop'], { timeout: 8000 }),
        this.adbRun(['-s', device.serial, 'shell', 'dumpsys', 'battery'], { timeout: 8000 })
      ]);
      Object.assign(device, summarizeProps(parseProps(props.stdout)));
      if (!device.model) device.model = device.serial;
      device.battery = parseBattery(battery.stdout);
    }));
    return { ok: true, devices };
  }

  async connectWifi(host, port) {
    if (!isHost(host) || !isPort(port)) return { ok: false, error: 'Enter a valid IP address and port.' };
    const target = `${host.trim()}:${Number(port)}`;
    const res = await this.adbRun(['connect', target], { timeout: 15000 });
    const text = `${res.stdout} ${res.stderr}`.trim();
    const ok = /connected to/i.test(text) && !/failed|cannot|unable/i.test(text);
    return { ok, message: text || cleanError(res) };
  }

  async pairWifi(host, port, code) {
    if (!isHost(host) || !isPort(port)) return { ok: false, error: 'Enter a valid IP address and pairing port.' };
    if (!isPairingCode(code)) return { ok: false, error: 'The pairing code is 6 digits.' };
    const res = await this.adbRun(['pair', `${host.trim()}:${Number(port)}`, code.trim()], { timeout: 20000 });
    const text = `${res.stdout} ${res.stderr}`.trim();
    return { ok: /successfully paired/i.test(text), message: text || cleanError(res) };
  }

  async disconnect(serial) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    const res = await this.adbRun(['disconnect', serial], { timeout: 10000 });
    return { ok: res.ok, message: `${res.stdout} ${res.stderr}`.trim() };
  }

  async enableTcpip(serial, port = 5555) {
    if (!isSerial(serial) || !isPort(port)) return { ok: false, error: 'Invalid device or port.' };
    const res = await this.adbRun(['-s', serial, 'tcpip', String(Number(port))], { timeout: 15000 });
    return { ok: res.ok, message: `${res.stdout} ${res.stderr}`.trim() || cleanError(res) };
  }

  async key(serial, name) {
    if (!isSerial(serial) || !KEY_EVENTS[name]) return { ok: false, error: 'Invalid action.' };
    const res = await this.adbRun(['-s', serial, 'shell', 'input', 'keyevent', KEY_EVENTS[name]]);
    return { ok: res.ok, message: cleanError(res) };
  }

  async sendText(serial, text) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    const value = String(text || '').slice(0, 500);
    if (!value) return { ok: false, error: 'Nothing to send.' };
    const encoded = encodeInputText(value);
    const res = await this.adbRun(['-s', serial, 'shell', 'input', 'text', encoded]);
    return { ok: res.ok, message: cleanError(res) };
  }

  async openUrl(serial, url) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    let parsed;
    try { parsed = new URL(String(url)); } catch { return { ok: false, error: 'Enter a valid URL.' }; }
    if (!['http:', 'https:'].includes(parsed.protocol)) return { ok: false, error: 'Only http(s) links can be opened.' };
    const res = await this.adbRun(['-s', serial, 'shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', shellQuote(parsed.href)]);
    return { ok: res.ok, message: cleanError(res) };
  }

  async screenshot(serial, filePath) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    const res = await this.adbRun(['-s', serial, 'exec-out', 'screencap', '-p'], { binary: true, timeout: 20000 });
    if (!res.ok || !res.stdout.length) return { ok: false, error: cleanError(res) || 'Screenshot failed.' };
    await fs.promises.writeFile(filePath, res.stdout);
    return { ok: true, path: filePath, bytes: res.stdout.length };
  }

  async pushFile(serial, localPath, opts = {}) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    if (!fs.existsSync(localPath)) return { ok: false, error: 'File not found.' };
    const name = path.basename(localPath);
    const res = await runStreaming(this.adb,
      ['-s', serial, 'push', localPath, `/sdcard/Download/${name}`], opts);
    return { ok: res.ok, canceled: res.canceled,
      message: `${res.stdout} ${res.stderr}`.trim() || cleanError(res), target: `/sdcard/Download/${name}` };
  }

  async installApk(serial, localPath, opts = {}) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    if (!/\.apk$/i.test(localPath || '') || !fs.existsSync(localPath)) {
      return { ok: false, error: 'Choose a valid .apk file.' };
    }
    const res = await runStreaming(this.adb, ['-s', serial, 'install', '-r', localPath], opts);
    const text = `${res.stdout} ${res.stderr}`.trim();
    return { ok: /Success/i.test(text), canceled: res.canceled, message: text || cleanError(res) };
  }

  async tool(serial, action, value) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    const built = buildToolArgs(serial.trim(), action, value);
    if (built.error) return { ok: false, error: built.error };
    const res = await this.adbRun(built.args, { timeout: 15000 });
    const text = `${res.stdout} ${res.stderr}`.trim();
    const failed = !res.ok || /exception|error|unknown command|not found|permission/i.test(text);
    return { ok: !failed, message: text, note: built.note || '',
      error: failed ? (text || cleanError(res)) : '' };
  }

  async reboot(serial, mode) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    const args = ['-s', serial, 'reboot'];
    if (mode === 'recovery' || mode === 'bootloader') args.push(mode);
    const res = await this.adbRun(args, { timeout: 15000 });
    return { ok: res.ok, message: cleanError(res) };
  }
}

function cleanError(res) {
  const text = `${res.stderr || ''} ${res.error || ''}`.trim();
  if (/ENOENT/.test(text)) return 'adb not found. Install Android SDK Platform-Tools and make sure adb is on your PATH.';
  return text.split('\n')[0] || '';
}

module.exports = { Engine, findAdb, cleanError, shellQuote, encodeInputText };
