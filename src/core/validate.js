'use strict';

const SERIAL_RE = /^[A-Za-z0-9._:\-\[\]]{1,128}$/;
const HOST_RE = /^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

function isSerial(value) {
  return typeof value === 'string' && SERIAL_RE.test(value.trim());
}

function isHost(value) {
  if (typeof value !== 'string') return false;
  const host = value.trim();
  if (!host) return false;
  // IPv4
  const parts = host.split('.');
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    return parts.every((p) => Number(p) <= 255);
  }
  return HOST_RE.test(host);
}

function isPort(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

function isPairingCode(value) {
  return typeof value === 'string' && /^\d{6}$/.test(value.trim());
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function oneOf(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback;
}

module.exports = { isSerial, isHost, isPort, isPairingCode, clampInt, oneOf };
