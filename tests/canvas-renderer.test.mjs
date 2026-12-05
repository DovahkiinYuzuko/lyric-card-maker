import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_STYLE } from '../src/layout-engine.js';
import { drawPreviewBackdrop, renderLyricCardToContext } from '../src/canvas-renderer.js';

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

test('drawPreviewBackdrop checker mode uses cached 2x2 CanvasPattern with a single fillRect per frame', () => {
  const createdTiles = [];
  const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;

  class StubOffscreenCanvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.ops = [];
      createdTiles.push(this);
    }
    getContext(type) {
      assert.equal(type, '2d');
      const tile = this;
      return {
        fillStyle: '',
        fillRect(x, y, w, h) {
          tile.ops.push({ fillStyle: this.fillStyle, x, y, w, h });
        }
      };
    }
  }

  globalThis.OffscreenCanvas = StubOffscreenCanvas;
  try {
    const fillRectCalls = [];
    const patternCalls = [];
    const targetCtx = {
      fillStyle: '',
      createPattern(source, repetition) {
        const token = { source, repetition, id: patternCalls.length + 1 };
        patternCalls.push(token);
        return token;
      },
      fillRect(x, y, w, h) {
        fillRectCalls.push({ fillStyle: this.fillStyle, x, y, w, h });
      }
    };

    // First draw at 1920x1080 -> cell = Math.max(20, Math.round(1080 / 26)) = 42
    drawPreviewBackdrop(targetCtx, 1920, 1080, { bgMode: 'checker', bgImage: null });
    assert.equal(fillRectCalls.length, 1);
    assert.deepEqual(
      { x: fillRectCalls[0].x, y: fillRectCalls[0].y, w: fillRectCalls[0].w, h: fillRectCalls[0].h },
      { x: 0, y: 0, w: 1920, h: 1080 }
    );
    assert.equal(patternCalls.length, 1);
    assert.equal(patternCalls[0].repetition, 'repeat');
    assert.equal(fillRectCalls[0].fillStyle, patternCalls[0]);

    // Verify 2x2 tile layout and colors
    assert.equal(createdTiles.length, 1);
    assert.equal(createdTiles[0].width, 84);
    assert.equal(createdTiles[0].height, 84);
    assert.deepEqual(createdTiles[0].ops, [
      { fillStyle: '#323236', x: 0, y: 0, w: 42, h: 42 },
      { fillStyle: '#222226', x: 42, y: 0, w: 42, h: 42 },
      { fillStyle: '#222226', x: 0, y: 42, w: 42, h: 42 },
      { fillStyle: '#323236', x: 42, y: 42, w: 42, h: 42 }
    ]);

    // Second draw at same resolution reuses cached pattern
    drawPreviewBackdrop(targetCtx, 1920, 1080, { bgMode: 'checker', bgImage: null });
    assert.equal(patternCalls.length, 1);
    assert.equal(fillRectCalls.length, 2);
    assert.equal(fillRectCalls[1].fillStyle, patternCalls[0]);

    // Resolution change alters cell size (640x360 -> cell = 20), regenerating pattern
    drawPreviewBackdrop(targetCtx, 640, 360, { bgMode: 'checker', bgImage: null });
    assert.equal(patternCalls.length, 2);
    assert.equal(createdTiles.length, 2);
    assert.equal(createdTiles[1].width, 40);
    assert.equal(createdTiles[1].height, 40);
    assert.equal(fillRectCalls.length, 3);
    assert.equal(fillRectCalls[2].fillStyle, patternCalls[1]);
  } finally {
    if (OriginalOffscreenCanvas === undefined) {
      delete globalThis.OffscreenCanvas;
    } else {
      globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
    }
  }
});
