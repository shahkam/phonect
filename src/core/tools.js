'use strict';

/**
 * Pure builder for emulator-style device tools.
 * Returns { args } for `adb -s <serial> ...`, or { error } / { note }
 * for actions that are device-dependent and must not be faked.
 */
function clamp(n, lo, hi, fallback) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

function buildToolArgs(serial, action, value) {
  const shell = (...args) => ({ args: ['-s', serial, 'shell', ...args] });
  switch (action) {
    case 'rotate': {
      // Toggle: numeric value locks that rotation; 'auto'/null/false
      // deactivates the lock, returning to portrait + auto-rotate.
      if (value === 'auto' || value == null || value === false) {
        return { args: ['-s', serial, 'shell',
          'settings put system user_rotation 0; ' +
          'settings put system accelerometer_rotation 1'] };
      }
      const rot = clamp(value, 0, 3, 0);
      return { args: ['-s', serial, 'shell',
        'settings put system accelerometer_rotation 0; ' +
        `settings put system user_rotation ${rot}`] };
    }
    case 'autoRotate':
      return shell('settings', 'put', 'system', 'accelerometer_rotation', value ? '1' : '0');
    case 'volumeUp': return shell('input', 'keyevent', '24');
    case 'volumeDown': return shell('input', 'keyevent', '25');
    case 'mute': return shell('input', 'keyevent', '164');
    case 'brightness': {
      const level = Math.round(clamp(value, 1, 100, 60) * 2.55);
      return { args: ['-s', serial, 'shell',
        'settings put system screen_brightness_mode 0; ' +
        `settings put system screen_brightness ${level}`] };
    }
    case 'wifi': return shell('svc', 'wifi', value ? 'enable' : 'disable');
    case 'mobileData': return shell('svc', 'data', value ? 'enable' : 'disable');
    case 'airplane':
      return { args: ['-s', serial, 'shell',
        `cmd connectivity airplane-mode ${value ? 'enable' : 'disable'}`],
        note: 'Airplane mode via adb needs Android 13+; older phones may refuse it.' };
    case 'bluetooth':
      return { args: ['-s', serial, 'shell',
        `cmd bluetooth_manager ${value ? 'enable' : 'disable'}`],
        note: 'Bluetooth toggle is device-dependent; some phones refuse it over adb.' };
    case 'batterySaver':
      return shell('settings', 'put', 'global', 'low_power', value ? '1' : '0');
    case 'locationSettings':
      return shell('am', 'start', '-a', 'android.settings.LOCATION_SOURCE_SETTINGS');
    case 'gps': {
      const lat = clamp(value && value.lat, -90, 90, NaN);
      const lon = clamp(value && value.lon, -180, 180, NaN);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return { error: 'Enter a valid latitude and longitude.' };
      }
      if (/^emulator-/.test(serial)) {
        return { args: ['-s', serial, 'emu', 'geo', 'fix', String(lon), String(lat)] };
      }
      return {
        error: 'GPS spoofing needs a mock-location app on a real phone. ' +
          'Install one, set it as the mock location app in Developer options, ' +
          'then set coordinates there. (adb emu geo only works on emulators.)'
      };
    }
    default:
      return { error: `Unknown tool: ${action}` };
  }
}

module.exports = { buildToolArgs };
