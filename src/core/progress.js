'use strict';

/* Pure helpers for download / transfer progress reporting. */

function formatBytes(bytes) {
  if (bytes == null) return '—';
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${unit}`;
}

function percentOf(received, total) {
  const r = Number(received);
  const t = Number(total);
  if (!Number.isFinite(r) || !Number.isFinite(t) || t <= 0) return null;
  return Math.max(0, Math.min(100, (r / t) * 100));
}

/**
 * Snapshot with percent, average speed and ETA.
 * total may be null/0 when the source gives no size (indeterminate).
 */
function progressSnapshot({ received = 0, total = null, startedAt, now = Date.now() } = {}) {
  const percent = percentOf(received, total);
  const elapsedSec = startedAt != null ? Math.max(0.001, (now - startedAt) / 1000) : null;
  const speedBps = elapsedSec && received > 0 ? received / elapsedSec : null;
  const etaSec = speedBps && total && total > received
    ? (total - received) / speedBps : null;
  return { received, total: total || null, percent, speedBps, etaSec };
}

function formatEta(sec) {
  if (sec == null || !Number.isFinite(sec)) return '—';
  if (sec < 60) return `${Math.max(1, Math.round(sec))}s left`;
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}m ${String(s).padStart(2, '0')}s left`;
}

/** Parse a `PHONECT_PROGRESS {json}` progress line. */
function parseProgressLine(line) {
  const text = String(line || '').trim();
  if (!text.startsWith('PHONECT_PROGRESS ')) return null;
  try {
    const data = JSON.parse(text.slice('PHONECT_PROGRESS '.length));
    return data && typeof data === 'object' ? data : null;
  } catch { return null; }
}

/** Parse adb push/install percentage output like `[ 45%] /sdcard/...`. */
function parseAdbPercent(chunk) {
  const matches = [...String(chunk || '').matchAll(/\[\s*(\d{1,3})%\]/g)];
  if (!matches.length) return null;
  return Math.max(0, Math.min(100, Number(matches[matches.length - 1][1])));
}

module.exports = { formatBytes, percentOf, progressSnapshot, formatEta, parseProgressLine, parseAdbPercent };
