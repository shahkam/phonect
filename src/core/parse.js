'use strict';

/** Parse `adb devices -l` output. */
function parseDevices(output) {
  const devices = [];
  for (const rawLine of String(output || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('List of devices')) continue;
    if (line.startsWith('*')) continue; // daemon chatter
    const match = line.match(/^(\S+)\s+(\S+)(?:\s+(.*))?$/);
    if (!match) continue;
    const [, serial, state, rest = ''] = match;
    const props = {};
    for (const pair of rest.split(/\s+/)) {
      const idx = pair.indexOf(':');
      if (idx > 0) props[pair.slice(0, idx)] = pair.slice(idx + 1);
    }
    devices.push({
      serial,
      state,
      transport: serial.includes(':') ? 'wifi' : 'usb',
      model: (props.model || '').replace(/_/g, ' '),
      product: props.product || '',
      device: props.device || ''
    });
  }
  return devices;
}

/** Parse `dumpsys battery` output. */
function parseBattery(output) {
  const text = String(output || '');
  const level = text.match(/level:\s*(\d+)/);
  const status = text.match(/status:\s*(\d+)/);
  const temp = text.match(/temperature:\s*(\d+)/);
  return {
    level: level ? Number(level[1]) : null,
    // 2 = charging, 5 = full
    charging: status ? [2, 5].includes(Number(status[1])) : false,
    temperature: temp ? Number(temp[1]) / 10 : null
  };
}

/** Parse `getprop` output (key: [value] lines). */
function parseProps(output) {
  const props = {};
  for (const line of String(output || '').split(/\r?\n/)) {
    const match = line.match(/^\[([^\]]+)\]:\s*\[(.*)\]$/);
    if (match) props[match[1]] = match[2];
  }
  return props;
}

function summarizeProps(props) {
  return {
    manufacturer: props['ro.product.manufacturer'] || '',
    model: props['ro.product.model'] || '',
    android: props['ro.build.version.release'] || '',
    sdk: props['ro.build.version.sdk'] || '',
    abi: props['ro.product.cpu.abi'] || ''
  };
}

/** Extract a version string from the mirroring engine `--version` / `adb version`. */
function parseVersion(output) {
  const match = String(output || '').match(/(\d+\.\d+(?:\.\d+)?)/);
  return match ? match[1] : '';
}

module.exports = { parseDevices, parseBattery, parseProps, summarizeProps, parseVersion };
