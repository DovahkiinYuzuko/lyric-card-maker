import { getFontOption, wrapTextLines, computeTextPlacement, getCueTiming } from './layout-engine.js';

const checkerPatternCache = new WeakMap();

function createCheckerTileCanvas(cell) {
  const size = cell * 2;
  let tile = null;
  if (typeof OffscreenCanvas === 'function') {
    tile = new OffscreenCanvas(size, size);
  } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
  }
  if (!tile) return null;

  const tileCtx = tile.getContext('2d');
  if (!tileCtx) return null;

  tileCtx.fillStyle = '#323236';
  tileCtx.fillRect(0, 0, cell, cell);
  tileCtx.fillStyle = '#222226';
  tileCtx.fillRect(cell, 0, cell, cell);
  tileCtx.fillStyle = '#222226';
  tileCtx.fillRect(0, cell, cell, cell);
  tileCtx.fillStyle = '#323236';
  tileCtx.fillRect(cell, cell, cell, cell);
  return tile;
}

function getCheckerPattern(targetCtx, cell) {
  const cached = checkerPatternCache.get(targetCtx);
  if (cached && cached.cell === cell) {
    return cached.pattern;
  }
  if (typeof targetCtx.createPattern !== 'function') {
    return null;
  }
  const tile = createCheckerTileCanvas(cell);
  if (!tile) return null;

  const pattern = targetCtx.createPattern(tile, 'repeat');
  if (pattern) {
    checkerPatternCache.set(targetCtx, { cell, pattern });
  }
  return pattern;
}

