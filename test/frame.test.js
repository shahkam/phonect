'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { normalizeOptions } = require('../src/core/args');
const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('frame/finish settings validate and persist values', () => {
  for (const f of ['aurora','slab','island','fold','tablet','frameless'])
    assert.equal(normalizeOptions({ deviceFrame: f }).deviceFrame, f);
  for (const f of ['graphite','sage','sand','sky','blush'])
    assert.equal(normalizeOptions({ frameFinish: f }).frameFinish, f);
  assert.equal(normalizeOptions({ deviceFrame: 'bogus' }).deviceFrame, 'aurora');
});

test('picker -> IPC -> emulator live update is wired end to end', () => {
  assert.match(read('src/renderer/app.js'), /setEmulatorFrame\(phone\.dataset\.frame, phone\.dataset\.finish\)/);
  assert.match(read('src/main/preload.js'), /setEmulatorFrame:.*'emulator:frame'/);
  assert.match(read('src/main/preload.js'), /onEmulatorFrame:.*'emulator:frame'/);
  const main = read('src/main/main.js');
  // handler validates+persists via writeSettings and forwards normalized
  assert.match(main, /writeSettings\(\{ \.\.\.readSettings\(\), deviceFrame: frame, frameFinish: finish \}\)/);
  assert.match(main, /send\('emulator:frame', \{ frame: saved\.deviceFrame, finish: saved\.frameFinish \}\)/);
  // applied on start via query, and re-applied if window already open
  assert.match(main, /query: \{ frame: s\.deviceFrame/);
  assert.match(main, /cur\.deviceFrame/);
  assert.match(read('src/renderer/emulator.js'), /onEmulatorFrame\(\(\{ frame, finish \}\) => applyFrame\(frame, finish\)\)/);
});

test('emulator frame features render above video and models differ', () => {
  const css = read('src/renderer/emulator.css');
  const z = (re) => Number(css.match(re)[1]);
  const canvasZ = z(/#emuCanvas \{[^}]*z-index: (\d+)/);
  const camZ = z(/\.frame-camera, body\.emulator-body \.frame-island \{ z-index: (\d+)/);
  assert.ok(camZ > canvasZ, 'camera/island must not hide under canvas');
  assert.match(css, /\.frame-hinge \{ z-index: 3/);
  // distinct geometry per model (not one shared size)
  for (const f of ['slab','island','fold','tablet','frameless'])
    assert.match(css, new RegExp(`data-frame="${f}"\\] \\{[^}]*--(fr|fw|bezel)`));
  assert.match(css, /data-frame="fold"\] \{\s*--fw: min/);
  assert.match(css, /data-frame="tablet"\] \{\s*--fw: min/);
  assert.match(css, /\.phone \{\s*position: relative;/);
});

test('emulator window resizes to frame aspect (fold/tablet wider)', () => {
  const main = read('src/main/main.js');
  assert.match(main, /FRAME_RATIO = \{ fold: 0\.8, tablet: 0\.76 \}/);
  assert.match(main, /function resizeEmulatorForFrame/);
  assert.match(main, /resizeEmulatorForFrame\(saved\.deviceFrame\)/);
  // stream resize must not shrink wide frames back to phone aspect
  assert.match(main, /Math\.max\(w \/ h, FRAME_RATIO\[emuFrame\]/);
});
