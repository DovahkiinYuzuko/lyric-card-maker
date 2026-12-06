import { createLogger } from './logger.js';

const BUDOUX_URL = 'https://cdn.jsdelivr.net/npm/budoux@0.10.5/module/index.js';
const defaultLogger = createLogger('layout-engine');

export const RESOLUTION_OPTIONS = Object.freeze([
  Object.freeze({ value: '1920x1080', labelKey: 'style.resolutions.1920x1080' }),
  Object.freeze({ value: '1280x720', labelKey: 'style.resolutions.1280x720' }),
  Object.freeze({ value: '1080x1920', labelKey: 'style.resolutions.1080x1920' }),
  Object.freeze({ value: 'band-only', labelKey: 'style.resolutions.band-only' }),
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
  baseWidth: 1920,
  baseHeight: 1080,
  width: 1920,
  height: 1080,
  bandOnly: false,
  fontKey: 'Yu Gothic',
  customFont: null,
  bgOpacity: 0.85,
  bandWidthPct: 36,
  bandFadePct: 12,
  fontSize: 40,
  lineGap: 34,
  focusYPct: 42,
  marginX: 56,
  scrollMs: 420,
  lastDuration: 4.0
});

export function computeBandGeometry({
  width,
  baseWidth,
  bandWidthPct = DEFAULT_STYLE.bandWidthPct,
  bandFadePct = DEFAULT_STYLE.bandFadePct,
  bandOnly = false
}) {
  const safeW = Number.isFinite(width) && width > 0 ? Math.round(width) : 1920;
  const solidPct = Number.isFinite(bandWidthPct)
    ? Math.max(0, Math.min(100, bandWidthPct))
    : DEFAULT_STYLE.bandWidthPct;
  const fadePct = Number.isFinite(bandFadePct)
    ? Math.max(0, Math.min(100, bandFadePct))
    : DEFAULT_STYLE.bandFadePct;

  if (bandOnly) {
    const totalBandW = safeW;
    if (fadePct <= 0) {
      return Object.freeze({
        solidW: totalBandW,
        fadeW: 0,
        totalBandW,
        effectiveFadePct: 0
      });
    }
    let solidW;
    if (Number.isFinite(baseWidth) && baseWidth > 0) {
      solidW = Math.min(totalBandW, Math.round(baseWidth * (solidPct / 100)));
    } else {
      const denom = solidPct + fadePct;
      solidW = denom > 0 ? Math.round(totalBandW * (solidPct / denom)) : totalBandW;
    }
    const fadeW = Math.max(0, totalBandW - solidW);
    const effectiveFadePct = totalBandW > 0 ? (fadeW / totalBandW) * 100 : 0;
    return Object.freeze({
      solidW,
      fadeW,
      totalBandW,
      effectiveFadePct
    });
  }

  const solidW = Math.round(safeW * (solidPct / 100));
  const rawFadeW = Math.round(safeW * (fadePct / 100));
  const fadeW = Math.min(rawFadeW, Math.max(0, safeW - solidW));
  const totalBandW = solidW + fadeW;
  const effectiveFadePct = totalBandW > 0 ? (fadeW / totalBandW) * 100 : 0;
  return Object.freeze({
    solidW,
    fadeW,
    totalBandW,
    effectiveFadePct
  });
}

