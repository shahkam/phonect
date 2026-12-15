'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  NAL_TYPE,
  splitAnnexB,
  nalType,
  isKeyFrameAU,
  extractSpsPps,
  avcCFromSpsPps,
  codecStringFromSps,
  annexBToAvcc,
} = require('../annexb');

// Realistic parameter sets (profile High, level 4.0 => avc1.640028).
const SPS = Buffer.from([0x67, 0x64, 0x00, 0x28, 0xac, 0x2b, 0x40, 0x78, 0x02, 0x27, 0xe5, 0x84]);
const PPS = Buffer.from([0x68, 0xeb, 0xe3, 0xcb, 0x22, 0xc0]);
const IDR = Buffer.from([0x65, 0x88, 0x84, 0x00, 0x33, 0xff]);
const SLICE = Buffer.from([0x41, 0x9a, 0x22, 0x11]);
const AUD = Buffer.from([0x09, 0x10]);
const SEI = Buffer.from([0x06, 0xff, 0x04, 0x03, 0x02]);

const sc3 = (nal) => Buffer.concat([Buffer.from([0, 0, 1]), nal]);
const sc4 = (nal) => Buffer.concat([Buffer.from([0, 0, 0, 1]), nal]);

test('splitAnnexB handles 3- and 4-byte start codes and strips them', () => {
  const au = Buffer.concat([sc4(AUD), sc3(SPS), sc4(PPS), sc3(IDR)]);
  const units = splitAnnexB(au);
  assert.deepEqual(units, [AUD, SPS, PPS, IDR]);
  assert.deepEqual(units.map((u) => nalType(u)), [9, 7, 8, 5]);
});

test('splitAnnexB ignores leading garbage and zero padding', () => {
  const au = Buffer.concat([
    Buffer.from([0xde, 0xad]),
    sc3(SPS),
    Buffer.from([0, 0, 0]), // leading zeros before the next start code
    sc3(PPS),
  ]);
  assert.deepEqual(splitAnnexB(au), [SPS, PPS]);
});

test('splitAnnexB on empty / start-code-free input returns []', () => {
  assert.deepEqual(splitAnnexB(Buffer.alloc(0)), []);
  assert.deepEqual(splitAnnexB(Buffer.from([1, 2, 3, 4])), []);
  assert.deepEqual(splitAnnexB(sc3(Buffer.alloc(0))), []);
});

test('splitAnnexB does not split on emulation-prevention bytes', () => {
  // 00 00 03 01 inside a NAL is data (emulation prevention), not a
  // start code; only 00 00 01 / 00 00 00 01 delimit.
  const nal = Buffer.from([0x65, 0x00, 0x00, 0x03, 0x01, 0x00, 0x00, 0x03, 0x00, 0x42]);
  assert.deepEqual(splitAnnexB(sc4(nal)), [nal]);
});

test('nalType tolerates a start code and empty input', () => {
  assert.equal(nalType(SPS), NAL_TYPE.SPS);
  assert.equal(nalType(sc4(IDR)), NAL_TYPE.IDR);
  assert.equal(nalType(sc3(PPS)), NAL_TYPE.PPS);
  assert.equal(nalType(Buffer.alloc(0)), -1);
  // forbidden_zero_bit / nal_ref_idc bits are masked off.
  assert.equal(nalType(Buffer.from([0xe7, 0x00])), NAL_TYPE.SPS);
});

test('isKeyFrameAU detects IDR in buffer and array forms', () => {
  assert.equal(isKeyFrameAU(Buffer.concat([sc4(SPS), sc4(PPS), sc4(IDR)])), true);
  assert.equal(isKeyFrameAU(Buffer.concat([sc4(AUD), sc4(SLICE)])), false);
  assert.equal(isKeyFrameAU([SEI, IDR]), true);
  assert.equal(isKeyFrameAU([SLICE]), false);
  assert.equal(isKeyFrameAU(Buffer.alloc(0)), false);
});

test('extractSpsPps returns first SPS/PPS or nulls', () => {
  const config = Buffer.concat([sc4(SPS), sc3(PPS), sc4(IDR)]);
  assert.deepEqual(extractSpsPps(config), { sps: SPS, pps: PPS });
  assert.deepEqual(extractSpsPps([IDR]), { sps: null, pps: null });
  assert.deepEqual(extractSpsPps(sc4(SPS)), { sps: SPS, pps: null });
  assert.deepEqual(extractSpsPps(Buffer.alloc(0)), { sps: null, pps: null });
});

test('avcCFromSpsPps builds the exact AVCDecoderConfigurationRecord', () => {
  const avcC = avcCFromSpsPps(SPS, PPS);
  const expected = Buffer.concat([
    Buffer.from([
      0x01, // configurationVersion
      0x64, 0x00, 0x28, // profile / compatibility / level from SPS
      0xff, // reserved + lengthSizeMinusOne = 3 (4-byte lengths)
      0xe1, // reserved + one SPS
      0x00, SPS.length,
    ]),
    SPS,
    Buffer.from([0x01, 0x00, PPS.length]), // one PPS + length
    PPS,
  ]);
  assert.deepEqual(avcC, expected);
  // Start-code-prefixed inputs are accepted too.
  assert.deepEqual(avcCFromSpsPps(sc4(SPS), sc3(PPS)), expected);
});

test('avcCFromSpsPps validates parameter set types', () => {
  assert.throws(() => avcCFromSpsPps(PPS, PPS), TypeError);
  assert.throws(() => avcCFromSpsPps(SPS, IDR), TypeError);
  assert.throws(() => avcCFromSpsPps(Buffer.from([0x67, 0x64]), PPS), TypeError);
});

test('codecStringFromSps formats avc1.PPCCLL', () => {
  assert.equal(codecStringFromSps(SPS), 'avc1.640028');
  assert.equal(codecStringFromSps(sc4(SPS)), 'avc1.640028');
});

test('annexBToAvcc length-prefixes every NAL unit', () => {
  const au = Buffer.concat([sc4(SPS), sc3(PPS), sc4(IDR)]);
  const avcc = annexBToAvcc(au);
  const expected = Buffer.concat([
    Buffer.from([0, 0, 0, SPS.length]), SPS,
    Buffer.from([0, 0, 0, PPS.length]), PPS,
    Buffer.from([0, 0, 0, IDR.length]), IDR,
  ]);
  assert.deepEqual(avcc, expected);

  // Walking the length prefixes recovers exactly the original NALs.
  const recovered = [];
  let offset = 0;
  while (offset < avcc.length) {
    const len = avcc.readUInt32BE(offset);
    recovered.push(avcc.subarray(offset + 4, offset + 4 + len));
    offset += 4 + len;
  }
  assert.deepEqual(recovered.map((b) => Buffer.from(b)), [SPS, PPS, IDR]);
});

test('annexBToAvcc refuses input with no NAL units', () => {
  assert.throws(() => annexBToAvcc(Buffer.alloc(0)), TypeError);
  assert.throws(() => annexBToAvcc(Buffer.from([9, 9, 9])), TypeError);
});
