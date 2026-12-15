'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { dockBounds, panelVisibility, PANEL_WIDTH } = require('../src/core/panel');

const work = { x: 0, y: 0, width: 1920, height: 1040 };

test('panel docks to the right of the mirroring window', () => {
  const b = dockBounds({ x: 100, y: 80, width: 1200, height: 800 }, work);
  assert.equal(b.side, 'right');
  assert.equal(b.x, 100 + 1200 + 8);
  assert.equal(b.y, 80);
  assert.equal(b.width, PANEL_WIDTH);
});

test('panel docks left when right side has no room', () => {
  const b = dockBounds({ x: 700, y: 40, width: 1200, height: 800 }, work);
  assert.equal(b.side, 'left');
  assert.equal(b.x, 700 - PANEL_WIDTH - 8);
});

test('panel stays inside the work area', () => {
  const b = dockBounds({ x: -50, y: 900, width: 2000, height: 800 }, work, PANEL_WIDTH, 720);
  assert.ok(b.x >= 0 && b.x + b.width <= work.width);
  assert.ok(b.y >= 0 && b.y + b.height <= work.height);
});

test('panel is visible and on top only while the emulator is focused', () => {
  assert.deepEqual(panelVisibility({ emuFocused: true }), { visible: true, alwaysOnTop: true });
  assert.deepEqual(panelVisibility({ emuFocused: false }), { visible: false, alwaysOnTop: false });
  assert.deepEqual(panelVisibility({}), { visible: false, alwaysOnTop: false });
});

test('clicking the panel itself keeps it visible', () => {
  assert.deepEqual(panelVisibility({ panelFocused: true }), { visible: true, alwaysOnTop: true });
});

test('panel hides when the main window or another app takes focus', () => {
  assert.equal(panelVisibility({ emuFocused: true, mainFocused: true }).visible, false);
  assert.equal(panelVisibility({ panelFocused: true, mainFocused: true }).visible, false);
  assert.equal(panelVisibility({ emuFocused: true, appFocused: false }).visible, false);
});

test('panel hides when the emulator is minimized or hidden', () => {
  assert.equal(panelVisibility({ emuFocused: true, emuMinimized: true }).visible, false);
  assert.equal(panelVisibility({ panelFocused: true, emuMinimized: true }).visible, false);
  assert.equal(panelVisibility({ emuFocused: true, emuVisible: false }).visible, false);
});