export function resolveEffectiveDimensions({
  resolutionKey,
  width,
  height,
  baseWidth,
  baseHeight,
  bandWidthPct,
  bandFadePct = DEFAULT_STYLE.bandFadePct
}) {
  if (resolutionKey === 'band-only') {
    const refW = Number.isFinite(baseWidth) && baseWidth > 0 ? baseWidth : (Number.isFinite(width) && width > 0 ? width : 1920);
    const refH = Number.isFinite(baseHeight) && baseHeight > 0 ? baseHeight : (Number.isFinite(height) && height > 0 ? height : 1080);
    const geom = computeBandGeometry({
      width: refW,
      bandWidthPct: Number.isFinite(bandWidthPct) ? Math.max(20, Math.min(100, bandWidthPct)) : DEFAULT_STYLE.bandWidthPct,
      bandFadePct,
      bandOnly: false
    });
    const rawW = Math.max(240, Math.min(refW, geom.totalBandW));
    const evenW = rawW % 2 === 0 ? rawW : Math.min(refW % 2 === 0 ? refW : refW + 1, rawW + 1);
    const evenH = refH % 2 === 0 ? refH : refH + 1;
    return Object.freeze({ width: evenW, height: evenH, bandOnly: true });
  }
  const safeW = Number.isFinite(width) && width > 0 ? width : 1920;
  const safeH = Number.isFinite(height) && height > 0 ? height : 1080;
  return Object.freeze({ width: safeW, height: safeH, bandOnly: false });
}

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
const lineModelCache = new Map();
const layoutBlocksCache = new Map();
const segmenterCache = new Map();
const graphemeSegmenter = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;

const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff\uff65-\uff9f]/;
const BREAKABLE_SPACE_SPLIT_RE = /([ \t\u3000]+)/;
const BREAKABLE_SPACE_ONLY_RE = /^[ \t\u3000]+$/;
const TIER0_SPACE_RE = /\u3000|[ \t]{2,}/;
const NBSP_RE = /[\u00a0\u202f\u2060]/;
const SCRIPT_CHUNK_RE = /(\p{Script=Thai}+|\p{Script=Lao}+|\p{Script=Khmer}+|\p{Script=Myanmar}+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆〇、。，．・：；？！「」『』【】（）〔〕〈〉《》｛｝［］…‥―─～〜]+|[^\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々〆〇、。，．・：；？！「」『』【】（）〔〕〈〉《》｛｝［］…‥―─～〜]+)/gu;
const THAI_RE = /^\p{Script=Thai}+$/u;
const LAO_RE = /^\p{Script=Lao}+$/u;
const KHMER_RE = /^\p{Script=Khmer}+$/u;
const MYANMAR_RE = /^\p{Script=Myanmar}+$/u;
const CJK_CHUNK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HIRAGANA_PARTICLE_RE = /^[ぁ-んー]+$/;

const LINE_START_FORBIDDEN = new Set([
  '、', '。', '，', '．', '・', '：', '；', '？', '！', '!', '?', ',', '.', ':', ';',
  '）', ')', '」', '』', '】', '〕', '〉', '》', '｝', '］', ']', '}', '’', '”',
  'ー', '〜', '～', '…', '‥', '々', '〆', '〇',
  'ぁ', 'ぃ', 'ぅ', 'ぇ', 'ぉ', 'っ', 'ゃ', 'ゅ', 'ょ', 'ゎ',
  'ァ', 'ィ', 'ゥ', 'ェ', 'ォ', 'ッ', 'ャ', 'ュ', 'ョ', 'ヮ', 'ヵ', 'ヶ'
]);

const LINE_END_FORBIDDEN = new Set([
  '（', '(', '「', '『', '【', '〔', '〈', '《', '｛', '［', '[', '{', '‘', '“'
]);

const OPEN_TO_CLOSE_BRACKET = new Map([
  ['(', ')'],
  ['（', '）'],
  ['「', '」'],
  ['『', '』'],
  ['【', '】'],
  ['〔', '〕'],
  ['〈', '〉'],
  ['《', '》'],
  ['[', ']'],
  ['［', '］'],
  ['{', '}'],
  ['｛', '｝'],
  ['“', '”'],
  ['‘', '’']
]);
const CLOSE_BRACKETS = new Set(OPEN_TO_CLOSE_BRACKET.values());

const SENTENCE_END_OR_CLOSE_RE = /^[。！？!?）」』】)〕〉》｝］\]\}”’]$/;
const COMMA_PUNCT_RE = /^[、,，]$/;
const CJK_SPLIT_PUNCT_RE = /^[、。，．・：；？！!?,.:;]$/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const INSEPARABLE_REPEAT_SET = new Set(['…', '‥', '―', '─']);
const BANG_QUESTION_RE = /^[！？!?]$/;
const DIGIT_RE = /^[0-9０-９]$/;
const NUMERIC_UNIT_RE = /^[0-9０-９.,%％円個回秒分時年月日]$/;

