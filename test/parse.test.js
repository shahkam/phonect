'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDevices, parseBattery, parseProps, summarizeProps, parseVersion } = require('../src/core/parse');

test('parses usb and wifi devices', () => {
  const out = [
    'List of devices attached',
    'R5CX41ABCDE            device product:e1sxxx model:SM_G991B device:e1s transport_id:1',
    '192.168.1.42:5555      device product:panther model:Pixel_7 device:panther transport_id:2',
    ''
  ].join('\n');
  const devices = parseDevices(out);
  assert.equal(devices.length, 2);
  assert.equal(devices[0].transport, 'usb');
  assert.equal(devices[0].model, 'SM G991B');
  assert.equal(devices[1].transport, 'wifi');
  assert.equal(devices[1].model, 'Pixel 7');
});

test('unauthorized and offline states survive parsing', () => {
  const devices = parseDevices('List of devices attached\nABC unauthorized\nDEF offline\n');
  assert.deepEqual(devices.map((d) => d.state), ['unauthorized', 'offline']);
});

test('daemon chatter and empty output are ignored', () => {
  assert.deepEqual(parseDevices(''), []);
  assert.deepEqual(parseDevices('* daemon started successfully\nList of devices attached\n'), []);
});

test('battery level and charging', () => {
  const battery = parseBattery('AC powered: false\n  status: 2\n  level: 86\n  temperature: 285\n');
  assert.equal(battery.level, 86);
  assert.equal(battery.charging, true);
  assert.equal(battery.temperature, 28.5);
  assert.equal(parseBattery('').level, null);
});

test('getprop summary', () => {
  const props = parseProps([
    '[ro.product.manufacturer]: [Google]',
    '[ro.product.model]: [Pixel 9]',
    '[ro.build.version.release]: [15]',
    '[ro.build.version.sdk]: [35]'
  ].join('\n'));
  const summary = summarizeProps(props);
  assert.equal(summary.manufacturer, 'Google');
  assert.equal(summary.model, 'Pixel 9');
  assert.equal(summary.android, '15');
});

test('version extraction', () => {
  assert.equal(parseVersion('scrcpy 3.1 <https://github.com/Genymobile/scrcpy>'), '3.1');
  assert.equal(parseVersion('Android Debug Bridge version 1.0.41'), '1.0.41');
  assert.equal(parseVersion('no version here'), '');
});
