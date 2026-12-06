const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const UINT32_MAX = 0xffffffff;

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('Expected Uint8Array or ArrayBuffer');
}

function writeAscii(target, offset, str) {
  for (let i = 0; i < str.length; i++) {
    target[offset + i] = str.charCodeAt(i) & 0xff;
  }
}

function readAscii(bytes, offset, length = 4) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function concatBytes(parts) {
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    total += parts[i].byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    out.set(parts[i], offset);
    offset += parts[i].byteLength;
  }
  return out;
}

function makeAtom(type, ...parts) {
  const payload = parts.length === 1 ? parts[0] : concatBytes(parts);
  const out = new Uint8Array(8 + payload.byteLength);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint32(0, out.byteLength, false);
  writeAscii(out, 4, type);
  out.set(payload, 8);
  return out;
}

function makeFullAtom(type, version, flags, ...parts) {
  const vf = new Uint8Array(4);
  vf[0] = version & 0xff;
  vf[1] = (flags >>> 16) & 0xff;
  vf[2] = (flags >>> 8) & 0xff;
  vf[3] = flags & 0xff;
  return makeAtom(type, vf, ...parts);
}

function makeUnityMatrix() {
  const m = new Uint8Array(36);
  const view = new DataView(m.buffer);
  view.setUint32(0, 0x00010000, false);
  view.setUint32(16, 0x00010000, false);
  view.setUint32(32, 0x40000000, false);
  return m;
}

function writeUint64BE(view, offset, value) {
  const hi = Math.floor(value / 0x100000000);
  const lo = value >>> 0;
  view.setUint32(offset, hi >>> 0, false);
  view.setUint32(offset + 4, lo, false);
}

function readUint64BE(view, offset) {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 0x100000000 + lo;
}