const TIER_0_PENALTY = 0.0;
const TIER_1_PENALTY = 0.35;
const COMMA_PENALTY = 1.2;
const TIER_2_PENALTY = 1.6;
const PAREN_NEST_PENALTY = 2.5;
const ORPHAN_PENALTY = 1.2;
const FORBIDDEN_PENALTY = 50.0;
const TIER_4_PENALTY = 200.0;

function getWordSegmenter(locale) {
  if (segmenterCache.has(locale)) {
    return segmenterCache.get(locale);
  }
  let seg = null;
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    try {
      seg = new Intl.Segmenter(locale, { granularity: 'word' });
    } catch (_err) {
      seg = null;
    }
  }
  segmenterCache.set(locale, seg);
  return seg;
}

function splitGraphemes(text) {
  if (!text) return [];
  if (graphemeSegmenter) {
    const out = [];
    for (const seg of graphemeSegmenter.segment(text)) {
      out.push(seg.segment);
    }
    return out;
  }
  return [...text];
}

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
  lineModelCache.clear();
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

function isWordApostrophe(graphemes, index) {
  if (graphemes[index] !== '’') return false;
  const prevG = index > 0 ? graphemes[index - 1] : '';
  const nextG = index + 1 < graphemes.length ? graphemes[index + 1] : '';
  return WORD_CHAR_RE.test(prevG) && WORD_CHAR_RE.test(nextG);
}

function splitLatinOrKeepAllRun(run) {
  // Split NBSP/edge brackets/punctuation and after hyphen/slash while preserving word-internal apostrophes and numeric separators
  const graphemes = splitGraphemes(run);
  if (graphemes.length <= 1) return graphemes;

  const tokens = [];
  let buf = '';
  for (let i = 0; i < graphemes.length; i++) {
    const g = graphemes[i];
    if (NBSP_RE.test(g) || LINE_END_FORBIDDEN.has(g) || g === '"') {
      if (buf) {
        tokens.push(buf);
        buf = '';
      }
      tokens.push(g);
    } else if (isWordApostrophe(graphemes, i)) {
      buf += g;
    } else if (CLOSE_BRACKETS.has(g) || g === '!' || g === '?' || g === ',' || g === '.' || g === ';' || g === ':') {
      // Keep decimal/comma inside numbers (e.g., 3.14, 1,000) attached
      const prevG = i > 0 ? graphemes[i - 1] : '';
      const nextG = i + 1 < graphemes.length ? graphemes[i + 1] : '';
      if ((g === '.' || g === ',') && DIGIT_RE.test(prevG) && DIGIT_RE.test(nextG)) {
        buf += g;
      } else {
        if (buf) {
          tokens.push(buf);
          buf = '';
        }
        tokens.push(g);
      }
    } else if (g === '-' || g === '/') {
      buf += g;
      tokens.push(buf);
      buf = '';
    } else {
      buf += g;
    }
  }
  if (buf) tokens.push(buf);
  return tokens;
}

