import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_STYLE, buildLayoutBlocks, clearLayoutCaches, computeTextPlacement } from '../src/layout-engine.js';
import { buildSrt, encodeAviUtlTextHex, buildExoBytes } from '../src/subtitle-exporter.js';

function decodeAviUtlHexToString(hex) {
  const units = [];
  for (let i = 0; i < hex.length; i += 4) {
    const lo = parseInt(hex.slice(i, i + 2), 16);
    const hi = parseInt(hex.slice(i + 2, i + 4), 16);
    const code = lo | (hi << 8);
    if (code === 0) break;
    units.push(code);
  }
  return String.fromCharCode(...units);
}

test('encodeAviUtlTextHex pads to 4096 hex chars and never splits a surrogate pair at the 1024-unit boundary', () => {
  const shortHex = encodeAviUtlTextHex('A\nB');
  assert.equal(shortHex.length, 4096);
  assert.equal(decodeAviUtlHexToString(shortHex), 'A\r\nB');

  // 1023 BMP chars + 1 surrogate pair emoji (2 UTF-16 units -> index 1023 is high surrogate, 1024 is low)
  const boundaryInput = 'a'.repeat(1023) + '🎵';
  const hex = encodeAviUtlTextHex(boundaryInput);
  assert.equal(hex.length, 4096);

  const decoded = decodeAviUtlHexToString(hex);
  assert.equal(decoded.length, 1023);
  assert.equal(decoded, 'a'.repeat(1023));
  // Ensure no lone high surrogate at end
  const lastCode = decoded.charCodeAt(decoded.length - 1);
  assert.ok(lastCode < 0xd800 || lastCode > 0xdbff);
});

test('buildSrt reflects instrumental break end times and wrapped text when measureCtx is provided', () => {
  const snapshot = {
    ...DEFAULT_STYLE,
    width: 1920,
    height: 1080,
    bandWidthPct: 25, // bandW=480, maxTextW=Math.max(140, 480 - 89.6)=390.4
    marginX: 56
  };
  const measureCtx = {
    measureText: (s) => ({ width: [...String(s)].length * 40 }) // 9 chars = 360px <= 390.4, 10 chars = 400px > 390.4
  };
  const cues = [
    { id: 1, start: 1.0, end: 4.5, text: 'あいうえおかきくけこさしす' },
    { id: 2, start: 10.0, end: 13.0, text: '短い行' }
  ];

  const srt = buildSrt(cues, { snapshot, measureCtx });
  assert.match(srt, /00:00:01,000 --> 00:00:04,500/);
  assert.match(srt, /00:00:10,000 --> 00:00:13,000/);
  // First cue should be wrapped across multiple lines
  const blocks = srt.trim().split('\r\n\r\n');
  assert.equal(blocks.length, 2);
  const firstCueLines = blocks[0].split('\r\n').slice(2);
  assert.ok(firstCueLines.length >= 2, `Expected wrapped lines in SRT, got: ${JSON.stringify(firstCueLines)}`);
});

test('buildExoBytes uses shared computeTextPlacement coordinates and wrapped text', () => {
  const snapshot = {
    ...DEFAULT_STYLE,
    width: 1920,
    height: 1080,
    position: 'right',
    textAlign: 'left',
    bandWidthPct: 5,
    marginX: 120,
    focusYPct: 42,
    totalDuration: 15.0,
    cues: [
      { id: 1, start: 1.0, end: 4.0, text: 'あいうえおかきくけこ' }
    ]
  };
  const expectedPlacement = computeTextPlacement(snapshot);
  const measureCtx = {
    measureText: (s) => ({ width: [...String(s)].length * 30 }) // maxTextW=140 -> 4 chars=120px
  };

  const bytes = buildExoBytes(snapshot, { measureCtx });
  const asciiView = Buffer.from(bytes).toString('latin1');

  assert.match(asciiView, new RegExp(`X=${expectedPlacement.exoPosX.toFixed(1)}\\r\\n`));
  assert.match(asciiView, new RegExp(`Y=${expectedPlacement.exoPosY.toFixed(1)}\\r\\n`));
  assert.match(asciiView, new RegExp(`align=${expectedPlacement.exoAlign}\\r\\n`));
  assert.match(asciiView, /start=31\r\nend=120\r\n/);

  const textMatch = asciiView.match(/text=([0-9a-f]{4096})\r\n/);
  assert.ok(textMatch, 'Expected 4096-char hex text field in EXO');
  const decodedText = decodeAviUtlHexToString(textMatch[1]);
  assert.ok(decodedText.includes('\r\n'), `Expected wrapped CRLF text in EXO, got: ${JSON.stringify(decodedText)}`);
});

