'use strict';

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm'
];

function pickRecordingMime(isTypeSupported) {
  if (typeof isTypeSupported !== 'function') return '';
  return MIME_CANDIDATES.find((mime) => {
    try { return isTypeSupported(mime); } catch { return false; }
  }) || '';
}

function extensionForMime(mime) {
  return String(mime || '').includes('mp4') ? 'mp4' : 'webm';
}

function recordingFilename(date = new Date(), mime = '') {
  const stamp = date.toISOString().replace(/[:.]/g, '-');
  return `phonect-${stamp}.${extensionForMime(mime)}`;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, '0');
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
}

/** Loop guard for clipboard sync: remembers last value in each direction. */
class ClipboardSyncGuard {
  constructor() { this.last = null; }
  shouldSendToDevice(text) {
    if (typeof text !== 'string' || text === this.last) return false;
    this.last = text; return true;
  }
  shouldApplyFromDevice(text) {
    if (typeof text !== 'string' || text === this.last) return false;
    this.last = text; return true;
  }
  reset() { this.last = null; }
}

module.exports = { MIME_CANDIDATES, pickRecordingMime, extensionForMime, recordingFilename, formatDuration, ClipboardSyncGuard };