function splitCjkRun(run, hasKana) {
  // Split out punctuation/brackets cleanly so kinsoku and bracket nesting operate at grapheme boundaries
  const subParts = [];
  const graphemes = splitGraphemes(run);
  let textBuf = '';

  const flushTextBuf = () => {
    if (!textBuf) return;
    if (hasKana) {
      if (budouxParser) {
        const parsed = budouxParser.parse(textBuf);
        for (const p of parsed) {
          if (p) subParts.push(p);
        }
      } else {
        const jaSeg = getWordSegmenter('ja');
        if (jaSeg) {
          const raw = [...jaSeg.segment(textBuf)].map((s) => s.segment);
          const merged = [];
          for (const seg of raw) {
            if (merged.length > 0 && HIRAGANA_PARTICLE_RE.test(seg) && seg.length <= 2) {
              merged[merged.length - 1] += seg;
            } else {
              merged.push(seg);
            }
          }
          for (const m of merged) {
            if (m) subParts.push(m);
          }
        } else {
          for (const g of splitGraphemes(textBuf)) subParts.push(g);
        }
      }
    } else {
      const zhSeg = getWordSegmenter('zh');
      if (zhSeg) {
        for (const s of zhSeg.segment(textBuf)) {
          if (s.segment) subParts.push(s.segment);
        }
      } else {
        for (const g of splitGraphemes(textBuf)) subParts.push(g);
      }
    }
    textBuf = '';
  };

  for (const g of graphemes) {
    if (
      CJK_SPLIT_PUNCT_RE.test(g) ||
      LINE_END_FORBIDDEN.has(g) ||
      CLOSE_BRACKETS.has(g) ||
      INSEPARABLE_REPEAT_SET.has(g)
    ) {
      flushTextBuf();
      subParts.push(g);
    } else {
      textBuf += g;
    }
  }
  flushTextBuf();
  return subParts;
}

function splitLocaleRun(run, locale) {
  const seg = getWordSegmenter(locale);
  if (!seg) return splitGraphemes(run);
  const out = [];
  for (const s of seg.segment(run)) {
    if (s.segment) out.push(s.segment);
  }
  return out;
}

function tokenizeParagraph(rawLine) {
  if (!rawLine) return [];
  const hasKana = KANA_RE.test(rawLine);
  const parts = rawLine.split(BREAKABLE_SPACE_SPLIT_RE);
  const rawTokens = [];

  for (const part of parts) {
    if (!part) continue;
    if (BREAKABLE_SPACE_ONLY_RE.test(part)) {
      rawTokens.push(part);
      continue;
    }
    const scriptChunks = part.match(SCRIPT_CHUNK_RE) || [part];
    for (const chunk of scriptChunks) {
      if (!chunk) continue;
      if (THAI_RE.test(chunk)) {
        rawTokens.push(...splitLocaleRun(chunk, 'th'));
      } else if (LAO_RE.test(chunk)) {
        rawTokens.push(...splitLocaleRun(chunk, 'lo'));
      } else if (KHMER_RE.test(chunk)) {
        rawTokens.push(...splitLocaleRun(chunk, 'km'));
      } else if (MYANMAR_RE.test(chunk)) {
        rawTokens.push(...splitLocaleRun(chunk, 'my'));
      } else if (CJK_CHUNK_RE.test(chunk)) {
        rawTokens.push(...splitCjkRun(chunk, hasKana));
      } else {
        rawTokens.push(...splitLatinOrKeepAllRun(chunk));
      }
    }
  }

  return rawTokens;
}

function isInseparablePair(leftGrapheme, rightGrapheme) {
  if (!leftGrapheme || !rightGrapheme) return false;
  if (NBSP_RE.test(leftGrapheme) || NBSP_RE.test(rightGrapheme)) return true;
  if (leftGrapheme === rightGrapheme && INSEPARABLE_REPEAT_SET.has(leftGrapheme)) return true;
  if (BANG_QUESTION_RE.test(leftGrapheme) && BANG_QUESTION_RE.test(rightGrapheme)) return true;
  if (DIGIT_RE.test(leftGrapheme) && NUMERIC_UNIT_RE.test(rightGrapheme)) return true;
  return false;
}

function createTokenNode(text, isEmergencySplit = false) {
  const isBreakableSpace = BREAKABLE_SPACE_ONLY_RE.test(text);
  const graphemes = splitGraphemes(text);
  return {
    text,
    isBreakableSpace,
    isTier0Space: isBreakableSpace && TIER0_SPACE_RE.test(text),
    graphemeCount: graphemes.length,
    firstGrapheme: graphemes[0] || '',
    lastGrapheme: graphemes[graphemes.length - 1] || '',
    isEmergencySplit
  };
}

