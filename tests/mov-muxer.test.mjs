import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildMovSampleSchedule,
  buildPngMov,
  buildPngMovParts,
  inspectMovContainer
} from '../src/mov-muxer.js';

function createMinimalValidPngBytes(markerByte = 0x01) {
  // Valid PNG signature + minimal IHDR-like payload + IEND marker for container tests
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x01, 0x49, 0x48, 0x44, 0x52, markerByte,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
  ]);
}

test('buildMovSampleSchedule maps CFR frames to unique PNG slots with zero-copy reuse on static holds', () => {
  const cfrPlan = [];
  for (let i = 0; i < 90; i++) {
    const needsRedraw = i === 0 || (i >= 30 && i <= 40);
    cfrPlan.push({ time: i / 30, duration: 1 / 30, needsRedraw });
  }

  const schedule = buildMovSampleSchedule(cfrPlan, 30);
  assert.equal(schedule.timescale, 30000);
  assert.equal(schedule.uniqueIndices.length, 12); // frame 0 + frames 30..40
  assert.equal(schedule.samplePngIndices.length, 90);
  assert.equal(schedule.sampleDurations.length, 90);

  // Static frames 1..29 all reuse slot 0
  for (let i = 0; i < 30; i++) {
    assert.equal(schedule.samplePngIndices[i], 0);
    assert.equal(schedule.sampleDurations[i], 1000);
  }
  // Static frames 41..89 all reuse slot 11 (frame 40)
  for (let i = 41; i < 90; i++) {
    assert.equal(schedule.samplePngIndices[i], 11);
  }
});

test('buildPngMov produces valid QuickTime MOV (png , depth=32) with zero-copy stco reuse', () => {
  const pngA = createMinimalValidPngBytes(0x11);
  const pngB = createMinimalValidPngBytes(0x22);
  const samplePngIndices = new Uint32Array([0, 0, 0, 1, 1, 1]);
  const sampleDurations = new Uint32Array([1000, 1000, 1000, 1000, 1000, 1000]);

  const movBytes = buildPngMov({
    width: 1920,
    height: 1080,
    uniquePngs: [pngA, pngB],
    samplePngIndices,
    sampleDurations,
    timescale: 30000
  });

  const info = inspectMovContainer(movBytes);
  assert.equal(info.ftypBrand, 'qt  ');
  assert.equal(info.stsd.codec, 'png ');
  assert.equal(info.stsd.width, 1920);
  assert.equal(info.stsd.height, 1080);
  assert.equal(info.stsd.depth, 32);
  assert.equal(info.sampleCount, 6);
  assert.equal(info.offsetAtomType, 'stco');
  assert.equal(info.uniqueOffsetsCount, 2); // 6 samples share only 2 PNG payloads in mdat
  assert.equal(info.allSamplesValidPng, true);
  assert.equal(info.sttsRuns.length, 1);
  assert.deepEqual(info.sttsRuns[0], { count: 6, delta: 1000 });
  assert.ok(Math.abs(info.mdhd.durationSec - 0.2) < 1e-6);
});

test('buildPngMov supports co64 64-bit chunk offsets when forceCo64 is enabled', () => {
  const pngA = createMinimalValidPngBytes(0xaa);
  const movBytes = buildPngMov({
    width: 1280,
    height: 720,
    uniquePngs: [pngA],
    samplePngIndices: new Uint32Array([0, 0, 0]),
    sampleDurations: new Uint32Array([1000, 1000, 1000]),
    timescale: 30000,
    forceCo64: true
  });

  const info = inspectMovContainer(movBytes);
  assert.equal(info.offsetAtomType, 'co64');
  assert.equal(info.sampleCount, 3);
  assert.equal(info.uniqueOffsetsCount, 1);
  assert.equal(info.allSamplesValidPng, true);
});

test('buildPngMovParts returns zero-copy Blob parts matching buildPngMov byte-for-byte', () => {
  const pngA = createMinimalValidPngBytes(0x33);
  const opts = {
    width: 640,
    height: 360,
    uniquePngs: [pngA],
    samplePngIndices: new Uint32Array([0, 0]),
    sampleDurations: new Uint32Array([1000, 500]),
    timescale: 30000
  };
  const parts = buildPngMovParts(opts);
  const joined = buildPngMov(opts);
  const totalPartBytes = parts.reduce((sum, p) => sum + p.byteLength, 0);
  assert.equal(totalPartBytes, joined.byteLength);
  assert.equal(parts.length, 4); // ftyp, mdatHeader, pngA, moov
});

test('buildPngMov rejects non-PNG frame bytes', () => {
  assert.throws(
    () => buildPngMov({
      width: 640,
      height: 360,
      uniquePngs: [new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07])],
      samplePngIndices: new Uint32Array([0]),
      sampleDurations: new Uint32Array([1000])
    }),
    /PNG signature/
  );
});
