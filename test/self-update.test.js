'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  UPDATE_ARGS, parseNpmProgress, friendlyUpdateError, runSelfUpdate
} = require('../src/core/self-update');

test('update runs the global npm install with scripts allowed', () => {
  assert.deepEqual(UPDATE_ARGS.slice(0, 3), ['install', '-g', '--allow-scripts=phonect,electron']);
  assert.equal(UPDATE_ARGS[UPDATE_ARGS.length - 1], 'phonect@latest');
});

test('npm log lines map to increasing progress estimates', () => {
  assert.equal(parseNpmProgress('npm http fetch GET 200 https://registry.npmjs.org/phonect'), 25);
  assert.equal(parseNpmProgress('npm http fetch GET 200 https://registry.npmjs.org/phonect/-/phonect-1.2.3.tgz'), 45);
  assert.equal(parseNpmProgress('npm sill reify mark retired'), 62);
  assert.equal(parseNpmProgress('> phonect@1.2.3 postinstall'), 88);
  assert.equal(parseNpmProgress('changed 1 package in 4s'), 96);
  assert.equal(parseNpmProgress('some unrelated line'), null);
});

test('friendly errors cover permissions, network and missing npm', () => {
  assert.match(friendlyUpdateError('npm error EACCES permission denied', 1), /permission/);
  assert.match(friendlyUpdateError('npm error code ENOTFOUND', 1), /internet/);
  assert.match(friendlyUpdateError('spawn npm ENOENT', null), /npm was not found/);
  assert.match(friendlyUpdateError('boom', 7), /exit code 7/);
});

function fakeSpawn(lines, code) {
  return (cmd, args) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.cmd = cmd; child.args = args;
    process.nextTick(() => {
      for (const line of lines) child.stdout.emit('data', Buffer.from(line + '\n'));
      child.emit('close', code);
    });
    return child;
  };
}

test('runSelfUpdate reports monotonic progress and success', async () => {
  const seen = [];
  const res = await runSelfUpdate({
    spawnImpl: fakeSpawn([
      'npm http fetch GET 200 https://registry.npmjs.org/phonect',
      'npm sill reify mark retired',
      'changed 1 package in 3s'
    ], 0),
    platform: 'linux',
    onProgress: (p) => seen.push(p.percent)
  });
  assert.equal(res.ok, true);
  assert.equal(seen[seen.length - 1], 100);
  for (let i = 1; i < seen.length; i += 1) assert.ok(seen[i] >= seen[i - 1]);
});

test('runSelfUpdate resolves failure with output, never rejects', async () => {
  const res = await runSelfUpdate({
    spawnImpl: fakeSpawn(['npm error EACCES permission denied'], 1),
    platform: 'linux'
  });
  assert.equal(res.ok, false);
  assert.match(res.output, /EACCES/);
});

const { resolveNpmCommand, buildUpdateEnv } = require('../src/core/self-update');

function fakeFs(files, dirs = {}) {
  const set = new Set(files);
  return {
    existsSync: (f) => set.has(f),
    statSync: (f) => ({ isFile: () => set.has(f) }),
    accessSync: (f) => { if (!set.has(f)) throw new Error('ENOENT'); },
    readdirSync: (d) => { if (dirs[d]) return dirs[d]; throw new Error('ENOENT'); }
  };
}

test('resolveNpmCommand prefers env override, then PATH', () => {
  const fsImpl = fakeFs(['/opt/custom/npm', '/usr/local/bin/npm']);
  assert.equal(resolveNpmCommand({ platform: 'linux', env: { PHONECT_NPM: '/opt/custom/npm', PATH: '/usr/local/bin' }, execPath: '/x/node', homeDir: '/home/u', fsImpl }), '/opt/custom/npm');
  assert.equal(resolveNpmCommand({ platform: 'linux', env: { PATH: '/nowhere:/usr/local/bin' }, execPath: '/x/node', homeDir: '/home/u', fsImpl }), '/usr/local/bin/npm');
});

