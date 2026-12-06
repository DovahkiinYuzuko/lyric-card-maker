import { createLogger } from './logger.js';

const BUDOUX_URL = 'https://cdn.jsdelivr.net/npm/budoux@0.10.5/module/index.js';
const defaultLogger = createLogger('layout-engine');

export const RESOLUTION_OPTIONS = Object.freeze([
  Object.freeze({ value: '1920x1080', labelKey: 'style.resolutions.1920x1080' }),
  Object.freeze({ value: '1280x720', labelKey: 'style.resolutions.1280x720' }),
  Object.freeze({ value: '1080x1920', labelKey: 'style.resolutions.1080x1920' }),
  Object.freeze({ value: '640x1080', labelKey: 'style.resolutions.640x1080' }),
  Object.freeze({ value: 'custom', labelKey: 'style.resolutions.custom' })
]);

export const FONT_OPTIONS = Object.freeze([
  Object.freeze({
    value: 'Yu Gothic',
    labelKey: 'style.fonts.Yu Gothic',
    css: '"Yu Gothic", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif',
    cp932: Object.freeze([159, 224, 131, 83, 131, 86, 131, 98, 131, 78])
  }),
  Object.freeze({
    value: 'Yu Mincho',
    labelKey: 'style.fonts.Yu Mincho',
    css: '"Yu Mincho", "Hiragino Mincho ProN", "Noto Serif JP", serif',
    cp932: Object.freeze([159, 224, 150, 190, 146, 169])
  }),
  Object.freeze({
    value: 'Meiryo',
    labelKey: 'style.fonts.Meiryo',
    css: '"Meiryo", "Hiragino Kaku Gothic ProN", sans-serif',
    cp932: Object.freeze([131, 129, 131, 67, 131, 138, 131, 73])
  }),
  Object.freeze({
    value: 'BIZ UDPGothic',
    labelKey: 'style.fonts.BIZ UDPGothic',
    css: '"BIZ UDPGothic", "BIZ UDPゴシック", "Yu Gothic", sans-serif',
    cp932: Object.freeze([66, 73, 90, 32, 85, 68, 80, 131, 83, 131, 86, 131, 98, 131, 78])
  }),
  Object.freeze({
    value: 'BIZ UDPMincho',
    labelKey: 'style.fonts.BIZ UDPMincho',
    css: '"BIZ UDPMincho", "BIZ UDP明朝", "Yu Mincho", serif',
    cp932: Object.freeze([66, 73, 90, 32, 85, 68, 80, 150, 190, 146, 169])
  }),
  Object.freeze({
    value: 'MS PGothic',
    labelKey: 'style.fonts.MS PGothic',
    css: '"MS PGothic", "ＭＳ Ｐゴシック", "Hiragino Kaku Gothic ProN", sans-serif',
    cp932: Object.freeze([130, 108, 130, 114, 32, 130, 111, 131, 83, 131, 86, 131, 98, 131, 78])
  }),
  Object.freeze({
    value: 'MS PMincho',
    labelKey: 'style.fonts.MS PMincho',
    css: '"MS PMincho", "ＭＳ Ｐ明朝", "Hiragino Mincho ProN", serif',
    cp932: Object.freeze([130, 108, 130, 114, 32, 130, 111, 150, 190, 146, 169])
  }),
  Object.freeze({
    value: 'MS UI Gothic',
    labelKey: 'style.fonts.MS UI Gothic',
    css: '"MS UI Gothic", "Hiragino Kaku Gothic ProN", sans-serif',
    cp932: Object.freeze([77, 83, 32, 85, 73, 32, 71, 111, 116, 104, 105, 99])
  })
]);

export const DEFAULT_STYLE = Object.freeze({
  position: 'left',
  textAlign: 'left',
  resolutionKey: '1920x1080',
  width: 1920,
  height: 1080,
  fontKey: 'Yu Gothic',
  customFont: null,
  bgOpacity: 0.72,
  bandWidthPct: 44,
  fontSize: 40,
  lineGap: 34,
  focusYPct: 42,
  marginX: 56,
  scrollMs: 420,
  lastDuration: 4.0
});

