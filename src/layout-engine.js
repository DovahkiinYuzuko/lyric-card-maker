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
    value: 'Meiryo',
    labelKey: 'style.fonts.Meiryo',
    css: '"Meiryo", "Hiragino Kaku Gothic ProN", sans-serif',
    cp932: Object.freeze([131, 129, 131, 67, 131, 138, 131, 73])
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
  bgOpacity: 0.72,
  bandWidthPct: 44,
  fontSize: 40,
  lineGap: 34,
  focusYPct: 42,
  marginX: 56,
  scrollMs: 420,
  lastDuration: 4.0
});

export function getFontOption(fontKey) {
  return FONT_OPTIONS.find((f) => f.value === fontKey) || FONT_OPTIONS[0];
}

let budouxParser = null;
const phraseCache = new Map();
const jaSegmenter = (typeof Intl !== 'undefined' && Intl.Segmenter)
  ? new Intl.Segmenter('ja', { granularity: 'word' })
  : null;

export async function initBudouX({ onLoaded, logger = defaultLogger } = {}) {
  logger.enter('initBudouX', { url: BUDOUX_URL });
  try {
    const mod = await import(BUDOUX_URL);
    if (mod && typeof mod.loadDefaultJapaneseParser === 'function') {
      budouxParser = mod.loadDefaultJapaneseParser();
      phraseCache.clear();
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
  if (phraseCache.has(text)) return phraseCache.get(text);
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
  phraseCache.set(text, chunks);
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

export function easeOutCubic(x) {
  const t = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - t, 3);
}

export function getCueTiming(cues, scrollMs, t) {
  if (!cues || cues.length === 0) return { activeIndex: -1, progress: 1 };
  let activeIndex = -1;
  for (let i = 0; i < cues.length; i++) {
    if (t >= cues[i].start) {
      activeIndex = i;
    } else {
      break;
    }
  }
  if (activeIndex < 0) return { activeIndex: -1, progress: 1 };
  const elapsed = t - cues[activeIndex].start;
  const durSec = Math.max(0.05, scrollMs / 1000);
  const progress = easeOutCubic(elapsed / durSec);
  return { activeIndex, progress };
}

export function createRenderSnapshot(state) {
  const cuesCopy = Array.isArray(state.cues)
    ? state.cues.map((c) => Object.freeze({ id: c.id, start: c.start, end: c.end, text: c.text }))
    : [];
  return Object.freeze({
    position: state.position,
    textAlign: state.textAlign,
    resolutionKey: state.resolutionKey,
    width: state.width,
    height: state.height,
    fontKey: state.fontKey,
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
