import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_STYLE } from '../src/layout-engine.js';
import { clearRendererCaches, computeFadeBandAlphaAt, drawFadeBand, drawPreviewBackdrop, renderLyricCardToContext } from '../src/canvas-renderer.js';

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

test('renderLyricCardToContext caches fade band and 2-state lyric block sprites via OffscreenCanvas', () => {
  const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
  const createdCanvases = [];

  class FullStubOffscreenCanvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.fillTextCalls = [];
      createdCanvases.push(this);
    }
    getContext(type) {
      assert.equal(type, '2d');
      const owner = this;
      return {
        font: '',
        fillStyle: '',
        globalAlpha: 1,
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
        measureText(str) {
          return { width: [...String(str)].length * 20 };
        },
        save() {},
        restore() {},
        fillText(text, x, y) {
          owner.fillTextCalls.push({ text, x, y });
        }
      };
    }
  }

  globalThis.OffscreenCanvas = FullStubOffscreenCanvas;
  try {
    clearRendererCaches();
    const drawImageCalls = [];
    const targetCtx = {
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
      measureText(str) {
        return { width: [...String(str)].length * 20 };
      },
      save() {},
      restore() {},
      fillText() {
        throw new Error('fillText should not be called on main targetCtx when OffscreenCanvas sprite cache is active');
      },
      drawImage(src, ...args) {
        drawImageCalls.push({ src, args, alpha: this.globalAlpha });
      }
    };

    const config = {
      ...DEFAULT_STYLE,
      scrollMs: 400,
      cues: [
        { id: 1, start: 0.0, end: 3.0, text: 'First cached line' },
        { id: 2, start: 3.0, end: 6.0, text: 'Second cached line' }
      ]
    };

    // First frame (settled at t = 1.5): creates fade band + sprites for visible cues
    drawFadeBand(targetCtx, 1920, 1080, config);
    const fadeCreatedCount = createdCanvases.length;
    assert.equal(fadeCreatedCount, 1);
    assert.equal(createdCanvases[0].height, 1, 'fade band cache should allocate 1px height');
    assert.equal(drawImageCalls[0].args[3], 1080, 'fade band should stretch vertically to full height');

    renderLyricCardToContext(targetCtx, 1920, 1080, 1.5, 'transparent', config);
    const countAfterFrame1 = createdCanvases.length;
    assert.ok(countAfterFrame1 > fadeCreatedCount);
    assert.ok(drawImageCalls.length > 0);

    // Second settled frame at t = 2.0: must reuse fade band and block sprites (no new OffscreenCanvas)
    renderLyricCardToContext(targetCtx, 1920, 1080, 2.0, 'transparent', config);
    assert.equal(createdCanvases.length, countAfterFrame1);

    // Transition frame at t = 3.1: blends normal and active sprites via drawImage without target fillText
    const callsBeforeTransition = drawImageCalls.length;
    renderLyricCardToContext(targetCtx, 1920, 1080, 3.1, 'black', config);
    assert.ok(drawImageCalls.length > callsBeforeTransition);
  } finally {
    clearRendererCaches();
    if (OriginalOffscreenCanvas === undefined) {
      delete globalThis.OffscreenCanvas;
    } else {
      globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
    }
  }
});

test('drawPreviewBackdrop falls back cleanly when bgImage has zero dimensions', () => {
  const drawCalls = [];
  const fillCalls = [];
  const ctx = {
    fillStyle: '',
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    drawImage(...args) {
      drawCalls.push(args);
    },
    fillRect(...args) {
      fillCalls.push(args);
    }
  };

  drawPreviewBackdrop(ctx, 1280, 720, { bgMode: 'image', bgImage: { width: 0, height: 0 } });
  assert.equal(drawCalls.length, 0);
  assert.ok(fillCalls.length >= 1);
});

test('issue-10: drawFadeBand keeps outer edge fade gradient when bandOnly is true', () => {
  const gradCalls = [];
  const fillCalls = [];
  const ctx = {
    fillStyle: '',
    createLinearGradient(...args) {
      const stops = [];
      const grad = {
        args,
        stops,
        addColorStop(offset, color) {
          stops.push([offset, color]);
        }
      };
      gradCalls.push(grad);
      return grad;
    },
    fillRect(...args) {
      fillCalls.push({ fillStyle: this.fillStyle, args });
    }
  };

  drawFadeBand(ctx, 922, 1080, {
    ...DEFAULT_STYLE,
    resolutionKey: 'band-only',
    bandOnly: true,
    baseWidth: 1920,
    bandWidthPct: 36,
    bandFadePct: 12,
    position: 'right',
    bgOpacity: 0.85
  });
  assert.equal(gradCalls.length, 1);
  assert.deepEqual(gradCalls[0].args, [922, 0, 0, 0]);
  assert.equal(gradCalls[0].stops[0][1], 'rgba(0, 0, 0, 0.85)');
  assert.equal(gradCalls[0].stops[gradCalls[0].stops.length - 1][1], 'rgba(0, 0, 0, 0)');
  assert.ok(gradCalls[0].stops.length >= 16, 'Smootherstep gradient should emit multi-stop smooth curve');
  assert.equal(fillCalls.length, 1);
  assert.deepEqual(fillCalls[0].args, [0, 0, 922, 1080]);
});