function computeBoundaries(tokenNodes) {
  const n = tokenNodes.length;
  const boundaries = new Array(n + 1).fill(null);
  const parenDepthAfter = new Array(n).fill(0);
  const bracketStack = [];
  let inAsciiQuote = false;

  for (let i = 0; i < n; i++) {
    const node = tokenNodes[i];
    if (!node.isBreakableSpace) {
      const gs = node.graphemeCount === 1 ? [node.firstGrapheme] : splitGraphemes(node.text);
      for (let k = 0; k < gs.length; k++) {
        const g = gs[k];
        if (isWordApostrophe(gs, k)) {
          continue;
        }
        if (g === '"') {
          inAsciiQuote = !inAsciiQuote;
        } else if (OPEN_TO_CLOSE_BRACKET.has(g)) {
          bracketStack.push(OPEN_TO_CLOSE_BRACKET.get(g));
        } else if (CLOSE_BRACKETS.has(g)) {
          const idx = bracketStack.lastIndexOf(g);
          if (idx >= 0) {
            bracketStack.splice(idx, 1);
          }
        }
      }
    }
    parenDepthAfter[i] = bracketStack.length + (inAsciiQuote ? 1 : 0);
  }

  // First non-space token index (never break before content starts, preserving leading indent)
  let firstContentIdx = 0;
  while (firstContentIdx < n && tokenNodes[firstContentIdx].isBreakableSpace) {
    firstContentIdx++;
  }

  for (let b = 1; b < n; b++) {
    if (b <= firstContentIdx) continue;
    const prev = tokenNodes[b - 1];
    const next = tokenNodes[b];

    // Skip boundary immediately before a breakable space run (canonical break is right after the space run)
    if (next.isBreakableSpace) continue;

    const depth = parenDepthAfter[b - 1];

    if (prev.isBreakableSpace) {
      // Find nearest non-space token before this space run
      let leftIdx = b - 2;
      while (leftIdx >= 0 && tokenNodes[leftIdx].isBreakableSpace) leftIdx--;
      const leftNonSpace = leftIdx >= 0 ? tokenNodes[leftIdx] : null;
      const leftG = leftNonSpace ? leftNonSpace.lastGrapheme : '';
      const rightG = next.firstGrapheme;

      const forbidden = LINE_START_FORBIDDEN.has(rightG) || LINE_END_FORBIDDEN.has(leftG);
      let penalty = prev.isTier0Space ? TIER_0_PENALTY : TIER_2_PENALTY;
      if (depth > 0) penalty += PAREN_NEST_PENALTY;

      boundaries[b] = { index: b, penalty, forbidden, isEmergency: false };
      continue;
    }

    const leftG = prev.lastGrapheme;
    const rightG = next.firstGrapheme;
    const isEmergency = prev.isEmergencySplit && next.isEmergencySplit;
    const inseparable = isInseparablePair(leftG, rightG);
    const forbidden = inseparable || LINE_START_FORBIDDEN.has(rightG) || LINE_END_FORBIDDEN.has(leftG);

    let penalty;
    if (isEmergency) {
      penalty = TIER_4_PENALTY;
    } else if (SENTENCE_END_OR_CLOSE_RE.test(leftG)) {
      penalty = TIER_1_PENALTY;
    } else if (COMMA_PUNCT_RE.test(leftG)) {
      penalty = COMMA_PENALTY;
    } else {
      penalty = TIER_2_PENALTY;
    }
    if (depth > 0 && !isEmergency) {
      penalty += PAREN_NEST_PENALTY;
    }

    boundaries[b] = { index: b, penalty, forbidden, isEmergency };
  }

  return boundaries;
}