test('resolveNpmCommand finds newest nvm node when GUI PATH is minimal', () => {
  const base = '/home/u/.nvm/versions/node';
  const fsImpl = fakeFs(
    [`${base}/v20.11.0/bin/npm`, `${base}/v22.3.0/bin/npm`, `${base}/v9.0.0/bin/npm`],
    { [base]: ['v20.11.0', 'v9.0.0', 'v22.3.0'] });
  assert.equal(resolveNpmCommand({ platform: 'linux', env: { PATH: '/usr/bin:/bin' }, execPath: '/opt/Phonect/phonect', homeDir: '/home/u', fsImpl }),
    `${base}/v22.3.0/bin/npm`);
});

test('resolveNpmCommand checks execPath dir, volta, fnm and homebrew', () => {
  assert.equal(resolveNpmCommand({ platform: 'darwin', env: { PATH: '' }, execPath: '/opt/node/bin/node', homeDir: '/Users/u', fsImpl: fakeFs(['/opt/node/bin/npm']) }), '/opt/node/bin/npm');
  assert.equal(resolveNpmCommand({ platform: 'linux', env: { PATH: '' }, execPath: '/x/app', homeDir: '/home/u', fsImpl: fakeFs(['/home/u/.volta/bin/npm']) }), '/home/u/.volta/bin/npm');
  const fnm = '/home/u/.local/share/fnm/node-versions';
  assert.equal(resolveNpmCommand({ platform: 'linux', env: { PATH: '' }, execPath: '/x/app', homeDir: '/home/u', fsImpl: fakeFs([`${fnm}/v22.0.0/installation/bin/npm`], { [fnm]: ['v22.0.0'] }) }), `${fnm}/v22.0.0/installation/bin/npm`);
  assert.equal(resolveNpmCommand({ platform: 'darwin', env: { PATH: '' }, execPath: '/x/app', homeDir: '/Users/u', fsImpl: fakeFs(['/opt/homebrew/bin/npm']) }), '/opt/homebrew/bin/npm');
});

test('resolveNpmCommand finds Windows nodejs and APPDATA npm', () => {
  const env = { Path: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' };
  assert.equal(resolveNpmCommand({ platform: 'win32', env, execPath: 'C:\\Phonect\\Phonect.exe', homeDir: 'C:\\Users\\u', fsImpl: fakeFs(['C:\\Program Files\\nodejs\\npm.cmd']) }), 'C:\\Program Files\\nodejs\\npm.cmd');
  assert.equal(resolveNpmCommand({ platform: 'win32', env, execPath: 'C:\\Phonect\\Phonect.exe', homeDir: 'C:\\Users\\u', fsImpl: fakeFs(['C:\\Users\\u\\AppData\\Roaming\\npm\\npm.cmd']) }), 'C:\\Users\\u\\AppData\\Roaming\\npm\\npm.cmd');
});

test('buildUpdateEnv prepends npm and execPath dirs to PATH', () => {
  const env = buildUpdateEnv({ platform: 'linux', env: { PATH: '/usr/bin:/bin' }, npmPath: '/home/u/.nvm/versions/node/v22/bin/npm', execPath: '/opt/Phonect/phonect' });
  assert.equal(env.PATH, '/home/u/.nvm/versions/node/v22/bin:/opt/Phonect:/usr/bin:/bin');
  const win = buildUpdateEnv({ platform: 'win32', env: { Path: 'C:\\Windows' }, npmPath: 'C:\\Program Files\\nodejs\\npm.cmd', execPath: 'C:\\Phonect\\Phonect.exe' });
  assert.equal(win.Path, 'C:\\Program Files\\nodejs;C:\\Phonect;C:\\Windows');
});

test('runSelfUpdate spawns resolved npm with augmented PATH', async () => {
  let seenCmd; let seenEnv;
  const spawnImpl = (cmd, args, opts) => {
    seenCmd = cmd; seenEnv = opts.env;
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    process.nextTick(() => child.emit('close', 0));
    return child;
  };
  const base = '/home/u/.nvm/versions/node';
  const res = await runSelfUpdate({
    spawnImpl, platform: 'linux', env: { PATH: '/usr/bin:/bin' },
    execPath: '/opt/Phonect/phonect', homeDir: '/home/u',
    fsImpl: fakeFs([`${base}/v22.3.0/bin/npm`], { [base]: ['v22.3.0'] })
  });
  assert.equal(res.ok, true);
  assert.equal(seenCmd, `${base}/v22.3.0/bin/npm`);
  assert.ok(seenEnv.PATH.startsWith(`${base}/v22.3.0/bin:`));
});