export function drawFadeBand(targetCtx, w, h, style) {
  const bandW = Math.round(w * (style.bandWidthPct / 100));
  const alpha = style.bgOpacity;
  if (alpha <= 0 || bandW <= 0) return;

  if (style.bandWidthPct >= 100) {
    targetCtx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    targetCtx.fillRect(0, 0, w, h);
    return;
  }

  let grad;
  if (style.position === 'left') {
    grad = targetCtx.createLinearGradient(0, 0, bandW, 0);
    grad.addColorStop(0, `rgba(0, 0, 0, ${alpha})`);
    grad.addColorStop(0.68, `rgba(0, 0, 0, ${(alpha * 0.82).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    targetCtx.fillStyle = grad;
    targetCtx.fillRect(0, 0, bandW, h);
  } else {
    const startX = w - bandW;
    grad = targetCtx.createLinearGradient(w, 0, startX, 0);
    grad.addColorStop(0, `rgba(0, 0, 0, ${alpha})`);
    grad.addColorStop(0.68, `rgba(0, 0, 0, ${(alpha * 0.82).toFixed(3)})`);
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    targetCtx.fillStyle = grad;
    targetCtx.fillRect(startX, 0, bandW, h);
  }
}

export function drawPreviewBackdrop(targetCtx, w, h, bgConfig) {
  if (bgConfig.bgMode === 'image' && bgConfig.bgImage) {
    const img = bgConfig.bgImage;
    const scale = Math.max(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    targetCtx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return;
  }

  if (bgConfig.bgMode === 'checker') {
    const cell = Math.max(20, Math.round(Math.min(w, h) / 26));
    const pattern = getCheckerPattern(targetCtx, cell);
    targetCtx.fillStyle = pattern || '#222226';
    targetCtx.fillRect(0, 0, w, h);
    return;
  }

  const bgGrad = targetCtx.createLinearGradient(0, 0, w, h);
  bgGrad.addColorStop(0, '#1c2536');
  bgGrad.addColorStop(0.55, '#2b3145');
  bgGrad.addColorStop(1, '#3b2b3d');
  targetCtx.fillStyle = bgGrad;
  targetCtx.fillRect(0, 0, w, h);

  const glow1 = targetCtx.createRadialGradient(w * 0.35, h * 0.32, 10, w * 0.35, h * 0.32, w * 0.42);
  glow1.addColorStop(0, 'rgba(120, 175, 220, 0.30)');
  glow1.addColorStop(1, 'rgba(120, 175, 220, 0)');
  targetCtx.fillStyle = glow1;
  targetCtx.fillRect(0, 0, w, h);

  const glow2 = targetCtx.createRadialGradient(w * 0.72, h * 0.68, 10, w * 0.72, h * 0.68, w * 0.38);
  glow2.addColorStop(0, 'rgba(210, 130, 155, 0.28)');
  glow2.addColorStop(1, 'rgba(210, 130, 155, 0)');
  targetCtx.fillStyle = glow2;
  targetCtx.fillRect(0, 0, w, h);
}

export function renderLyricCardToContext(targetCtx, w, h, t, bgType, renderConfig) {
  targetCtx.clearRect(0, 0, w, h);

  if (bgType === 'preview') {
    drawPreviewBackdrop(targetCtx, w, h, renderConfig);
  } else if (bgType === 'black') {
    targetCtx.fillStyle = '#000000';
    targetCtx.fillRect(0, 0, w, h);
  }

  drawFadeBand(targetCtx, w, h, renderConfig);

  const cues = renderConfig.cues;
  if (!cues || cues.length === 0) return -1;

  const fontCfg = getFontOption(renderConfig.fontKey);
  const placement = computeTextPlacement({
    width: w,
    height: h,
    bandWidthPct: renderConfig.bandWidthPct,
    position: renderConfig.position,
    textAlign: renderConfig.textAlign,
    marginX: renderConfig.marginX,
    focusYPct: renderConfig.focusYPct
  });
  const maxTextW = placement.maxTextW;
  const baseSize = renderConfig.fontSize;
  const activeScale = 1.12;
  const lineHeight = baseSize * 1.38;

  targetCtx.font = `700 ${Math.round(baseSize * activeScale)}px ${fontCfg.css}`;
  const blocks = [];
  let cursorY = 0;
  for (let i = 0; i < cues.length; i++) {
    const lines = wrapTextLines(targetCtx, cues[i].text, maxTextW);
    const blockH = lines.length * lineHeight;
    blocks.push({
      index: i,
      lines,
      topY: cursorY,
      centerY: cursorY + blockH / 2,
      height: blockH
    });
    cursorY += blockH + renderConfig.lineGap;
  }

  const {
    activeIndex,
    anchorIndex,
    scrollFromIndex,
    prevHighlightIndex,
    progress,
    fadeOutProgress
  } = getCueTiming(cues, renderConfig.scrollMs, t);

  let scrollY;
  if (activeIndex >= 0 && scrollFromIndex !== anchorIndex) {
    const prevY = blocks[scrollFromIndex].centerY;
    const curY = blocks[anchorIndex].centerY;
    scrollY = prevY + (curY - prevY) * progress;
  } else {
    const safeAnchor = Math.max(0, Math.min(blocks.length - 1, anchorIndex));
    scrollY = blocks[safeAnchor].centerY;
  }

  const focusY = placement.focusY;
  const topFadeZone = h * 0.14;
  const bottomFadeZone = h * 0.16;
  const textX = placement.textX;
  const align = placement.align;

  targetCtx.save();
  targetCtx.textAlign = align;
  targetCtx.textBaseline = 'middle';

  const hasStartedFirstCue = t >= cues[0].start;

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const screenCenterY = focusY + (b.centerY - scrollY);
    const blockTop = screenCenterY - b.height / 2;
    const blockBottom = screenCenterY + b.height / 2;

    if (blockBottom < -40 || blockTop > h + 40) continue;

    let emphasis = 0;
    if (i === activeIndex) {
      emphasis = progress;
    } else if (activeIndex >= 0 && i === prevHighlightIndex && progress < 1) {
      emphasis = 1 - progress;
    } else if (activeIndex < 0 && i === prevHighlightIndex && fadeOutProgress < 1) {
      emphasis = 1 - fadeOutProgress;
    }

    const isPast = activeIndex >= 0
      ? i < activeIndex
      : (hasStartedFirstCue && i <= anchorIndex);
    const baseAlpha = isPast ? 0.34 : 0.48;
    const lineAlpha = baseAlpha + (1 - baseAlpha) * emphasis;

    let edgeFade = 1;
    if (screenCenterY < topFadeZone) {
      edgeFade = Math.max(0, screenCenterY / topFadeZone);
    } else if (screenCenterY > h - bottomFadeZone) {
      edgeFade = Math.max(0, (h - screenCenterY) / bottomFadeZone);
    }

    const finalAlpha = Math.max(0, Math.min(1, lineAlpha * edgeFade));
    if (finalAlpha <= 0.01) continue;

    const size = baseSize * (1 + (activeScale - 1) * emphasis);
    const weight = emphasis > 0.35 ? 700 : 500;

    targetCtx.save();
    targetCtx.globalAlpha = finalAlpha;
    targetCtx.font = `${weight} ${size.toFixed(1)}px ${fontCfg.css}`;
    targetCtx.fillStyle = '#ffffff';
    targetCtx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    targetCtx.shadowBlur = emphasis > 0.3 ? Math.max(8, size * 0.24) : 4;
    targetCtx.shadowOffsetX = 0;
    targetCtx.shadowOffsetY = 2;

    const startLineY = screenCenterY - b.height / 2 + lineHeight / 2;
    for (let li = 0; li < b.lines.length; li++) {
      targetCtx.fillText(b.lines[li], textX, startLineY + li * lineHeight);
    }
    targetCtx.restore();
  }

  targetCtx.restore();
  return activeIndex;
}
