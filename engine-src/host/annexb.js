'use strict';

/**
 * H.264 Annex-B helpers for feeding an Electron WebCodecs decoder.
 *
 * The device server sends each access unit as Annex-B: NAL units
 * separated by start codes (00 00 01, optionally preceded by an
 * extra zero byte: 00 00 00 01). WebCodecs, when configured with an
 * avcC `description`, instead wants length-prefixed NAL units
 * ("avcC format") and the SPS/PPS moved into that description.
 * These helpers convert between the two and pull the parameter
 * sets out. Everything here is pure buffer manipulation — no state.
 *
 * Convention: splitAnnexB returns NAL units WITHOUT their start
 * codes, and extractSpsPps does the same. Functions that accept a
 * single NAL unit (nalType, avcCFromSpsPps) tolerate a leading
 * start code so callers do not have to care which form they hold.
 */

// NAL unit types (nal_unit_type, low 5 bits of the NAL header byte).
const NAL_TYPE = Object.freeze({
  SLICE: 1, // coded slice of a non-IDR picture
  IDR: 5, // coded slice of an IDR (keyframe) picture
  SEI: 6,
  SPS: 7,
  PPS: 8,
  AUD: 9, // access unit delimiter
});

function toBuffer(input, name) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError(`${name} must be a Buffer or Uint8Array`);
}

/**
 * Find every start code in `buf`.
 * Returns [{start, dataStart}] where `start` is the index of the
 * first zero of the start code and `dataStart` is where the NAL
 * header byte begins. The four-byte form is preferred when both
 * match, so the extra zero is not left dangling on the previous NAL.
 */
function findStartCodes(buf) {
  const found = [];
  let i = 0;
  while (i + 2 < buf.length) {
    if (buf[i] === 0 && buf[i + 1] === 0) {
      if (buf[i + 2] === 1) {
        found.push({ start: i, dataStart: i + 3 });
        i += 3;
        continue;
      }
      if (buf[i + 2] === 0 && i + 3 < buf.length && buf[i + 3] === 1) {
        found.push({ start: i, dataStart: i + 4 });
        i += 4;
        continue;
      }
    }
    i += 1;
  }
  return found;
}

/**
 * Split an Annex-B buffer into NAL units (start codes removed).
 * Bytes before the first start code are ignored. Zero bytes that
 * pad the gap before a start code (leading_zero_8bits / trailing
 * zeros) are not included in the preceding NAL. Empty NALs (two
 * start codes back to back) are skipped. Returns [] when there is
 * no start code at all.
 *
 * The returned buffers are copies, safe to retain.
 */
function splitAnnexB(buffer) {
  const buf = toBuffer(buffer, 'buffer');
  const codes = findStartCodes(buf);
  const units = [];
  for (let k = 0; k < codes.length; k += 1) {
    const from = codes[k].dataStart;
    let to = k + 1 < codes.length ? codes[k + 1].start : buf.length;
    // Strip zero padding that precedes the next start code; a real
    // NAL never needs trailing zero bytes (rbsp trailing bits end
    // in a 1 bit), so this cannot eat meaningful data. For the
    // final NAL there is no following start code to disambiguate,
    // so its bytes are kept exactly as sent.
    if (k + 1 < codes.length) {
      while (to > from && buf[to - 1] === 0) to -= 1;
    }
    if (to > from) units.push(Buffer.from(buf.subarray(from, to)));
  }
  return units;
}

/** Strip one leading start code if present. */
function stripStartCode(nal) {
  const buf = toBuffer(nal, 'nal');
  if (buf.length >= 4 && buf[0] === 0 && buf[1] === 0 && buf[2] === 0 && buf[3] === 1) {
    return buf.subarray(4);
  }
  if (buf.length >= 3 && buf[0] === 0 && buf[1] === 0 && buf[2] === 1) {
    return buf.subarray(3);
  }
  return buf;
}

/**
 * NAL unit type of a single NAL (with or without start code),
 * or -1 for an empty buffer.
 */
function nalType(nal) {
  const buf = stripStartCode(nal);
  if (buf.length === 0) return -1;
  return buf[0] & 0x1f;
}

function asUnits(input) {
  // Accept either a raw Annex-B buffer or an already-split array.
  if (Array.isArray(input)) return input.map((u) => stripStartCode(u));
  return splitAnnexB(input);
}

/**
 * True when the access unit contains an IDR slice, i.e. it can be
 * decoded without reference to earlier frames. Accepts a raw
 * Annex-B buffer or an array of NAL units.
 */
function isKeyFrameAU(input) {
  return asUnits(input).some((unit) => unit.length > 0 && (unit[0] & 0x1f) === NAL_TYPE.IDR);
}

