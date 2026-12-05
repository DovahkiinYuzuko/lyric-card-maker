import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_STYLE } from '../src/layout-engine.js';
import { renderLyricCardToContext } from '../src/canvas-renderer.js';

function createRecordingContext() {
  const drawn = [];
  const stateStack = [];
  const ctx = {
    globalAlpha: 1,
    font: '',
    fillStyle: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    clearRect() {},
    fillRect() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    measureText(str) {
      return { width: [...String(str)].length * 20 };
    },
    save() {
      stateStack.push({ globalAlpha: this.globalAlpha, font: this.font });
    },
    restore() {
      const prev = stateStack.pop();
      if (prev) {
        this.globalAlpha = prev.globalAlpha;
        this.font = prev.font;
      }
    },
    fillText(text, x, y) {
      drawn.push({ text, x, y, alpha: this.globalAlpha, font: this.font });
    }
  };
  return { ctx, drawn };
}

test('renderLyricCardToContext returns -1 and fades highlight while keeping scroll anchor during instrumental break', () => {
  const renderConfig = {
    ...DEFAULT_STYLE,
    bgMode: 'gradient',
    bgImage: null,
    scrollMs: 400,
    cues: [
      { id: 1, start: 1.0, end: 4.0, text: 'First line' },
      { id: 2, start: 10.0, end: 14.0, text: 'Second line' }
    ]
  };

  // Active during cue 0
  const recActive = createRecordingContext();
  const idxActive = renderLyricCardToContext(recActive.ctx, 1920, 1080, 2.5, 'transparent', renderConfig);
  assert.equal(idxActive, 0);
  const firstActiveDraw = recActive.drawn.find((d) => d.text === 'First line');
  assert.ok(firstActiveDraw);
  assert.equal(firstActiveDraw.alpha, 1);

  // Settled inside instrumental break (t = 6.0 > end 4.0 + scrollMs 0.4)
  const recBreak = createRecordingContext();
  const idxBreak = renderLyricCardToContext(recBreak.ctx, 1920, 1080, 6.0, 'transparent', renderConfig);
  assert.equal(idxBreak, -1);
  const firstBreakDraw = recBreak.drawn.find((d) => d.text === 'First line');
  assert.ok(firstBreakDraw);
  // Highlight dropped to muted past opacity (< 0.5) while Y position stayed anchored at cue 0
  assert.ok(firstBreakDraw.alpha < 0.5, `Expected muted alpha in break, got ${firstBreakDraw.alpha}`);
  assert.equal(firstBreakDraw.y, firstActiveDraw.y);
});