test('outer-fade: drawFadeBand keeps solidW at uniform bgOpacity and fades only across outer fadeW', () => {
  const gradCalls = [];
  const fillCalls = [];
  const ctx = {
    fillStyle: '',
    createLinearGradient(...args) {
      const stops = [];
      const grad = {
        args,
        stops,
        addColorStop(offset, color) {
          stops.push([offset, color]);
        }
      };
      gradCalls.push(grad);
      return grad;
    },
    fillRect(...args) {
      fillCalls.push({ fillStyle: this.fillStyle, args });
    }
  };

  drawFadeBand(ctx, 1920, 1080, {
    ...DEFAULT_STYLE,
    bandOnly: false,
    bandWidthPct: 36,
    bandFadePct: 12,
    position: 'right',
    bgOpacity: 0.85
  });
  // solidW = 691, fadeW = 230, totalBandW = 921 -> startX = 1920 - 921 = 999
  assert.equal(gradCalls.length, 1);
  assert.deepEqual(gradCalls[0].args, [1920, 0, 999, 0]);
  assert.equal(fillCalls.length, 1);
  assert.deepEqual(fillCalls[0].args, [999, 0, 921, 1080]);
  // Solid region runs from stop 0 to solidW / totalBandW = 691 / 921 ≈ 0.7503
  assert.equal(gradCalls[0].stops[0][0], 0);
  assert.equal(gradCalls[0].stops[0][1], 'rgba(0, 0, 0, 0.85)');
  assert.ok(Math.abs(gradCalls[0].stops[1][0] - (691 / 921)) < 0.001);
  assert.equal(gradCalls[0].stops[1][1], 'rgba(0, 0, 0, 0.85)');
  assert.equal(gradCalls[0].stops[gradCalls[0].stops.length - 1][0], 1);
  assert.equal(gradCalls[0].stops[gradCalls[0].stops.length - 1][1], 'rgba(0, 0, 0, 0)');
});

test('issue-11: computeFadeBandAlphaAt produces monotonic C2-smooth fade curve without Mach-band kink', () => {
  // Default 55% fade keeps solid alpha in inner 45%, then smoothly decays to 0 at 1.0
  assert.equal(computeFadeBandAlphaAt(0, 0.85, 55), 0.85);
  assert.equal(computeFadeBandAlphaAt(0.45, 0.85, 55), 0.85);
  assert.equal(computeFadeBandAlphaAt(1.0, 0.85, 55), 0);

  // Midpoint of fade zone (0.45 + 0.55 * 0.5 = 0.725) is exactly half of maxAlpha
  assert.ok(Math.abs(computeFadeBandAlphaAt(0.725, 0.85, 55) - 0.425) < 1e-6);

  // Monotonically non-increasing and smooth (tiny slope near start and end of fade zone)
  let prev = computeFadeBandAlphaAt(0, 0.85, 55);
  for (let i = 1; i <= 100; i++) {
    const cur = computeFadeBandAlphaAt(i / 100, 0.85, 55);
    assert.ok(cur <= prev + 1e-9);
    prev = cur;
  }
  const startSlope = Math.abs(computeFadeBandAlphaAt(0.46, 0.85, 55) - computeFadeBandAlphaAt(0.45, 0.85, 55));
  const endSlope = Math.abs(computeFadeBandAlphaAt(1.0, 0.85, 55) - computeFadeBandAlphaAt(0.99, 0.85, 55));
  assert.ok(startSlope < 0.005, `Start of fade should have near-zero slope, got ${startSlope}`);
  assert.ok(endSlope < 0.005, `End of fade should have near-zero slope, got ${endSlope}`);

  // 0% fade keeps solid edge until end
  assert.equal(computeFadeBandAlphaAt(0.99, 0.85, 0), 0.85);
  assert.equal(computeFadeBandAlphaAt(1.0, 0.85, 0), 0);
});

test('issue-10: drawPreviewBackdrop supports light mode and cover-scaled video mode with readyState fallback', () => {
  const drawCalls = [];
  const fillCalls = [];
  const linearStops = [];
  const ctx = {
    fillStyle: '',
    createLinearGradient() {
      return {
        addColorStop(offset, color) {
          linearStops.push([offset, color]);
        }
      };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    drawImage(...args) {
      drawCalls.push(args);
    },
    fillRect(...args) {
      fillCalls.push(args);
    }
  };

  // Light mode draws bright backdrop
  drawPreviewBackdrop(ctx, 1920, 1080, { bgMode: 'light' });
  assert.equal(drawCalls.length, 0);
  assert.ok(linearStops.some(([, color]) => color === '#eef2f7'));

  // Video mode with ready video draws cover-scaled frame
  const readyVideo = { videoWidth: 1280, videoHeight: 720, readyState: 2 };
  drawPreviewBackdrop(ctx, 1920, 1080, { bgMode: 'video', bgVideo: readyVideo });
  assert.equal(drawCalls.length, 1);
  assert.equal(drawCalls[0][0], readyVideo);
  assert.deepEqual(drawCalls[0].slice(1), [0, 0, 1920, 1080]);

  // Video mode before frame ready (readyState < 2) falls back without throwing
  const loadingVideo = { videoWidth: 1280, videoHeight: 720, readyState: 1 };
  const fillsBefore = fillCalls.length;
  drawPreviewBackdrop(ctx, 1920, 1080, { bgMode: 'video', bgVideo: loadingVideo });
  assert.equal(drawCalls.length, 1);
  assert.ok(fillCalls.length > fillsBefore);
});