function getOrBuildLineModel(rawLine) {
  const key = `${budouxParser ? 1 : 0}\u0000${rawLine}`;
  if (lineModelCache.has(key)) {
    const cached = lineModelCache.get(key);
    lineModelCache.delete(key);
    lineModelCache.set(key, cached);
    return cached;
  }
  const rawTokens = tokenizeParagraph(rawLine);
  const tokenNodes = rawTokens.map((t) => createTokenNode(t, false));
  const boundaries = computeBoundaries(tokenNodes);
  const model = { tokenNodes, boundaries };
  setBoundedCacheEntry(lineModelCache, key, model, PHRASE_CACHE_LIMIT);
  return model;
}

export function segmentPhrases(text) {
  const str = String(text ?? '');
  if (phraseCache.has(str)) {
    const cached = phraseCache.get(str);
    phraseCache.delete(str);
    phraseCache.set(str, cached);
    return cached;
  }
  const chunks = tokenizeParagraph(str);
  setBoundedCacheEntry(phraseCache, str, chunks, PHRASE_CACHE_LIMIT);
  return chunks;
}

function sliceLineTokens(tokenNodes, startIdx, endIdx, isFirstLine) {
  let s = startIdx;
  let e = endIdx;
  if (!isFirstLine) {
    while (s < e && tokenNodes[s].isBreakableSpace) s++;
  }
  while (e > s && tokenNodes[e - 1].isBreakableSpace) e--;
  let text = '';
  let graphemes = 0;
  let contentGraphemes = 0;
  let seenContent = !isFirstLine;
  for (let i = s; i < e; i++) {
    text += tokenNodes[i].text;
    graphemes += tokenNodes[i].graphemeCount;
    if (!seenContent && !tokenNodes[i].isBreakableSpace) {
      seenContent = true;
    }
    if (seenContent) {
      contentGraphemes += tokenNodes[i].graphemeCount;
    }
  }
  return { text, graphemes, contentGraphemes };
}

