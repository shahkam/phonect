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
    assert.match(css, new RegExp(`data-frame="${f}"\\] \\{[^}]*--(fr|fw|bezel|ratio)`));
  assert.match(css, /data-frame="fold"\] \{ --ratio: 0\.8/);
  assert.match(css, /data-frame="tablet"\] \{ --ratio: 0\.76/);
  assert.match(css, /aspect-ratio: var\(--ratio\)/);
  assert.match(css, /\.phone \{\s*position: relative;/);
});

test('emulator window resizes to frame aspect (fold/tablet wider)', () => {
  const main = read('src/main/main.js');
  assert.match(main, /function resizeEmulatorForFrame/);
  assert.match(main, /resizeEmulatorForFrame\(saved\.deviceFrame\)/);
  // content size so title bars never eat the bezel; aspect lock
  // cleared before programmatic resize (WMs refuse otherwise), then
  // size+position in one setBounds with the title bar excluded from
  // both the size and the re-locked aspect ratio
  assert.match(main, /useContentSize: true/);
  assert.match(main, /setAspectRatio\(0\)/);
  assert.match(main, /emuWin\.setBounds\(\{ x, y, width, height \}\)/);
  assert.match(main, /setAspectRatio\(size\.width \/ size\.height, \{ width: extraW, height: extraH \}\)/);
});

test('frame applies in windowed mode, not only fullscreen', () => {
  const main = read('src/main/main.js');
  // resize is verified and retried if the WM refused/coalesced it
  assert.match(main, /Math\.abs\(nw - size\.width\) > 2/);
  assert.match(main, /applyEmulatorSize\(size, attempt \+ 1, seq\)/);
  // a frame picked while fullscreen/maximized/minimized is deferred
  // and landed when the window is windowed again
  assert.match(main, /emuWin\.isFullScreen\(\) \|\| emuWin\.isMaximized\(\) \|\| emuWin\.isMinimized\(\)/);
  assert.match(main, /pendingEmuSize = size/);
  for (const ev of ['leave-full-screen', 'unmaximize', 'restore'])
    assert.match(main, new RegExp(`emuWin\\.on\\('${ev}', reapplyEmulatorFrameSize\\)`));
  assert.match(main, /function reapplyEmulatorFrameSize/);
  // panel fullscreen/always-on-top act on the emulator window (the
  // mirroring surface the panel docks beside), not the main window
  assert.match(main, /const target = \(emuWin && !emuWin\.isDestroyed\(\)\) \? emuWin/);
  assert.match(main, /target\.setFullScreen\(!target\.isFullScreen\(\)\)/);
  assert.doesNotMatch(main, /win\.setFullScreen/);
  // frame morphs instantly in the emulator (no preview transition)
  assert.match(read('src/renderer/emulator.css'), /transition: none;/);
});

test('default emulator size shows full frame for every model', () => {
  const { emulatorContentSize, FRAME_RATIO } = require('../src/core/emulator-size');
  for (const area of [{ width: 1920, height: 1040 }, { width: 1366, height: 728 }, { width: 1280, height: 800 }]) {
    for (const frame of Object.keys(FRAME_RATIO)) {
      const { width, height } = emulatorContentSize({ frame, workArea: area });
      assert.ok(height <= area.height - 40, `${frame} height fits`);
      assert.ok(width <= area.width - 100, `${frame} width leaves panel room`);
      assert.ok(height >= 600, `${frame} opens tall, not tiny (${height})`);
      // frame inside window keeps its ratio with margin around it
      const inner = (width - 28) / (height - 28);
      assert.ok(Math.abs(inner - FRAME_RATIO[frame]) < 0.02, `${frame} ratio ${inner}`);
    }
  }
  // frame change from a shrunk window restores full height
  const shrunk = emulatorContentSize({ frame: 'fold', workArea: { width: 1920, height: 1040 }, preferredHeight: 860 });
  assert.ok(shrunk.width > 640, 'fold opens wide');
});
