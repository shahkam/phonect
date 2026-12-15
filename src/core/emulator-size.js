'use strict';

/* Emulator window sizing: the window is sized FROM the frame model,
   so the full frame (bezel + camera/island + side buttons) is visible
   at the default size with no manual enlarging. Sizes are CONTENT
   sizes (useContentSize), so OS title bars never eat into the frame.
   The renderer mirrors these ratios in emulator.css (--ratio). */
const FRAME_RATIO = {
  aurora: 0.46, slab: 0.45, island: 0.47,
  fold: 0.8, tablet: 0.76, frameless: 0.46
};
const MARGIN = 28; // breathing room around the frame inside the window
const PANEL_RESERVE = 120; // keep room for the docked panel beside it

function frameRatio(frame) {
  return FRAME_RATIO[frame] || FRAME_RATIO.aurora;
}

/**
 * Content size for the emulator window.
 * @param {object} o
 * @param {string} o.frame frame model id
 * @param {{width:number,height:number}} o.workArea display work area
 * @param {number} [o.streamRatio] live stream w/h; wide frames win
 * @param {number} [o.preferredHeight] keep current height on frame change
 */
function emulatorContentSize({ frame, workArea, streamRatio, preferredHeight }) {
  const ratio = Math.max(frameRatio(frame),
    streamRatio && streamRatio > 1 ? Math.min(streamRatio, 1.9) : 0);
  const maxH = Math.max(420, workArea.height - 48);
  const maxW = Math.max(280, workArea.width - PANEL_RESERVE);
  let height = Math.min(preferredHeight || 860, maxH);
  let width = Math.round((height - MARGIN) * ratio) + MARGIN;
  if (width > maxW) {
    width = maxW;
    height = Math.round((width - MARGIN) / ratio) + MARGIN;
  }
  // Never open tiny: on normal displays the frame gets a tall window
  // even if a previous manual shrink left preferredHeight small.
  if (!preferredHeight && height < Math.min(720, maxH)) {
    height = Math.min(720, maxH);
    width = Math.round((height - MARGIN) * ratio) + MARGIN;
    if (width > maxW) { width = maxW; height = Math.round((width - MARGIN) / ratio) + MARGIN; }
  }
  return { width: Math.round(width), height: Math.round(height), ratio };
}

module.exports = { FRAME_RATIO, MARGIN, frameRatio, emulatorContentSize };