/**
 * First SPS and first PPS in the input, as Buffers without start
 * codes; either is null when absent. Accepts a raw Annex-B buffer
 * or an array of NAL units.
 */
function extractSpsPps(input) {
  let sps = null;
  let pps = null;
  for (const unit of asUnits(input)) {
    if (unit.length === 0) continue;
    const type = unit[0] & 0x1f;
    if (type === NAL_TYPE.SPS && sps === null) sps = Buffer.from(unit);
    else if (type === NAL_TYPE.PPS && pps === null) pps = Buffer.from(unit);
    if (sps && pps) break;
  }
  return { sps, pps };
}

function checkedParameterSet(input, expectedType, name) {
  const buf = stripStartCode(input);
  if (buf.length === 0 || (buf[0] & 0x1f) !== expectedType) {
    throw new TypeError(`${name} is not a NAL unit of type ${expectedType}`);
  }
  if (buf.length > 0xffff) throw new RangeError(`${name} is too large (${buf.length} bytes)`);
  return buf;
}

/**
 * Build an AVCDecoderConfigurationRecord (the avcC box body) from
 * one SPS and one PPS, for use as the `description` in a WebCodecs
 * VideoDecoderConfig. Layout (ISO/IEC 14496-15):
 *
 *   configurationVersion        1 byte  = 1
 *   AVCProfileIndication        1 byte  = sps[1]
 *   profile_compatibility       1 byte  = sps[2]
 *   AVCLevelIndication          1 byte  = sps[3]
 *   6 bits reserved + lengthSizeMinusOne (3 => 4-byte lengths)
 *   3 bits reserved + numOfSequenceParameterSets (1)
 *   sequenceParameterSetLength  uint16, then the SPS bytes
 *   numOfPictureParameterSets   1 byte  = 1
 *   pictureParameterSetLength   uint16, then the PPS bytes
 */
function avcCFromSpsPps(spsInput, ppsInput) {
  const sps = checkedParameterSet(spsInput, NAL_TYPE.SPS, 'sps');
  const pps = checkedParameterSet(ppsInput, NAL_TYPE.PPS, 'pps');
  if (sps.length < 4) {
    throw new TypeError('sps is too short to contain profile/level bytes');
  }
  const out = Buffer.allocUnsafe(11 + sps.length + pps.length);
  let o = 0;
  out[o++] = 1; // configurationVersion
  out[o++] = sps[1]; // AVCProfileIndication
  out[o++] = sps[2]; // profile_compatibility
  out[o++] = sps[3]; // AVCLevelIndication
  out[o++] = 0xfc | 3; // reserved bits + lengthSizeMinusOne = 3
  out[o++] = 0xe0 | 1; // reserved bits + one SPS
  out.writeUInt16BE(sps.length, o); o += 2;
  sps.copy(out, o); o += sps.length;
  out[o++] = 1; // one PPS
  out.writeUInt16BE(pps.length, o); o += 2;
  pps.copy(out, o); o += pps.length;
  return out;
}

/**
 * WebCodecs codec string for an SPS, e.g. "avc1.640028"
 * (profile, compatibility, level as hex). Accepts the SPS with or
 * without a start code.
 */
function codecStringFromSps(spsInput) {
  const sps = checkedParameterSet(spsInput, NAL_TYPE.SPS, 'sps');
  if (sps.length < 4) throw new TypeError('sps is too short to contain profile/level bytes');
  const hex = (b) => b.toString(16).padStart(2, '0');
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}

/**
 * Convert an Annex-B access unit to avcC format: each NAL unit
 * prefixed with its length as a 4-byte big-endian integer. This is
 * the chunk format WebCodecs expects when the decoder was
 * configured with an avcC description. Throws when the input
 * contains no NAL units, since silently emitting an empty chunk
 * would mask an upstream bug.
 */
function annexBToAvcc(buffer) {
  const units = splitAnnexB(buffer);
  if (units.length === 0) {
    throw new TypeError('input contains no Annex-B NAL units (no start codes found)');
  }
  let total = 0;
  for (const unit of units) total += 4 + unit.length;
  const out = Buffer.allocUnsafe(total);
  let o = 0;
  for (const unit of units) {
    out.writeUInt32BE(unit.length, o); o += 4;
    unit.copy(out, o); o += unit.length;
  }
  return out;
}

module.exports = {
  NAL_TYPE,
  splitAnnexB,
  nalType,
  isKeyFrameAU,
  extractSpsPps,
  avcCFromSpsPps,
  codecStringFromSps,
  annexBToAvcc,
};
