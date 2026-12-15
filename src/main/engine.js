'use strict';

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseDevices, parseBattery, parseProps, summarizeProps, parseVersion } = require('../core/parse');
const { buildSessionArgs, KEY_EVENTS } = require('../core/args');
const { isSerial, isHost, isPort, isPairingCode } = require('../core/validate');
const { buildToolArgs } = require('../core/tools');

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

function candidateDirs(app) {
  const dirs = [];
  if (process.env.PHONECT_ENGINE_DIR) dirs.push(process.env.PHONECT_ENGINE_DIR);
  if (app && app.isPackaged) dirs.push(path.join(process.resourcesPath, 'engine'));
  dirs.push(path.join(__dirname, '..', '..', 'engine'));
  if (app) dirs.push(path.join(app.getAppPath(), 'engine'));
  return dirs;
}

function findBinary(app, name) {
  for (const dir of candidateDirs(app)) {
    const full = path.join(dir, exe(name));
    if (fs.existsSync(full)) return full;
  }
  return exe(name); // fall back to PATH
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

class Engine {
  constructor(app, log) {
    this.app = app;
    this.log = log || (() => {});
    this.mirror = findBinary(app, 'phonect-engine');
    this.adb = findBinary(app, 'adb');
    this.session = null; // { child, serial, startedAt }
  }

  async status() {
    const [mirror, adb] = await Promise.all([
      run(this.mirror, ['--version'], { timeout: 8000 }),
      run(this.adb, ['version'], { timeout: 8000 })
    ]);
    return {
      mirror: { found: mirror.ok, version: parseVersion(mirror.stdout), path: this.mirror },
      adb: { found: adb.ok, version: parseVersion(adb.stdout), path: this.adb },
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

  startSession(serial, options, title, onEvent) {
    if (this.session) return { ok: false, error: 'A session is already running. Stop it first.' };
    let args;
    try {
      args = buildSessionArgs(serial, options, title);
    } catch (err) {
      return { ok: false, error: err.message };
    }
    if (this.mirror.includes(path.sep) && !fs.existsSync(this.mirror)) {
      return { ok: false, error: 'Mirroring engine not found. Reinstall Phonect.' };
    }
    this.log(`session start: ${this.mirror} ${args.join(' ')}`);
    const engineDir = path.dirname(path.resolve(this.mirror));
    const child = spawn(this.mirror, args, {
      windowsHide: true,
      cwd: fs.existsSync(engineDir) ? engineDir : undefined,
      env: { ...process.env, ADB: path.resolve(this.adb) }
    });
    this.session = { child, serial, startedAt: Date.now() };
    let finished = false;
    const finish = (event) => {
      if (finished) return;
      finished = true;
      if (this.session && this.session.child === child) this.session = null;
      onEvent(event);
    };

    const forward = (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (line.trim()) onEvent({ type: 'log', line: line.trim() });
      }
    };
    child.stdout.on('data', forward);
    child.stderr.on('data', forward);
    child.on('error', (err) => {
      finish({ type: 'error', message: `Could not start the mirroring engine: ${err.message}` });
    });
    child.on('close', (code) => finish({ type: 'closed', code }));
    return { ok: true, args };
  }

  stopSession() {
    if (!this.session) return { ok: true };
    this.session.child.kill();
    this.session = null;
    return { ok: true };
  }

  sessionInfo() {
    if (!this.session) return { running: false };
    return { running: true, serial: this.session.serial, startedAt: this.session.startedAt };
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

  async pushFile(serial, localPath) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    if (!fs.existsSync(localPath)) return { ok: false, error: 'File not found.' };
    const name = path.basename(localPath);
    const res = await this.adbRun(['-s', serial, 'push', localPath, `/sdcard/Download/${name}`], { timeout: 10 * 60 * 1000 });
    return { ok: res.ok, message: `${res.stdout} ${res.stderr}`.trim() || cleanError(res), target: `/sdcard/Download/${name}` };
  }

  async installApk(serial, localPath) {
    if (!isSerial(serial)) return { ok: false, error: 'Invalid device.' };
    if (!/\.apk$/i.test(localPath || '') || !fs.existsSync(localPath)) {
      return { ok: false, error: 'Choose a valid .apk file.' };
    }
    const res = await this.adbRun(['-s', serial, 'install', '-r', localPath], { timeout: 10 * 60 * 1000 });
    const text = `${res.stdout} ${res.stderr}`.trim();
    return { ok: /Success/i.test(text), message: text || cleanError(res) };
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
  if (/ENOENT/.test(text)) return 'Engine binary not found. Reinstall Phonect or reinstall Phonect.';
  return text.split('\n')[0] || '';
}

module.exports = { Engine, findBinary, cleanError, shellQuote, encodeInputText };
