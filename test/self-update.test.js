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
