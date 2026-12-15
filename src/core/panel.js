'use strict';

/**
 * Pure docking math for the emulator panel window: place it beside the
 * mirroring window (right side preferred, left if it does not fit),
 * clamped inside the display work area.
 */
const PANEL_WIDTH = 64;
const PANEL_DRAWER_WIDTH = 304;
const PANEL_GAP = 8;

function dockBounds(winBounds, workArea, panelWidth = PANEL_WIDTH, panelHeight = 720) {
  const height = Math.min(panelHeight, workArea.height);
  let x = winBounds.x + winBounds.width + PANEL_GAP;
  let side = 'right';
  if (x + panelWidth > workArea.x + workArea.width) {
    x = winBounds.x - panelWidth - PANEL_GAP;
    side = 'left';
  }
  x = Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - panelWidth));
  const y = Math.max(workArea.y,
    Math.min(winBounds.y, workArea.y + workArea.height - height));
  return { x: Math.round(x), y: Math.round(y), width: panelWidth, height: Math.round(height), side };
}

/**
 * The panel belongs to the emulator window: it is visible (and
 * always-on-top) only while the emulator — or the panel itself, when
 * the user clicks a tool or types in a drawer — is the active window.
 * Focusing the main window or another app, or minimizing/hiding the
 * emulator, hides the panel instead of leaving it floating over
 * unrelated windows.
 */
function panelVisibility(state = {}) {
  const emulatorUsable = !state.emuMinimized && state.emuVisible !== false;
  const active = emulatorUsable && !state.mainFocused && state.appFocused !== false &&
    Boolean(state.emuFocused || state.panelFocused);
  return { visible: active, alwaysOnTop: active };
}

module.exports = { dockBounds, panelVisibility, PANEL_WIDTH, PANEL_DRAWER_WIDTH, PANEL_GAP };
