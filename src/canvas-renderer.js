import { getFontOption, buildLayoutBlocks, computeBandGeometry, computeTextPlacement, getCueTiming } from './layout-engine.js';

const checkerPatternCache = new WeakMap();
const fadeBandCache = new Map();
const blockSpriteCache = new Map();
const FADE_BAND_CACHE_LIMIT = 16;
const BLOCK_SPRITE_CACHE_LIMIT = 120;
const ACTIVE_SCALE = 1.12;

function setBoundedMapEntry(cache, key, value, limit) {
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= limit) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      cache.delete(oldestKey);
    }
  }
  cache.set(key, value);
}

function createScratchCanvas(width, height) {
  const safeW = Math.max(1, Math.ceil(width));
  const safeH = Math.max(1, Math.ceil(height));
  if (typeof OffscreenCanvas === 'function') {
    return new OffscreenCanvas(safeW, safeH);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = safeW;
    canvas.height = safeH;
    return canvas;
  }
  return null;
}

export function clearRendererCaches() {
  fadeBandCache.clear();
  blockSpriteCache.clear();
}

function createCheckerTileCanvas(cell) {
  const size = cell * 2;
  const tile = createScratchCanvas(size, size);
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

const BAYER_4X4 = Object.freeze([
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5
]);
const FADE_GRADIENT_STEPS = 16;

export function computeFadeBandAlphaAt(normPos, maxAlpha, fadePct = 55) {
  const safeMax = Math.max(0, Math.min(1, Number.isFinite(maxAlpha) ? maxAlpha : 0));
  if (safeMax <= 0) return 0;
  const pos = Math.max(0, Math.min(1, Number.isFinite(normPos) ? normPos : 0));
  const fadeFrac = Math.max(0, Math.min(1, (Number.isFinite(fadePct) ? fadePct : 55) / 100));
  if (fadeFrac <= 0) {
    return pos < 1 ? safeMax : 0;
  }
  const solidEnd = 1 - fadeFrac;
  if (pos <= solidEnd) {
    return safeMax;
  }
  const t = Math.max(0, Math.min(1, (pos - solidEnd) / fadeFrac));
  // Ken Perlin smootherstep: zero 1st and 2nd derivatives at both t=0 and t=1 to avoid Mach bands
  const s = t * t * t * (t * (t * 6 - 15) + 10);
  return safeMax * (1 - s);
}

function applySmootherstepStops(grad, maxAlpha, fadePct) {
  const fadeFrac = Math.max(0, Math.min(1, (Number.isFinite(fadePct) ? fadePct : 55) / 100));
  if (fadeFrac <= 0) {
    grad.addColorStop(0, `rgba(0, 0, 0, ${maxAlpha})`);
    grad.addColorStop(1, `rgba(0, 0, 0, ${maxAlpha})`);
    return;
  }
  const solidEnd = 1 - fadeFrac;
  grad.addColorStop(0, `rgba(0, 0, 0, ${maxAlpha})`);
  if (solidEnd > 0.001) {
    grad.addColorStop(Number(solidEnd.toFixed(4)), `rgba(0, 0, 0, ${maxAlpha})`);
  }
  for (let i = 1; i <= FADE_GRADIENT_STEPS; i++) {
    const frac = i / FADE_GRADIENT_STEPS;
    const stopPos = Math.min(1, solidEnd + fadeFrac * frac);
    const a = i === FADE_GRADIENT_STEPS ? 0 : computeFadeBandAlphaAt(stopPos, maxAlpha, fadePct);
    const aStr = a === 0 ? '0' : Number(a.toFixed(4)).toString();
    grad.addColorStop(Number(stopPos.toFixed(4)), `rgba(0, 0, 0, ${aStr})`);
  }
}

export function drawFadeBand(targetCtx, w, h, style) {
  const isBandOnly = Boolean(style.bandOnly || style.resolutionKey === 'band-only');
  const { totalBandW: bandW, effectiveFadePct: fadePct } = computeBandGeometry({
    width: w,
    baseWidth: style.baseWidth,
    bandWidthPct: style.bandWidthPct,
    bandFadePct: style.bandFadePct,
    bandOnly: isBandOnly
  });
  const alpha = style.bgOpacity;
  if (alpha <= 0 || bandW <= 0) return;

  const drawX = style.position === 'left' ? 0 : (w - bandW);
  if (fadePct <= 0) {
    targetCtx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
    targetCtx.fillRect(drawX, 0, bandW, h);
    return;
  }

  const canUsePatternDither = typeof targetCtx.createPattern === 'function';
  if (typeof targetCtx.drawImage === 'function' || canUsePatternDither) {
    const cacheKey = `${bandW}|${alpha}|${Number(fadePct.toFixed(4))}|${style.position}|${canUsePatternDither ? 'd4' : 'g1'}`;
    let cached = fadeBandCache.get(cacheKey);
    if (!cached) {
      const tileH = canUsePatternDither ? 4 : 1;
      const scratch = createScratchCanvas(bandW, tileH);
      const sctx = scratch ? scratch.getContext('2d') : null;
      if (scratch && sctx) {
        if (canUsePatternDither && typeof sctx.createImageData === 'function' && typeof sctx.putImageData === 'function') {
          const imgData = sctx.createImageData(bandW, 4);
          const data = imgData.data;
          const isLeft = style.position === 'left';
          const denom = Math.max(1, bandW - 1);
          for (let x = 0; x < bandW; x++) {
            const normPos = isLeft ? (x / denom) : ((bandW - 1 - x) / denom);
            const exactAlpha255 = computeFadeBandAlphaAt(normPos, alpha, fadePct) * 255;
            for (let y = 0; y < 4; y++) {
              let aByte;
              if (exactAlpha255 <= 0) {
                aByte = 0;
              } else if (exactAlpha255 >= 255) {
                aByte = 255;
              } else {
                const bayer = (BAYER_4X4[(y << 2) | (x & 3)] + 0.5) / 16 - 0.5;
                aByte = Math.max(0, Math.min(255, Math.round(exactAlpha255 + bayer)));
              }
              const idx = (y * bandW + x) * 4;
              data[idx] = 0;
              data[idx + 1] = 0;
              data[idx + 2] = 0;
              data[idx + 3] = aByte;
            }
          }
          sctx.putImageData(imgData, 0, 0);
          cached = { canvas: scratch, mode: 'pattern' };
        } else {
          const grad = style.position === 'left'
            ? sctx.createLinearGradient(0, 0, bandW, 0)
            : sctx.createLinearGradient(bandW, 0, 0, 0);
          applySmootherstepStops(grad, alpha, fadePct);
          sctx.fillStyle = grad;
          sctx.fillRect(0, 0, bandW, tileH);
          cached = { canvas: scratch, mode: 'stretch' };
        }
        setBoundedMapEntry(fadeBandCache, cacheKey, cached, FADE_BAND_CACHE_LIMIT);
      }
    } else {
      fadeBandCache.delete(cacheKey);
      fadeBandCache.set(cacheKey, cached);
    }

    if (cached) {
      if (cached.mode === 'pattern' && canUsePatternDither) {
        const pattern = targetCtx.createPattern(cached.canvas, 'repeat-y');
        if (pattern) {
          targetCtx.save();
          if (drawX !== 0 && typeof targetCtx.translate === 'function') {
            targetCtx.translate(drawX, 0);
            targetCtx.fillStyle = pattern;
            targetCtx.fillRect(0, 0, bandW, h);
          } else {
            targetCtx.fillStyle = pattern;
            targetCtx.fillRect(drawX, 0, bandW, h);
          }
          targetCtx.restore();
          return;
        }
      }
      if (typeof targetCtx.drawImage === 'function') {
        targetCtx.drawImage(cached.canvas, drawX, 0, bandW, h);
        return;
      }
    }
  }

  let grad;
  if (style.position === 'left') {
    grad = targetCtx.createLinearGradient(0, 0, bandW, 0);
    applySmootherstepStops(grad, alpha, fadePct);
    targetCtx.fillStyle = grad;
    targetCtx.fillRect(0, 0, bandW, h);
  } else {
    const startX = w - bandW;
    grad = targetCtx.createLinearGradient(w, 0, startX, 0);
    applySmootherstepStops(grad, alpha, fadePct);
    targetCtx.fillStyle = grad;
    targetCtx.fillRect(startX, 0, bandW, h);
  }
}

export function drawPreviewBackdrop(targetCtx, w, h, bgConfig) {
  if (
    bgConfig.bgMode === 'video' &&
    bgConfig.bgVideo &&
    bgConfig.bgVideo.videoWidth > 0 &&
    bgConfig.bgVideo.videoHeight > 0 &&
    (bgConfig.bgVideo.readyState === undefined || bgConfig.bgVideo.readyState >= 2)
  ) {
    const vid = bgConfig.bgVideo;
    const scale = Math.max(w / vid.videoWidth, h / vid.videoHeight);
    const dw = vid.videoWidth * scale;
    const dh = vid.videoHeight * scale;
    targetCtx.drawImage(vid, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return;
  }

  if (bgConfig.bgMode === 'image' && bgConfig.bgImage && bgConfig.bgImage.width > 0 && bgConfig.bgImage.height > 0) {
    const img = bgConfig.bgImage;
    const scale = Math.max(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    targetCtx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
    return;
  }

  if (bgConfig.bgMode === 'light') {
    const lightGrad = targetCtx.createLinearGradient(0, 0, w, h);
    lightGrad.addColorStop(0, '#eef2f7');
    lightGrad.addColorStop(0.55, '#dfe6ef');
    lightGrad.addColorStop(1, '#f3ece4');
    targetCtx.fillStyle = lightGrad;
    targetCtx.fillRect(0, 0, w, h);

    const softGlow = targetCtx.createRadialGradient(w * 0.3, h * 0.25, 10, w * 0.3, h * 0.25, w * 0.45);
    softGlow.addColorStop(0, 'rgba(255, 255, 255, 0.72)');
    softGlow.addColorStop(1, 'rgba(255, 255, 255, 0)');
    targetCtx.fillStyle = softGlow;
    targetCtx.fillRect(0, 0, w, h);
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

function getOrCreateBlockSprite(targetCtx, block, {
  state,
  baseSize,
  lineHeight,
  fontCfg,
  align
}) {
  const isActive = state === 'active';
  const size = isActive ? (baseSize * ACTIVE_SCALE) : baseSize;
  const weight = isActive ? 700 : 500;
  const shadowBlur = isActive ? Math.max(8, size * 0.24) : 4;
  const key = `${state}|${fontCfg.value}|${baseSize}|${align}|${block.lines.join('\n')}`;

  if (blockSpriteCache.has(key)) {
    const cached = blockSpriteCache.get(key);
    blockSpriteCache.delete(key);
    blockSpriteCache.set(key, cached);
    return cached;
  }

  const fontSpec = `${weight} ${size.toFixed(1)}px ${fontCfg.css}`;
  targetCtx.font = fontSpec;
  let maxLineW = 0;
  for (let i = 0; i < block.lines.length; i++) {
    const measured = targetCtx.measureText(block.lines[i]).width;
    if (measured > maxLineW) maxLineW = measured;
  }

  const pad = Math.ceil(shadowBlur * 2 + 12);
  const spriteW = Math.max(2, Math.ceil(maxLineW) + pad * 2);
  const spriteH = Math.max(2, Math.ceil(block.height + size * 0.4) + pad * 2);
  const scratch = createScratchCanvas(spriteW, spriteH);
  const sctx = scratch ? scratch.getContext('2d') : null;
  if (!scratch || !sctx) return null;

  const anchorX = align === 'right' ? (spriteW - pad) : pad;
  const anchorY = spriteH / 2;

  sctx.textAlign = align;
  sctx.textBaseline = 'middle';
  sctx.font = fontSpec;
  sctx.fillStyle = '#ffffff';
  sctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  sctx.shadowBlur = shadowBlur;
  sctx.shadowOffsetX = 0;
  sctx.shadowOffsetY = 2;

  const startLineY = anchorY - block.height / 2 + lineHeight / 2;
  for (let li = 0; li < block.lines.length; li++) {
    sctx.fillText(block.lines[li], anchorX, startLineY + li * lineHeight);
  }

  const entry = {
    canvas: scratch,
    width: spriteW,
    height: spriteH,
    anchorX,
    anchorY
  };
  setBoundedMapEntry(blockSpriteCache, key, entry, BLOCK_SPRITE_CACHE_LIMIT);
  return entry;
}

function drawBlockSprite(targetCtx, sprite, textX, screenCenterY, alpha, scale) {
  if (alpha <= 0.005) return;
  targetCtx.save();
  targetCtx.globalAlpha = alpha;
  if (Math.abs(scale - 1) <= 0.0005) {
    targetCtx.drawImage(
      sprite.canvas,
      Math.round(textX - sprite.anchorX),
      Math.round(screenCenterY - sprite.anchorY)
    );
  } else {
    const drawW = sprite.width * scale;
    const drawH = sprite.height * scale;
    const drawX = textX - sprite.anchorX * scale;
    const drawY = screenCenterY - sprite.anchorY * scale;
    targetCtx.drawImage(sprite.canvas, drawX, drawY, drawW, drawH);
  }
  targetCtx.restore();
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

  const fontCfg = getFontOption(renderConfig.fontKey, renderConfig.customFont);
  const placement = computeTextPlacement({
    width: w,
    height: h,
    baseWidth: renderConfig.baseWidth,
    bandWidthPct: renderConfig.bandWidthPct,
    bandFadePct: renderConfig.bandFadePct,
    bandOnly: Boolean(renderConfig.bandOnly || renderConfig.resolutionKey === 'band-only'),
    position: renderConfig.position,
    textAlign: renderConfig.textAlign,
    marginX: renderConfig.marginX,
    focusYPct: renderConfig.focusYPct
  });
  const baseSize = renderConfig.fontSize;
  const activeScale = ACTIVE_SCALE;
  const lineHeight = baseSize * 1.38;

  const blocks = Array.isArray(renderConfig.precomputedBlocks) && renderConfig.precomputedBlocks.length === cues.length
    ? renderConfig.precomputedBlocks
    : buildLayoutBlocks(targetCtx, renderConfig, placement);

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

    const canUseSpriteCache = typeof targetCtx.drawImage === 'function' && (
      typeof OffscreenCanvas === 'function' ||
      (typeof document !== 'undefined' && typeof document.createElement === 'function')
    );

    if (canUseSpriteCache) {
      if (emphasis <= 0.001) {
        const normalSprite = getOrCreateBlockSprite(targetCtx, b, {
          state: 'normal',
          baseSize,
          lineHeight,
          fontCfg,
          align
        });
        if (normalSprite) {
          drawBlockSprite(targetCtx, normalSprite, textX, screenCenterY, finalAlpha, 1);
          continue;
        }
      } else if (emphasis >= 0.999) {
        const activeSprite = getOrCreateBlockSprite(targetCtx, b, {
          state: 'active',
          baseSize,
          lineHeight,
          fontCfg,
          align
        });
        if (activeSprite) {
          drawBlockSprite(targetCtx, activeSprite, textX, screenCenterY, finalAlpha, 1);
          continue;
        }
      } else {
        const normalSprite = getOrCreateBlockSprite(targetCtx, b, {
          state: 'normal',
          baseSize,
          lineHeight,
          fontCfg,
          align
        });
        const activeSprite = getOrCreateBlockSprite(targetCtx, b, {
          state: 'active',
          baseSize,
          lineHeight,
          fontCfg,
          align
        });
        if (normalSprite && activeSprite) {
          const targetScale = 1 + (activeScale - 1) * emphasis;
          drawBlockSprite(targetCtx, normalSprite, textX, screenCenterY, finalAlpha * (1 - emphasis), targetScale);
          drawBlockSprite(targetCtx, activeSprite, textX, screenCenterY, finalAlpha * emphasis, targetScale / activeScale);
          continue;
        }
      }
    }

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