function isPngSignature(bytes) {
  if (!bytes || bytes.byteLength < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Converts a CFR framePlan (from buildExportFramePlan) into a zero-copy
 * PNG-in-MOV schedule: only frames with needsRedraw=true are encoded as unique
 * PNGs, while static hold frames reference the previous unique PNG offset.
 */
export function buildMovSampleSchedule(framePlan, fps = 30) {
  if (!Array.isArray(framePlan) || framePlan.length === 0) {
    return {
      timescale: 30000,
      uniqueIndices: [],
      samplePngIndices: new Uint32Array(0),
      sampleDurations: new Uint32Array(0)
    };
  }

  const safeFps = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 30;
  const timescale = safeFps * 1000;
  const uniqueIndices = [];
  const samplePngIndices = new Uint32Array(framePlan.length);
  const sampleDurations = new Uint32Array(framePlan.length);

  let currentUniqueSlot = -1;
  for (let i = 0; i < framePlan.length; i++) {
    const item = framePlan[i];
    if (i === 0 || item.needsRedraw) {
      currentUniqueSlot = uniqueIndices.length;
      uniqueIndices.push(i);
    }
    samplePngIndices[i] = currentUniqueSlot;
    const rawTicks = Math.round((Number.isFinite(item.duration) ? item.duration : (1 / safeFps)) * timescale);
    sampleDurations[i] = Math.max(1, rawTicks);
  }

  return {
    timescale,
    uniqueIndices,
    samplePngIndices,
    sampleDurations
  };
}

/**
 * Builds QuickTime MOV ('png ', depth=32 RGBA) binary parts ready for
 * `new Blob(parts, { type: 'video/quicktime' })` without duplicating mdat in memory.
 */
export function buildPngMovParts({
  width,
  height,
  uniquePngs,
  samplePngIndices,
  sampleDurations,
  timescale = 30000,
  forceCo64 = false
}) {
  if (!Number.isInteger(width) || width < 1 || width > 0xffff) {
    throw new RangeError(`Invalid MOV width: ${width}`);
  }
  if (!Number.isInteger(height) || height < 1 || height > 0xffff) {
    throw new RangeError(`Invalid MOV height: ${height}`);
  }
  if (!Array.isArray(uniquePngs) || uniquePngs.length === 0) {
    throw new Error('MOV requires at least one unique PNG frame');
  }
  const sampleCount = samplePngIndices ? samplePngIndices.length : 0;
  if (sampleCount === 0 || !sampleDurations || sampleDurations.length !== sampleCount) {
    throw new Error('MOV samplePngIndices and sampleDurations must be non-empty and equal length');
  }

  const pngList = uniquePngs.map((item, idx) => {
    const bytes = toUint8Array(item);
    if (!isPngSignature(bytes)) {
      throw new Error(`Unique PNG at index ${idx} is missing PNG signature`);
    }
    return bytes;
  });

  // ftyp (QuickTime)
  const ftypBody = new Uint8Array(12);
  writeAscii(ftypBody, 0, 'qt  ');
  new DataView(ftypBody.buffer).setUint32(4, 0x00000200, false);
  writeAscii(ftypBody, 8, 'qt  ');
  const ftyp = makeAtom('ftyp', ftypBody);

  let mdatPayloadBytes = 0;
  for (let i = 0; i < pngList.length; i++) {
    mdatPayloadBytes += pngList[i].byteLength;
  }

  const needsExtendedMdat = (8 + mdatPayloadBytes) > UINT32_MAX;
  const mdatHeaderSize = needsExtendedMdat ? 16 : 8;
  const mdatHeader = new Uint8Array(mdatHeaderSize);
  const mdatHeaderView = new DataView(mdatHeader.buffer);
  if (needsExtendedMdat) {
    mdatHeaderView.setUint32(0, 1, false);
    writeAscii(mdatHeader, 4, 'mdat');
    writeUint64BE(mdatHeaderView, 8, mdatHeaderSize + mdatPayloadBytes);
  } else {
    mdatHeaderView.setUint32(0, mdatHeaderSize + mdatPayloadBytes, false);
    writeAscii(mdatHeader, 4, 'mdat');
  }

  const pngOffsets = new Array(pngList.length);
  let cursor = ftyp.byteLength + mdatHeaderSize;
  let maxOffset = cursor;
  for (let i = 0; i < pngList.length; i++) {
    pngOffsets[i] = cursor;
    if (cursor > maxOffset) maxOffset = cursor;
    cursor += pngList[i].byteLength;
  }

  let totalDuration = 0;
  for (let i = 0; i < sampleCount; i++) {
    const pIdx = samplePngIndices[i];
    if (pIdx < 0 || pIdx >= pngList.length) {
      throw new RangeError(`Sample ${i} references out-of-range PNG index ${pIdx}`);
    }
    totalDuration += Math.max(1, Math.round(sampleDurations[i]));
  }

  const safeTimescale = Math.max(1, Math.round(timescale));
  const use64Duration = totalDuration > UINT32_MAX;
  const unityMatrix = makeUnityMatrix();

  // mvhd
  let mvhd;
  if (use64Duration) {
    const body = new Uint8Array(108);
    const view = new DataView(body.buffer);
    view.setUint32(16, safeTimescale, false);
    writeUint64BE(view, 20, totalDuration);
    view.setUint32(28, 0x00010000, false);
    view.setUint16(32, 0x0100, false);
    body.set(unityMatrix, 44);
    view.setUint32(104, 2, false);
    mvhd = makeFullAtom('mvhd', 1, 0, body);
  } else {
    const body = new Uint8Array(96);
    const view = new DataView(body.buffer);
    view.setUint32(8, safeTimescale, false);
    view.setUint32(12, totalDuration, false);
    view.setUint32(16, 0x00010000, false);
    view.setUint16(20, 0x0100, false);
    body.set(unityMatrix, 32);
    view.setUint32(92, 2, false);
    mvhd = makeFullAtom('mvhd', 0, 0, body);
  }

  // tkhd (flags = 3: track enabled + in movie)
  let tkhd;
  if (use64Duration) {
    const body = new Uint8Array(92);
    const view = new DataView(body.buffer);
    view.setUint32(16, 1, false); // track_ID
    writeUint64BE(view, 24, totalDuration);
    body.set(unityMatrix, 48);
    view.setUint32(84, (width << 16) >>> 0, false);
    view.setUint32(88, (height << 16) >>> 0, false);
    tkhd = makeFullAtom('tkhd', 1, 3, body);
  } else {
    const body = new Uint8Array(80);
    const view = new DataView(body.buffer);
    view.setUint32(8, 1, false); // track_ID
    view.setUint32(16, totalDuration, false);
    body.set(unityMatrix, 36);
    view.setUint32(72, (width << 16) >>> 0, false);
    view.setUint32(76, (height << 16) >>> 0, false);
    tkhd = makeFullAtom('tkhd', 0, 3, body);
  }

  // mdhd
  let mdhd;
  if (use64Duration) {
    const body = new Uint8Array(32);
    const view = new DataView(body.buffer);
    view.setUint32(16, safeTimescale, false);
    writeUint64BE(view, 20, totalDuration);
    view.setUint16(28, 0x55c4, false); // 'und'
    mdhd = makeFullAtom('mdhd', 1, 0, body);
  } else {
    const body = new Uint8Array(20);
    const view = new DataView(body.buffer);
    view.setUint32(8, safeTimescale, false);
    view.setUint32(12, totalDuration, false);
    view.setUint16(16, 0x55c4, false); // 'und'
    mdhd = makeFullAtom('mdhd', 0, 0, body);
  }

  // hdlr (QuickTime mhlr / vide)
  const hdlrLabel = 'Video Media Handler';
  const hdlrBody = new Uint8Array(20 + 1 + hdlrLabel.length);
  writeAscii(hdlrBody, 0, 'mhlr');
  writeAscii(hdlrBody, 4, 'vide');
  hdlrBody[20] = hdlrLabel.length;
  writeAscii(hdlrBody, 21, hdlrLabel);
  const hdlr = makeFullAtom('hdlr', 0, 0, hdlrBody);

  // vmhd
  const vmhd = makeFullAtom('vmhd', 0, 1, new Uint8Array(8));

  // dinf -> dref -> url (flags=1 self-contained)
  const urlAtom = makeFullAtom('url ', 0, 1, new Uint8Array(0));
  const drefCount = new Uint8Array(4);
  new DataView(drefCount.buffer).setUint32(0, 1, false);
  const dref = makeFullAtom('dref', 0, 0, drefCount, urlAtom);
  const dinf = makeAtom('dinf', dref);

  // stsd ('png ', depth = 32 for 8-bit RGBA alpha)
  const pngEntry = new Uint8Array(86);
  const pngEntryView = new DataView(pngEntry.buffer);
  pngEntryView.setUint32(0, 86, false);
  writeAscii(pngEntry, 4, 'png ');
  pngEntryView.setUint16(14, 1, false); // data_reference_index
  writeAscii(pngEntry, 20, 'appl');
  pngEntryView.setUint32(28, 0x00000400, false); // lossless spatial quality
  pngEntryView.setUint16(32, width, false);
  pngEntryView.setUint16(34, height, false);
  pngEntryView.setUint32(36, 0x00480000, false); // 72 dpi
  pngEntryView.setUint32(40, 0x00480000, false); // 72 dpi
  pngEntryView.setUint16(48, 1, false); // frame_count
  pngEntry[50] = 3; // Pascal string length
  writeAscii(pngEntry, 51, 'PNG');
  pngEntryView.setUint16(82, 32, false); // depth = 32 (color with alpha)
  pngEntryView.setUint16(84, 0xffff, false); // color_table_id = -1

  const stsdCount = new Uint8Array(4);
  new DataView(stsdCount.buffer).setUint32(0, 1, false);
  const stsd = makeFullAtom('stsd', 0, 0, stsdCount, pngEntry);

  // stts (run-length encoded)
  const sttsRuns = [];
  for (let i = 0; i < sampleCount; i++) {
    const delta = Math.max(1, Math.round(sampleDurations[i]));
    if (sttsRuns.length > 0 && sttsRuns[sttsRuns.length - 1].delta === delta) {
      sttsRuns[sttsRuns.length - 1].count++;
    } else {
      sttsRuns.push({ count: 1, delta });
    }
  }
  const sttsBody = new Uint8Array(4 + sttsRuns.length * 8);
  const sttsView = new DataView(sttsBody.buffer);
  sttsView.setUint32(0, sttsRuns.length, false);
  for (let i = 0; i < sttsRuns.length; i++) {
    sttsView.setUint32(4 + i * 8, sttsRuns[i].count, false);
    sttsView.setUint32(8 + i * 8, sttsRuns[i].delta, false);
  }
  const stts = makeFullAtom('stts', 0, 0, sttsBody);

  // stsc: 1 sample per chunk -> direct 1:1 mapping with stco/co64 for zero-copy reuse
  const stscBody = new Uint8Array(16);
  const stscView = new DataView(stscBody.buffer);
  stscView.setUint32(0, 1, false);
  stscView.setUint32(4, 1, false);
  stscView.setUint32(8, 1, false);
  stscView.setUint32(12, 1, false);
  const stsc = makeFullAtom('stsc', 0, 0, stscBody);

  // stsz
  const stszBody = new Uint8Array(8 + sampleCount * 4);
  const stszView = new DataView(stszBody.buffer);
  stszView.setUint32(0, 0, false);
  stszView.setUint32(4, sampleCount, false);
  for (let i = 0; i < sampleCount; i++) {
    stszView.setUint32(8 + i * 4, pngList[samplePngIndices[i]].byteLength, false);
  }
  const stsz = makeFullAtom('stsz', 0, 0, stszBody);

  // stco (32-bit) or co64 (64-bit)
  const useCo64 = Boolean(forceCo64) || maxOffset > UINT32_MAX;
  let offsetAtom;
  if (useCo64) {
    const co64Body = new Uint8Array(4 + sampleCount * 8);
    const co64View = new DataView(co64Body.buffer);
    co64View.setUint32(0, sampleCount, false);
    for (let i = 0; i < sampleCount; i++) {
      writeUint64BE(co64View, 4 + i * 8, pngOffsets[samplePngIndices[i]]);
    }
    offsetAtom = makeFullAtom('co64', 0, 0, co64Body);
  } else {
    const stcoBody = new Uint8Array(4 + sampleCount * 4);
    const stcoView = new DataView(stcoBody.buffer);
    stcoView.setUint32(0, sampleCount, false);
    for (let i = 0; i < sampleCount; i++) {
      stcoView.setUint32(4 + i * 4, pngOffsets[samplePngIndices[i]], false);
    }
    offsetAtom = makeFullAtom('stco', 0, 0, stcoBody);
  }

  const stbl = makeAtom('stbl', stsd, stts, stsc, stsz, offsetAtom);
  const minf = makeAtom('minf', vmhd, dinf, stbl);
  const mdia = makeAtom('mdia', mdhd, hdlr, minf);
  const trak = makeAtom('trak', tkhd, mdia);
  const moov = makeAtom('moov', mvhd, trak);

  return [ftyp, mdatHeader, ...pngList, moov];
}

export function buildPngMov(options) {
  return concatBytes(buildPngMovParts(options));
}

export function inspectMovContainer(movBytes) {
  const bytes = toUint8Array(movBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const atoms = {};

  const walk = (start, end) => {
    let off = start;
    while (off + 8 <= end) {
      let size = view.getUint32(off, false);
      const type = readAscii(bytes, off + 4, 4);
      let headerSize = 8;
      if (size === 1) {
        if (off + 16 > end) throw new Error(`Truncated 64-bit atom "${type}"`);
        size = readUint64BE(view, off + 8);
        headerSize = 16;
      }
      if (size < headerSize || off + size > end) {
        throw new Error(`Invalid atom "${type}" size=${size} at offset ${off}`);
      }
      const payloadStart = off + headerSize;
      const atomEnd = off + size;
      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
        walk(payloadStart, atomEnd);
      } else {
        atoms[type] = bytes.subarray(payloadStart, atomEnd);
      }
      off = atomEnd;
    }
    if (off !== end) {
      throw new Error(`Trailing bytes in MOV container: ${end - off}`);
    }
  };

  walk(0, bytes.byteLength);

  if (!atoms.ftyp || !atoms.mdhd || !atoms.stsd || !atoms.stts || !atoms.stsz || (!atoms.stco && !atoms.co64)) {
    throw new Error('Missing required QuickTime MOV atoms');
  }

  const ftypBrand = readAscii(atoms.ftyp, 0, 4);

  const mdhdView = new DataView(atoms.mdhd.buffer, atoms.mdhd.byteOffset, atoms.mdhd.byteLength);
  const mdhdVersion = atoms.mdhd[0];
  const timescale = mdhdVersion === 1 ? mdhdView.getUint32(20, false) : mdhdView.getUint32(12, false);
  const duration = mdhdVersion === 1 ? readUint64BE(mdhdView, 24) : mdhdView.getUint32(16, false);

  const stsdView = new DataView(atoms.stsd.buffer, atoms.stsd.byteOffset, atoms.stsd.byteLength);
  const codec = readAscii(atoms.stsd, 12, 4);
  const width = stsdView.getUint16(40, false);
  const height = stsdView.getUint16(42, false);
  const depth = stsdView.getUint16(90, false);

  const sttsView = new DataView(atoms.stts.buffer, atoms.stts.byteOffset, atoms.stts.byteLength);
  const sttsCount = sttsView.getUint32(4, false);
  const sttsRuns = [];
  for (let i = 0; i < sttsCount; i++) {
    sttsRuns.push({
      count: sttsView.getUint32(8 + i * 8, false),
      delta: sttsView.getUint32(12 + i * 8, false)
    });
  }

  const stszView = new DataView(atoms.stsz.buffer, atoms.stsz.byteOffset, atoms.stsz.byteLength);
  const sampleCount = stszView.getUint32(8, false);
  const sampleSizes = [];
  for (let i = 0; i < sampleCount; i++) {
    sampleSizes.push(stszView.getUint32(12 + i * 4, false));
  }

  const offsetAtomType = atoms.co64 ? 'co64' : 'stco';
  const offBytes = atoms.co64 || atoms.stco;
  const offView = new DataView(offBytes.buffer, offBytes.byteOffset, offBytes.byteLength);
  const offsetCount = offView.getUint32(4, false);
  const offsets = [];
  for (let i = 0; i < offsetCount; i++) {
    offsets.push(atoms.co64 ? readUint64BE(offView, 8 + i * 8) : offView.getUint32(8 + i * 4, false));
  }

  let validPngSamples = 0;
  for (let i = 0; i < Math.min(sampleCount, offsetCount); i++) {
    const start = offsets[i];
    const sz = sampleSizes[i];
    if (start >= 0 && start + sz <= bytes.byteLength && isPngSignature(bytes.subarray(start, start + 8))) {
      validPngSamples++;
    }
  }

  return {
    fileSize: bytes.byteLength,
    ftypBrand,
    mdhd: { timescale, duration, durationSec: timescale > 0 ? duration / timescale : 0 },
    stsd: { codec, width, height, depth },
    sttsRuns,
    sampleCount,
    offsetAtomType,
    uniqueOffsetsCount: new Set(offsets).size,
    allSamplesValidPng: validPngSamples === sampleCount
  };
}