const PRINTABLE_ASCII_RE = /^[\x20-\x7e]+$/;

export function getFontOption(fontKey, customFont = null) {
  const preset = FONT_OPTIONS.find((f) => f.value === fontKey) || FONT_OPTIONS[0];
  if (customFont && typeof customFont.family === 'string' && customFont.family.trim().length > 0) {
    const safeFamily = customFont.family.replace(/["\\]/g, '').trim();
    if (safeFamily) {
      return {
        value: safeFamily,
        labelKey: preset.labelKey,
        css: `"${safeFamily}", ${preset.css}`,
        cp932: preset.cp932,
        isCustom: true,
        customSource: customFont.source || 'file',
        displayName: customFont.displayName || safeFamily
      };
    }
  }
  return preset;
}

export function resolveExoFontBytes(fontKey, customFont = null) {
  const preset = FONT_OPTIONS.find((f) => f.value === fontKey) || FONT_OPTIONS[0];
  if (!customFont || !customFont.family) {
    return { bytes: preset.cp932, usedFallback: false, resolvedName: preset.value };
  }
  const rawName = typeof customFont.displayName === 'string' ? customFont.displayName.trim() : '';
  if (customFont.source === 'local' && rawName.length > 0 && PRINTABLE_ASCII_RE.test(rawName)) {
    const asciiBytes = [];
    for (let i = 0; i < rawName.length; i++) {
      asciiBytes.push(rawName.charCodeAt(i) & 0x7f);
    }
    return { bytes: asciiBytes, usedFallback: false, resolvedName: rawName };
  }
  return { bytes: preset.cp932, usedFallback: true, resolvedName: preset.value };
}

export const PHRASE_CACHE_LIMIT = 2000;
export const LAYOUT_CACHE_LIMIT = 64;

let budouxParser = null;
const phraseCache = new Map();
const layoutBlocksCache = new Map();
const jaSegmenter = (typeof Intl !== 'undefined' && Intl.Segmenter)
  ? new Intl.Segmenter('ja', { granularity: 'word' })
  : null;

function setBoundedCacheEntry(cache, key, value, limit) {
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

export function clearLayoutCaches() {
  phraseCache.clear();
  layoutBlocksCache.clear();
}

export function getPhraseCacheSize() {
  return phraseCache.size;
}

export async function initBudouX({ onLoaded, logger = defaultLogger } = {}) {
  logger.enter('initBudouX', { url: BUDOUX_URL });
  try {
    const mod = await import(BUDOUX_URL);
    if (mod && typeof mod.loadDefaultJapaneseParser === 'function') {
      budouxParser = mod.loadDefaultJapaneseParser();
      clearLayoutCaches();
      logger.success('initBudouX');
      if (typeof onLoaded === 'function') {
        onLoaded();
      }
      return true;
    }
    logger.warn('BudouX module loaded without loadDefaultJapaneseParser; keeping Intl.Segmenter fallback');
    return false;
  } catch (err) {
    logger.warn('BudouX unavailable; keeping Intl.Segmenter fallback', {
      reason: err instanceof Error ? err.message : String(err)
    });
    return false;
  }
}

export function segmentPhrases(text) {
  if (phraseCache.has(text)) {
    const cached = phraseCache.get(text);
    phraseCache.delete(text);
    phraseCache.set(text, cached);
    return cached;
  }
  let chunks;
  if (budouxParser) {
    chunks = budouxParser.parse(text);
  } else if (jaSegmenter) {
    const raw = [...jaSegmenter.segment(text)].map((s) => s.segment);
    chunks = [];
    for (const seg of raw) {
      if (chunks.length > 0 && /^[ぁ-んー、。！？!?）)」』]+$/.test(seg) && seg.length <= 2) {
        chunks[chunks.length - 1] += seg;
      } else {
        chunks.push(seg);
      }
    }
  } else {
    chunks = [...text];
  }
  setBoundedCacheEntry(phraseCache, text, chunks, PHRASE_CACHE_LIMIT);
  return chunks;
}

export function wrapTextLines(targetCtx, text, maxWidth) {
  const explicitLines = text.split('\n');
  const out = [];
  for (const rawLine of explicitLines) {
    if (targetCtx.measureText(rawLine).width <= maxWidth) {
      out.push(rawLine);
      continue;
    }
    const phrases = segmentPhrases(rawLine);
    let cur = '';
    for (const phrase of phrases) {
      const test = cur + phrase;
      if (cur && targetCtx.measureText(test).width > maxWidth) {
        out.push(cur);
        cur = '';
      }
      if (targetCtx.measureText(phrase).width > maxWidth) {
        for (const ch of phrase) {
          const subTest = cur + ch;
          if (cur && targetCtx.measureText(subTest).width > maxWidth) {
            out.push(cur);
            cur = ch;
          } else {
            cur = subTest;
          }
        }
      } else {
        cur += phrase;
      }
    }
    if (cur) out.push(cur);
  }
  return out;
}

export function buildLayoutBlocks(targetCtx, renderConfig, placement) {
  const cues = renderConfig.cues;
  if (!cues || cues.length === 0) return [];

  const fontCfg = getFontOption(renderConfig.fontKey, renderConfig.customFont);
  const baseSize = renderConfig.fontSize;
  const activeScale = 1.12;
  const lineHeight = baseSize * 1.38;
  const maxTextW = placement.maxTextW;
  const lineGap = renderConfig.lineGap;

  let cueKey = '';
  for (let i = 0; i < cues.length; i++) {
    cueKey += (i === 0 ? '' : '\u001f') + cues[i].text;
  }
  const cacheKey = `${budouxParser ? 1 : 0}|${fontCfg.value}|${baseSize}|${lineGap}|${maxTextW}|${cueKey}`;

  if (layoutBlocksCache.has(cacheKey)) {
    const cached = layoutBlocksCache.get(cacheKey);
    layoutBlocksCache.delete(cacheKey);
    layoutBlocksCache.set(cacheKey, cached);
    return cached;
  }

  targetCtx.font = `700 ${Math.round(baseSize * activeScale)}px ${fontCfg.css}`;
  const blocks = [];
  let cursorY = 0;
  for (let i = 0; i < cues.length; i++) {
    const lines = Object.freeze(wrapTextLines(targetCtx, cues[i].text, maxTextW));
    const blockH = lines.length * lineHeight;
    blocks.push(Object.freeze({
      index: i,
      lines,
      topY: cursorY,
      centerY: cursorY + blockH / 2,
      height: blockH
    }));
    cursorY += blockH + lineGap;
  }
  const frozenBlocks = Object.freeze(blocks);
  setBoundedCacheEntry(layoutBlocksCache, cacheKey, frozenBlocks, LAYOUT_CACHE_LIMIT);
  return frozenBlocks;
}

export function easeOutCubic(x) {
  const t = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - t, 3);
}

export function computeTextPlacement({
  width,
  height,
  bandWidthPct,
  position,
  textAlign,
  marginX,
  focusYPct
}) {
  const bandW = Math.round(width * (bandWidthPct / 100));
  const maxTextW = Math.max(140, bandW - marginX * 1.6);

  let textX;
  let align;
  if (position === 'left') {
    if (textAlign === 'left') {
      align = 'left';
      textX = marginX;
    } else {
      align = 'right';
      textX = Math.max(marginX + 100, bandW - marginX * 0.85);
    }
  } else {
    if (textAlign === 'right') {
      align = 'right';
      textX = width - marginX;
    } else {
      align = 'left';
      textX = Math.min(width - marginX - 100, width - bandW + marginX * 0.85);
    }
  }

  const focusY = height * (focusYPct / 100);
  const exoPosX = textX - (width / 2);
  const exoPosY = focusY - (height / 2);
  const exoAlign = align === 'left' ? 3 : 5;

  return Object.freeze({
    bandW,
    maxTextW,
    align,
    textX,
    focusY,
    exoPosX,
    exoPosY,
    exoAlign
  });
}

export function getCueTiming(cues, scrollMs, t) {
  if (!cues || cues.length === 0) {
    return {
      activeIndex: -1,
      anchorIndex: -1,
      scrollFromIndex: -1,
      prevHighlightIndex: -1,
      progress: 1,
      fadeOutProgress: 0
    };
  }

  let lastStarted = -1;
  for (let i = 0; i < cues.length; i++) {
    if (t >= cues[i].start) {
      lastStarted = i;
    } else {
      break;
    }
  }

  if (lastStarted < 0) {
    return {
      activeIndex: -1,
      anchorIndex: 0,
      scrollFromIndex: 0,
      prevHighlightIndex: -1,
      progress: 1,
      fadeOutProgress: 0
    };
  }

  const cur = cues[lastStarted];
  const durSec = Math.max(0.05, scrollMs / 1000);
  const hasExplicitEnd = Number.isFinite(cur.end);

  if (hasExplicitEnd && t >= cur.end) {
    const sinceEnd = t - cur.end;
    const fadeOutProgress = easeOutCubic(sinceEnd / durSec);
    return {
      activeIndex: -1,
      anchorIndex: lastStarted,
      scrollFromIndex: lastStarted,
      prevHighlightIndex: fadeOutProgress < 1 ? lastStarted : -1,
      progress: 1,
      fadeOutProgress
    };
  }

  const elapsed = t - cur.start;
  const progress = easeOutCubic(elapsed / durSec);
  const prevCue = lastStarted > 0 ? cues[lastStarted - 1] : null;
  const contiguousFromPrev = prevCue
    ? (!Number.isFinite(prevCue.end) || (cur.start - prevCue.end) <= 0.001)
    : false;

  return {
    activeIndex: lastStarted,
    anchorIndex: lastStarted,
    scrollFromIndex: lastStarted > 0 ? lastStarted - 1 : 0,
    prevHighlightIndex: contiguousFromPrev ? lastStarted - 1 : -1,
    progress,
    fadeOutProgress: 0
  };
}

export function createRenderSnapshot(state) {
  const cuesCopy = Array.isArray(state.cues)
    ? state.cues.map((c) => Object.freeze({ id: c.id, start: c.start, end: c.end, text: c.text }))
    : [];
  const cf = state.customFont;
  const localNamesCopy = cf && Array.isArray(cf.localNames) && cf.localNames.length > 0
    ? Object.freeze(cf.localNames.map((name) => String(name)))
    : null;
  const customFontCopy = cf && typeof cf.family === 'string' && cf.family
    ? Object.freeze({
      source: cf.source || 'file',
      family: cf.family,
      displayName: cf.displayName || cf.family,
      buffer: cf.buffer instanceof ArrayBuffer ? cf.buffer.slice(0) : null,
      localNames: localNamesCopy
    })
    : null;
  return Object.freeze({
    position: state.position,
    textAlign: state.textAlign,
    resolutionKey: state.resolutionKey,
    width: state.width,
    height: state.height,
    fontKey: state.fontKey,
    customFont: customFontCopy,
    bgOpacity: state.bgOpacity,
    bandWidthPct: state.bandWidthPct,
    fontSize: state.fontSize,
    lineGap: state.lineGap,
    focusYPct: state.focusYPct,
    marginX: state.marginX,
    scrollMs: state.scrollMs,
    lastDuration: state.lastDuration,
    title: state.title,
    totalDuration: state.totalDuration,
    cues: Object.freeze(cuesCopy)
  });
}