test('buildExoBytes writes ASCII local font name directly and falls back to preset for file font', () => {
  const baseSnap = {
    ...DEFAULT_STYLE,
    fontKey: 'Yu Mincho',
    totalDuration: 5.0,
    cues: [{ id: 1, start: 0, end: 2, text: 'test' }]
  };

  const asciiLocalBytes = buildExoBytes({
    ...baseSnap,
    customFont: { source: 'local', family: 'lcm-custom-font-1', displayName: 'Noto Sans JP' }
  });
  const asciiLocalView = Buffer.from(asciiLocalBytes).toString('latin1');
  assert.match(asciiLocalView, /font=Noto Sans JP\r\n/);

  const fileBytes = buildExoBytes({
    ...baseSnap,
    customFont: { source: 'file', family: 'lcm-custom-font-2', displayName: 'CustomFileFont' }
  });
  const fileView = Buffer.from(fileBytes).toString('latin1');
  assert.doesNotMatch(fileView, /font=CustomFileFont\r\n/);
});

test('buildExoBytes avoids overlapping layer=1 frame ranges and keeps end <= length', () => {
  const snapshot = {
    ...DEFAULT_STYLE,
    totalDuration: 10.0,
    cues: [
      { id: 1, start: 0.0, end: 0.01, text: 'First' },
      { id: 2, start: 0.01, end: 1.0, text: 'Second' },
      { id: 3, start: 9.99, end: 10.0, text: 'Tail' }
    ]
  };

  const bytes = buildExoBytes(snapshot);
  const asciiView = Buffer.from(bytes).toString('latin1');
  const lenMatch = asciiView.match(/length=(\d+)\r\n/);
  assert.ok(lenMatch, 'Expected [exedit] length');
  const totalFrames = Number(lenMatch[1]);

  const ranges = [...asciiView.matchAll(/start=(\d+)\r\nend=(\d+)\r\nlayer=1\r\n/g)].map((m) => ({
    start: Number(m[1]),
    end: Number(m[2])
  }));
  assert.equal(ranges.length, 3);
  for (let i = 0; i < ranges.length; i++) {
    assert.ok(ranges[i].start >= 1 && ranges[i].end >= ranges[i].start);
    assert.ok(ranges[i].end <= totalFrames, `Cue ${i} end=${ranges[i].end} exceeded length=${totalFrames}`);
    if (i > 0) {
      assert.ok(ranges[i].start > ranges[i - 1].end, `Cue ${i} overlaps previous cue`);
    }
  }
});

test('buildLayoutBlocks, buildSrt, and buildExoBytes produce identical smart line wraps (Parity)', () => {
  clearLayoutCaches();
  const snapshot = {
    ...DEFAULT_STYLE,
    width: 1920,
    height: 1080,
    bandWidthPct: 40, // bandW=768, maxTextW=768-89.6=678.4
    marginX: 56,
    totalDuration: 10.0,
    cues: [
      { id: 1, start: 1.0, end: 5.0, text: 'グスングスン凹んでさ\u3000弱音ヒトカラ？いいんじゃない？' }
    ]
  };
  const measureCtx = {
    font: '',
    measureText: (s) => ({ width: [...String(s)].length * 40 })
  };

  const placement = computeTextPlacement(snapshot);
  const blocks = buildLayoutBlocks(measureCtx, snapshot, placement);
  const canvasLines = [...blocks[0].lines];

  const srt = buildSrt(snapshot.cues, { snapshot, measureCtx });
  const srtLines = srt.trim().split('\r\n').slice(2);

  const exoBytes = buildExoBytes(snapshot, { measureCtx });
  const exoAscii = Buffer.from(exoBytes).toString('latin1');
  const textMatch = exoAscii.match(/text=([0-9a-f]{4096})\r\n/);
  assert.ok(textMatch);
  const exoLines = decodeAviUtlHexToString(textMatch[1]).split('\r\n');

  assert.deepEqual(canvasLines, ['グスングスン凹んでさ', '弱音ヒトカラ？いいんじゃない？']);
  assert.deepEqual(srtLines, canvasLines);
  assert.deepEqual(exoLines, canvasLines);
});