function wrapParagraph(targetCtx, rawLine, maxWidth) {
  const trimmedEnd = rawLine.replace(/[ \t\u3000]+$/, '');
  if (!trimmedEnd) {
    return [''];
  }

  const measureMemo = new Map();
  const measure = (str) => {
    if (measureMemo.has(str)) return measureMemo.get(str);
    const w = targetCtx.measureText(str).width;
    measureMemo.set(str, w);
    return w;
  };

  const totalWidth = measure(trimmedEnd);
  if (totalWidth <= maxWidth) {
    return [trimmedEnd];
  }

  const baseModel = getOrBuildLineModel(rawLine);
  let tokenNodes = baseModel.tokenNodes;
  let boundaries = baseModel.boundaries;

  // Expand overlong non-space tokens (including leading indent + first content token) into grapheme clusters (Tier 4)
  let firstContentIdx = 0;
  while (firstContentIdx < tokenNodes.length && tokenNodes[firstContentIdx].isBreakableSpace) {
    firstContentIdx++;
  }
  let leadingIndentText = '';
  for (let i = 0; i < firstContentIdx; i++) {
    leadingIndentText += tokenNodes[i].text;
  }
  const isOverlongToken = (node, idx) => {
    if (node.isBreakableSpace || node.graphemeCount <= 1) return false;
    if (measure(node.text) > maxWidth) return true;
    if (idx === firstContentIdx && leadingIndentText) {
      return measure(leadingIndentText + node.text) > maxWidth;
    }
    return false;
  };

  let needsExpand = false;
  for (let i = 0; i < tokenNodes.length; i++) {
    if (isOverlongToken(tokenNodes[i], i)) {
      needsExpand = true;
      break;
    }
  }

  if (needsExpand) {
    const expanded = [];
    for (let i = 0; i < tokenNodes.length; i++) {
      const node = tokenNodes[i];
      if (isOverlongToken(node, i)) {
        const gs = splitGraphemes(node.text);
        for (const g of gs) {
          expanded.push(createTokenNode(g, true));
        }
      } else {
        expanded.push(node);
      }
    }
    tokenNodes = expanded;
    boundaries = computeBoundaries(tokenNodes);
  }

  const n = tokenNodes.length;
  // Prefix sum of individual token widths for fast upper-bound pruning (non-additive kerning safe margin)
  const prefixW = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    prefixW[i + 1] = prefixW[i] + measure(tokenNodes[i].text);
  }
  const approxTrimmedWidth = (startTok, endTok, isFirstLine) => {
    let s = startTok;
    let e = endTok;
    if (!isFirstLine) {
      while (s < e && tokenNodes[s].isBreakableSpace) s++;
    }
    while (e > s && tokenNodes[e - 1].isBreakableSpace) e--;
    return prefixW[e] - prefixW[s];
  };

  const candIdx = [0];
  for (let b = 1; b < n; b++) {
    if (boundaries[b]) candIdx.push(b);
  }
  candIdx.push(n);
  const m = candIdx.length;

  // Step 1: Determine minimum line count K (preferring 0 kinsoku violations if feasible)
  const computeMinLines = (allowForbidden) => {
    const dpLines = new Int32Array(m).fill(1e9);
    dpLines[0] = 0;
    for (let i = 0; i < m - 1; i++) {
      const curLines = dpLines[i];
      if (curLines >= 1e9) continue;
      const startTok = candIdx[i];
      for (let j = i + 1; j < m; j++) {
        const endTok = candIdx[j];
        if (j < m - 1 && !allowForbidden && boundaries[endTok].forbidden) {
          continue;
        }
        const approxW = approxTrimmedWidth(startTok, endTok, i === 0);
        if (j > i + 1 && approxW > maxWidth * 1.35) {
          break;
        }
        const slice = sliceLineTokens(tokenNodes, startTok, endTok, i === 0);
        if (!slice.text) continue;
        const w = measure(slice.text);
        const fits = w <= maxWidth + 1e-6 || (j === i + 1 && slice.contentGraphemes <= 1);
        if (!fits) {
          if (w > maxWidth * 1.15) break;
          continue;
        }
        if (curLines + 1 < dpLines[j]) {
          dpLines[j] = curLines + 1;
        }
      }
    }
    return dpLines[m - 1];
  };

  let minK = computeMinLines(false);
  let allowForbidden = false;
  if (minK >= 1e9) {
    minK = computeMinLines(true);
    allowForbidden = true;
  }

  // Fallback guard for extreme narrow maxWidth where even single-candidate transitions fail
  if (minK >= 1e9) {
    const fallbackLines = [];
    let cur = '';
    for (const g of splitGraphemes(trimmedEnd)) {
      const test = cur + g;
      if (cur && measure(test) > maxWidth) {
        fallbackLines.push(cur);
        cur = g;
      } else {
        cur = test;
      }
    }
    if (cur) fallbackLines.push(cur);
    return fallbackLines.length > 0 ? fallbackLines : [trimmedEnd];
  }

  // Step 2: Dimensionless 2D Balanced DP for exactly minK lines
  const idealWidth = totalWidth / minK;
  const invMaxWidth = maxWidth > 0 ? (1 / maxWidth) : 1;

  // dpCost[r][j] and dpPrev[r][j]
  const dpCost = Array.from({ length: minK + 1 }, () => new Float64Array(m).fill(Infinity));
  const dpPrev = Array.from({ length: minK + 1 }, () => new Int32Array(m).fill(-1));
  dpCost[0][0] = 0;

  for (let r = 1; r <= minK; r++) {
    const prevRow = dpCost[r - 1];
    const curRow = dpCost[r];
    const prevPtr = dpPrev[r];
    const isLastLine = r === minK;

    for (let i = 0; i < m - 1; i++) {
      const baseCost = prevRow[i];
      if (!Number.isFinite(baseCost)) continue;
      const startTok = candIdx[i];

      const jStart = isLastLine ? (m - 1) : (i + 1);
      const jEnd = isLastLine ? m : (m - 1);

      for (let j = jStart; j < jEnd; j++) {
        const endTok = candIdx[j];
        const boundary = j < m - 1 ? boundaries[endTok] : null;
        if (boundary && !allowForbidden && boundary.forbidden) {
          continue;
        }
        const approxW = approxTrimmedWidth(startTok, endTok, i === 0);
        if (j > i + 1 && approxW > maxWidth * 1.35) {
          break;
        }
        const slice = sliceLineTokens(tokenNodes, startTok, endTok, i === 0);
        if (!slice.text) continue;
        const w = measure(slice.text);
        const fits = w <= maxWidth + 1e-6 || (j === i + 1 && slice.contentGraphemes <= 1);
        if (!fits) {
          if (w > maxWidth * 1.15) break;
          continue;
        }

        const normDiff = (w - idealWidth) * invMaxWidth;
        let stepCost = normDiff * normDiff;

        if (boundary) {
          stepCost += boundary.penalty;
          if (boundary.forbidden) {
            stepCost += FORBIDDEN_PENALTY;
          }
        }

        if (isLastLine && minK >= 2 && totalWidth >= maxWidth * 0.6) {
          if (slice.graphemes <= 2 || w < maxWidth * 0.22) {
            stepCost += ORPHAN_PENALTY;
          }
        }

        const totalCost = baseCost + stepCost;
        if (totalCost < curRow[j]) {
          curRow[j] = totalCost;
          prevPtr[j] = i;
        }
      }
    }
  }

  // Reconstruct optimal breaks
  const breaks = [];
  let cursor = m - 1;
  for (let r = minK; r >= 1; r--) {
    const prev = dpPrev[r][cursor];
    if (prev < 0) {
      return [trimmedEnd];
    }
    breaks.push([candIdx[prev], candIdx[cursor], prev === 0]);
    cursor = prev;
  }
  breaks.reverse();

  const out = [];
  for (const [startTok, endTok, isFirst] of breaks) {
    const slice = sliceLineTokens(tokenNodes, startTok, endTok, isFirst);
    if (slice.text) {
      out.push(slice.text);
    }
  }
  return out.length > 0 ? out : [trimmedEnd];
}

