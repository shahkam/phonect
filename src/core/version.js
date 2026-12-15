'use strict';

/** Compare two dotted version strings. Returns -1, 0 or 1. */
function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

function isUpdateAvailable(current, latest) {
  return Boolean(latest) && compareVersions(latest, current) > 0;
}

function pickLatest(versions) {
  return (versions || []).filter(Boolean)
    .map((x) => String(x).replace(/^v/, ''))
    .sort(compareVersions).pop() || '';
}

module.exports = { compareVersions, isUpdateAvailable, pickLatest };
