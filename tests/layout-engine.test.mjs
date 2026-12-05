import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_STYLE,
  PHRASE_CACHE_LIMIT,
  buildLayoutBlocks,
  clearLayoutCaches,
  computeTextPlacement,
  getCueTiming,
  getPhraseCacheSize,
  segmentPhrases,
  wrapTextLines
} from '../src/layout-engine.js';

test('computeTextPlacement aligns Canvas textX and AviUtl exoPosX across all 4 placement combinations', () => {
  const cases = [
    { position: 'left', textAlign: 'left', bandWidthPct: 44, marginX: 56, expectedAlign: 'left', expectedExoAlign: 3 },
    { position: 'left', textAlign: 'right', bandWidthPct: 44, marginX: 56, expectedAlign: 'right', expectedExoAlign: 5 },
    { position: 'right', textAlign: 'right', bandWidthPct: 44, marginX: 56, expectedAlign: 'right', expectedExoAlign: 5 },
    { position: 'right', textAlign: 'left', bandWidthPct: 44, marginX: 56, expectedAlign: 'left', expectedExoAlign: 3 },
    // Narrow band edge case where right+left triggers the clamp Math.min(w - marginX - 100, ...)
    { position: 'right', textAlign: 'left', bandWidthPct: 5, marginX: 120, expectedAlign: 'left', expectedExoAlign: 3 }
  ];

  for (const c of cases) {
    const p = computeTextPlacement({
      ...DEFAULT_STYLE,
      width: 1920,
      height: 1080,
      focusYPct: 42,
      position: c.position,
      textAlign: c.textAlign,
      bandWidthPct: c.bandWidthPct,
      marginX: c.marginX
    });

    assert.equal(p.align, c.expectedAlign);
    assert.equal(p.exoAlign, c.expectedExoAlign);
    assert.equal(p.exoPosX, p.textX - 960);
    assert.equal(p.exoPosY, p.focusY - 540);
  }

  // Verify the narrow-band right+left clamp explicitly matches Canvas logic (1920 - 120 - 100 = 1700)
  const clamped = computeTextPlacement({
    ...DEFAULT_STYLE,
    width: 1920,
    height: 1080,
    position: 'right',
    textAlign: 'left',
    bandWidthPct: 5,
    marginX: 120
  });
  assert.equal(clamped.textX, 1700);
  assert.equal(clamped.exoPosX, 740);
});

test('getCueTiming drops activeIndex to -1 during instrumental break while preserving anchorIndex', () => {
  const cues = [
    { id: 1, start: 2.0, end: 5.0, text: 'First' },
    { id: 2, start: 10.0, end: 14.0, text: 'Second' }
  ];

  // Before first cue
  const before = getCueTiming(cues, 400, 1.0);
  assert.equal(before.activeIndex, -1);
  assert.equal(before.anchorIndex, 0);

  // During first cue
  const active1 = getCueTiming(cues, 400, 3.0);
  assert.equal(active1.activeIndex, 0);
  assert.equal(active1.anchorIndex, 0);
  assert.equal(active1.progress, 1);

  // Immediately after first cue end (fading out in break)
  const breakFade = getCueTiming(cues, 400, 5.2);
  assert.equal(breakFade.activeIndex, -1);
  assert.equal(breakFade.anchorIndex, 0);
  assert.equal(breakFade.prevHighlightIndex, 0);
  assert.ok(breakFade.fadeOutProgress > 0 && breakFade.fadeOutProgress < 1);

  // Deep inside instrumental break (fully faded out, still anchored to cue 0)
  const breakSettled = getCueTiming(cues, 400, 7.0);
  assert.equal(breakSettled.activeIndex, -1);
  assert.equal(breakSettled.anchorIndex, 0);
  assert.equal(breakSettled.prevHighlightIndex, -1);
  assert.equal(breakSettled.fadeOutProgress, 1);

  // Entering second cue after break (scrolls from cue 0 to cue 1, no stale prevHighlight)
  const afterBreak = getCueTiming(cues, 400, 10.1);
  assert.equal(afterBreak.activeIndex, 1);
  assert.equal(afterBreak.anchorIndex, 1);
  assert.equal(afterBreak.scrollFromIndex, 0);
  assert.equal(afterBreak.prevHighlightIndex, -1);
  assert.ok(afterBreak.progress > 0 && afterBreak.progress < 1);
});

test('wrapTextLines wraps long Japanese text by phrase width and preserves explicit newlines', () => {
  // Deterministic monospace-like width oracle: 20px per character
  const fakeCtx = {
    measureText: (str) => ({ width: [...String(str)].length * 20 })
  };

  const wrapped = wrapTextLines(fakeCtx, '夜空に光る星を追いかけて\n二行目', 120);
  assert.ok(wrapped.length >= 3);
  assert.equal(wrapped[wrapped.length - 1], '二行目');
  for (const line of wrapped) {
    assert.ok([...line].length * 20 <= 120, `Line exceeded maxWidth: ${line}`);
  }
});

test('buildLayoutBlocks caches wrapped blocks per layout key and skips repeated measureText calls', () => {
  clearLayoutCaches();
  let measureCount = 0;
  const fakeCtx = {
    font: '',
    measureText(str) {
      measureCount++;
      return { width: [...String(str)].length * 20 };
    }
  };
  const config = {
    ...DEFAULT_STYLE,
    cues: [
      { id: 1, start: 0, end: 3, text: '夜空に光る星を追いかけて' },
      { id: 2, start: 3, end: 6, text: '二行目の歌詞です' }
    ]
  };
  const placement = computeTextPlacement(config);

  const first = buildLayoutBlocks(fakeCtx, config, placement);
  assert.ok(measureCount > 0);
  const countAfterFirst = measureCount;

  const second = buildLayoutBlocks(fakeCtx, config, placement);
  assert.equal(measureCount, countAfterFirst, 'Second call with identical inputs should not call measureText');
  assert.equal(second, first);

  const resizedConfig = { ...config, fontSize: config.fontSize + 4 };
  const third = buildLayoutBlocks(fakeCtx, resizedConfig, placement);
  assert.ok(measureCount > countAfterFirst, 'Changed fontSize should invalidate layout cache');
  assert.notEqual(third, first);
});

test('segmentPhrases enforces PHRASE_CACHE_LIMIT so cache size never grows unbounded', () => {
  clearLayoutCaches();
  const total = PHRASE_CACHE_LIMIT + 50;
  for (let i = 0; i < total; i++) {
    segmentPhrases(`歌詞テスト行_${i}`);
  }
  assert.ok(getPhraseCacheSize() <= PHRASE_CACHE_LIMIT);
});