export function wrapTextLines(targetCtx, text, maxWidth) {
  const explicitLines = String(text ?? '').split(/\r?\n/);
  const out = [];
  for (const rawLine of explicitLines) {
    const wrapped = wrapParagraph(targetCtx, rawLine, maxWidth);
    for (const line of wrapped) {
      out.push(line);
    }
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
  baseWidth,
  bandWidthPct,
  bandFadePct = DEFAULT_STYLE.bandFadePct,
  bandOnly = false,
  position,
  textAlign,
  marginX,
  focusYPct
}) {
  const { solidW, fadeW, totalBandW } = computeBandGeometry({
    width,
    baseWidth,
    bandWidthPct,
    bandFadePct,
    bandOnly
  });
  const bandW = totalBandW;
  const maxTextW = Math.max(140, solidW - marginX * 2);

  let textX;
  let align;
  if (position === 'left') {
    if (textAlign === 'left') {
      align = 'left';
      textX = marginX;
    } else {
      align = 'right';
      textX = Math.max(marginX + 100, solidW - marginX);
    }
  } else {
    if (textAlign === 'right') {
      align = 'right';
      textX = width - marginX;
    } else {
      align = 'left';
      textX = Math.min(width - marginX - 100, width - solidW + marginX);
    }
  }

  const focusY = height * (focusYPct / 100);
  const exoPosX = textX - (width / 2);
  const exoPosY = focusY - (height / 2);
  const exoAlign = align === 'left' ? 3 : 5;

  return Object.freeze({
    bandW,
    solidW,
    fadeW,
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
    baseWidth: state.baseWidth || state.width,
    baseHeight: state.baseHeight || state.height,
    width: state.width,
    height: state.height,
    bandOnly: Boolean(state.bandOnly || state.resolutionKey === 'band-only'),
    fontKey: state.fontKey,
    customFont: customFontCopy,
    bgOpacity: state.bgOpacity,
    bandWidthPct: state.bandWidthPct,
    bandFadePct: state.bandFadePct,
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
