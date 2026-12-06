import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_STYLE,
  FONT_OPTIONS,
  PHRASE_CACHE_LIMIT,
  buildLayoutBlocks,
  clearLayoutCaches,
  computeBandGeometry,
  computeTextPlacement,
  createRenderSnapshot,
  getCueTiming,
  getFontOption,
  getPhraseCacheSize,
  resolveEffectiveDimensions,
  resolveExoFontBytes,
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

test('FONT_OPTIONS provides all 8 standard presets with CSS stacks and CP932 bytes', () => {
  const expectedKeys = [
    'Yu Gothic',
    'Yu Mincho',
    'Meiryo',
    'BIZ UDPGothic',
    'BIZ UDPMincho',
    'MS PGothic',
    'MS PMincho',
    'MS UI Gothic'
  ];
  assert.deepEqual(FONT_OPTIONS.map((f) => f.value), expectedKeys);
  for (const opt of FONT_OPTIONS) {
    assert.ok(typeof opt.css === 'string' && opt.css.length > 0);
    assert.ok(Array.isArray(opt.cp932) && opt.cp932.length > 0);
  }
});

test('getFontOption and resolveExoFontBytes handle preset, ASCII local font, and non-ASCII/file fallback', () => {
  const customFile = {
    source: 'file',
    family: 'lcm-custom-font-1',
    displayName: 'MyCoolFont',
    buffer: new Uint8Array([1, 2, 3, 4]).buffer
  };
  const resolvedCustom = getFontOption('Yu Mincho', customFile);
  assert.equal(resolvedCustom.isCustom, true);
  assert.ok(resolvedCustom.css.startsWith('"lcm-custom-font-1"'));
  assert.deepEqual(resolvedCustom.cp932, getFontOption('Yu Mincho').cp932);

  // File font always falls back to preset in EXO
  const exoFile = resolveExoFontBytes('Yu Mincho', customFile);
  assert.equal(exoFile.usedFallback, true);
  assert.deepEqual(exoFile.bytes, getFontOption('Yu Mincho').cp932);

  // ASCII local font writes ASCII bytes directly
  const asciiLocal = { source: 'local', family: 'lcm-custom-font-2', displayName: 'Noto Sans JP' };
  const exoAscii = resolveExoFontBytes('Yu Gothic', asciiLocal);
  assert.equal(exoAscii.usedFallback, false);
  assert.equal(Buffer.from(exoAscii.bytes).toString('ascii'), 'Noto Sans JP');

  // Non-ASCII local font falls back to preset safely
  const jpLocal = { source: 'local', family: 'lcm-custom-font-3', displayName: '源ノ角ゴシック' };
  const exoJp = resolveExoFontBytes('Meiryo', jpLocal);
  assert.equal(exoJp.usedFallback, true);
  assert.deepEqual(exoJp.bytes, getFontOption('Meiryo').cp932);
});

test('createRenderSnapshot clones customFont buffer independently from live state', () => {
  const rawBytes = new Uint8Array([10, 20, 30, 40]);
  const liveState = {
    ...DEFAULT_STYLE,
    cues: [{ id: 1, start: 0, end: 3, text: 'hello' }],
    title: 'song',
    totalDuration: 5,
    customFont: {
      source: 'file',
      family: 'lcm-custom-font-9',
      displayName: 'TestFont',
      buffer: rawBytes.buffer
    }
  };
  const snap = createRenderSnapshot(liveState);
  rawBytes[0] = 99;
  assert.equal(new Uint8Array(snap.customFont.buffer)[0], 10);
  assert.equal(snap.customFont.family, 'lcm-custom-font-9');
});

test('createRenderSnapshot preserves buffer-less local customFont with immutable localNames copy', () => {
  const names = ['Corporate-Logo-Medium-ver3', 'Corporate Logo ver3'];
  const liveState = {
    ...DEFAULT_STYLE,
    cues: [{ id: 1, start: 0, end: 3, text: 'hello' }],
    title: 'song',
    totalDuration: 5,
    customFont: {
      source: 'local',
      family: 'Corporate Logo ver3',
      displayName: 'Corporate Logo ver3',
      buffer: null,
      localNames: names
    }
  };
  const snap = createRenderSnapshot(liveState);
  names.push('Mutated');
  assert.equal(snap.customFont.buffer, null);
  assert.equal(snap.customFont.family, 'Corporate Logo ver3');
  assert.deepEqual(snap.customFont.localNames, ['Corporate-Logo-Medium-ver3', 'Corporate Logo ver3']);
  assert.ok(getFontOption('Yu Gothic', snap.customFont).css.startsWith('"Corporate Logo ver3",'));
});

// --- Smart Multilingual Line Wrap (issue-8) ---

const testGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function splitGraphemesForTest(str) {
  return [...testGraphemeSegmenter.segment(String(str))].map((s) => s.segment);
}

function createProportionalCtx(unitWidth = 20, { asciiRatio = 0.55 } = {}) {
  return {
    measureText(str) {
      let width = 0;
      for (const g of splitGraphemesForTest(str)) {
        width += /^[\x20-\x7e]$/.test(g) ? unitWidth * asciiRatio : unitWidth;
      }
      return { width };
    }
  };
}

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next < 0xdc00 || next > 0xdfff) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

test('wrapTextLines prioritizes U+3000 fullwidth space and punctuation over mid-word greedy breaks', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(40);
  // 26 fullwidth chars total (1040px). maxWidth = 680px (17 chars).
  // Greedy would put 17 chars on line 1 ("グスングスン凹んでさ　弱音ヒト") and split "ヒトカラ".
  const text = 'グスングスン凹んでさ\u3000弱音ヒトカラ？いいんじゃない？';
  const lines = wrapTextLines(ctx, text, 680);

  assert.deepEqual(lines, [
    'グスングスン凹んでさ',
    '弱音ヒトカラ？いいんじゃない？'
  ]);
});

test('wrapTextLines is scale-invariant when font metrics and maxWidth scale proportionally', () => {
  clearLayoutCaches();
  const samples = [
    { text: 'グスングスン凹んでさ\u3000弱音ヒトカラ？いいんじゃない？', baseUnits: 17 },
    { text: '夜空に浮かぶ星を数えて歩く帰り道', baseUnits: 10 },
    { text: 'あの日の melody を思い出して forever', baseUnits: 12 }
  ];

  for (const sample of samples) {
    const base = wrapTextLines(createProportionalCtx(20), sample.text, sample.baseUnits * 20);
    const scale15 = wrapTextLines(createProportionalCtx(30), sample.text, sample.baseUnits * 30);
    const scale20 = wrapTextLines(createProportionalCtx(40), sample.text, sample.baseUnits * 40);

    assert.deepEqual(scale15, base, `1.5x scale changed break positions for: ${sample.text}`);
    assert.deepEqual(scale20, base, `2.0x scale changed break positions for: ${sample.text}`);
  }
});

test('wrapTextLines trims consumed soft-break whitespace while preserving leading indent, inline U+3000, and NBSP', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // Leading indent on line 1 must be preserved even when wrapped
  const indented = wrapTextLines(ctx, '\u3000静かな夜に\u3000星が降るよ', 160);
  assert.equal(indented.length, 2);
  assert.ok(indented[0].startsWith('\u3000'), `Expected leading indent preserved, got: ${JSON.stringify(indented)}`);
  assert.ok(!indented[0].endsWith('\u3000') && !indented[0].endsWith(' '), `Expected trailing break space trimmed: ${JSON.stringify(indented)}`);
  assert.ok(!indented[1].startsWith('\u3000') && !indented[1].startsWith(' '), `Expected next-line leading break space trimmed: ${JSON.stringify(indented)}`);

  // Inline U+3000 within a single fitting line must be preserved
  const singleLine = wrapTextLines(ctx, 'あの日\u3000見た夢', 300);
  assert.deepEqual(singleLine, ['あの日\u3000見た夢']);

  // Non-breaking space (U+00A0) must not be broken across lines (total=218px, "world\u00a0forever"=152px <= 160px)
  const nbspLines = wrapTextLines(ctx, 'hello world\u00a0forever', 160);
  assert.deepEqual(nbspLines, ['hello', 'world\u00a0forever']);
});

test('wrapTextLines enforces kinsoku (line-start/line-end), inseparable sequences, and parenthetical integrity', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // Line-start kinsoku: punctuation/closing brackets/prolonged sound mark/small kana must not start line 2
  const kinsokuCases = [
    { text: 'あいうえおかきくけこ。さしすせそ', maxWidth: 200 },
    { text: 'あいうえおかきくけこ！さしすせそ', maxWidth: 200 },
    { text: 'あいうえおかきくけこっさしすせそ', maxWidth: 200 },
    { text: 'あいうえおかきくけこーさしすせそ', maxWidth: 200 }
  ];
  const forbiddenLineStart = /^[、。！？!?）」』】ーっゃゅょぁぃぅぇぉッャュョァィゥェォ]/;
  for (const c of kinsokuCases) {
    const lines = wrapTextLines(ctx, c.text, c.maxWidth);
    assert.ok(lines.length >= 2);
    for (let i = 1; i < lines.length; i++) {
      assert.ok(
        !forbiddenLineStart.test(lines[i]),
        `Forbidden line-start char in "${lines[i]}" from "${c.text}"`
      );
    }
  }

  // Line-end kinsoku: opening brackets must not be stranded at the end of a line
  const openBracketLines = wrapTextLines(ctx, 'あいうえおかきくけ「さしすせそ」', 200);
  assert.ok(openBracketLines.length >= 2);
  assert.ok(
    !/[（「『【(]$/.test(openBracketLines[0]),
    `Opening bracket stranded at line end: ${JSON.stringify(openBracketLines)}`
  );

  // Inseparable sequences: …… and ！？ must not be split across lines
  const ellipsisLines = wrapTextLines(ctx, 'あいうえおかきくけ…\u2026さしすせそ', 200);
  assert.ok(
    ellipsisLines.some((line) => line.includes('……')),
    `Inseparable ellipsis was split: ${JSON.stringify(ellipsisLines)}`
  );
  const bangQuestionLines = wrapTextLines(ctx, 'あいうえおかきくけ！？さしすせそ', 200);
  assert.ok(
    bangQuestionLines.some((line) => line.includes('！？')),
    `Inseparable ！？ was split: ${JSON.stringify(bangQuestionLines)}`
  );

  // Parenthetical ad-libs should stay intact instead of splitting inside parentheses
  const parenLines = wrapTextLines(ctx, '今日も歩いてく (yeah yeah)', 220);
  assert.ok(
    parenLines.some((line) => line.includes('(yeah yeah)')),
    `Parenthetical ad-lib was split: ${JSON.stringify(parenLines)}`
  );
});

test('wrapTextLines avoids orphan trailing lines via balanced DP', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);
  // 16 chars (320px) in maxWidth=280px (14 chars). Greedy packs 13-14 chars on line 1, leaving a 2-3 char orphan.
  const lines = wrapTextLines(ctx, '夜空に光る星を数えて歩いていたよ', 280);
  assert.equal(lines.length, 2);
  assert.ok(
    splitGraphemesForTest(lines[1]).length >= 5,
    `Expected balanced lines without short orphan tail, got: ${JSON.stringify(lines)}`
  );
});

test('wrapTextLines handles English, Japanese-English mixed, Korean, Chinese, and Thai scripts', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // English: never split mid-word when words fit
  const en = wrapTextLines(ctx, 'Never gonna give you up tonight', 220);
  assert.ok(en.length >= 2);
  assert.equal(en.join(' '), 'Never gonna give you up tonight');
  for (const line of en) {
    assert.ok(ctx.measureText(line).width <= 220, `EN line exceeded maxWidth: ${line}`);
  }

  // Japanese-English mixed: keep English words intact
  const jaEn = wrapTextLines(ctx, 'あの日の melody を思い出して forever', 240);
  assert.ok(jaEn.length >= 2);
  assert.ok(jaEn.some((l) => l.includes('melody')), `Split English word melody: ${JSON.stringify(jaEn)}`);
  assert.ok(jaEn.some((l) => l.includes('forever')), `Split English word forever: ${JSON.stringify(jaEn)}`);

  // Korean: keep-all word boundaries (do not split Hangul words mid-syllable)
  const ko = wrapTextLines(ctx, '오늘 밤하늘에 빛나는 별을 따라 걸어가요', 240);
  assert.ok(ko.length >= 2);
  assert.equal(ko.join(' '), '오늘 밤하늘에 빛나는 별을 따라 걸어가요');

  // Chinese (Han-only without kana): wraps cleanly within maxWidth
  const zh = wrapTextLines(ctx, '夜空星光闪烁照亮前行的道路', 160);
  assert.ok(zh.length >= 2);
  assert.equal(zh.join(''), '夜空星光闪烁照亮前行的道路');
  for (const line of zh) {
    assert.ok(ctx.measureText(line).width <= 160, `ZH line exceeded maxWidth: ${line}`);
  }

  // Thai: wraps at word boundaries without losing characters
  const th = wrapTextLines(ctx, 'วันนี้ท้องฟ้าสดใสและมีดวงดาวมากมาย', 240);
  assert.ok(th.length >= 2);
  assert.equal(th.join(''), 'วันนี้ท้องฟ้าสดใสและมีดวงดาวมากมาย');
  for (const line of th) {
    assert.ok(ctx.measureText(line).width <= 240, `TH line exceeded maxWidth: ${line}`);
  }
});

test('wrapTextLines splits overlong tokens by grapheme clusters without breaking ZWJ emoji or combining marks', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  const family = '👨‍👩‍👧‍👦';
  // Single overlong non-space token mixing ASCII and ZWJ emoji so word segmenters keep it intact until emergency split
  const emojiInput = `ab${family}cd${family}ef`;
  const emojiLines = wrapTextLines(ctx, emojiInput, 45);
  assert.ok(emojiLines.length >= 2);
  assert.equal(emojiLines.join(''), emojiInput);
  for (const line of emojiLines) {
    assert.ok(!hasLoneSurrogate(line), `Lone surrogate in emoji line: ${line}`);
    assert.ok(ctx.measureText(line).width <= 45, `Emoji line exceeded maxWidth: ${line}`);
    assert.ok(!line.includes('\u200d') || line.includes(family), `ZWJ emoji cluster was broken: ${JSON.stringify(emojiLines)}`);
  }

  // Combining marks: maxWidth=25 fits 1 grapheme (20px) but naive codepoint loop splits base 'e' from '\u0301'
  const combiningInput = 'e\u0301'.repeat(5);
  const combiningLines = wrapTextLines(ctx, combiningInput, 25);
  assert.equal(combiningLines.join(''), combiningInput);
  for (const line of combiningLines) {
    assert.ok(!line.startsWith('\u0301'), `Combining mark detached at start of line: ${JSON.stringify(combiningLines)}`);
  }
});

test('wrapTextLines property-based test: preserves non-space characters, bounds widths, and avoids lone surrogates', () => {
  clearLayoutCaches();
  // Deterministic Mulberry32 PRNG
  let seed = 0x5eed1234;
  const nextRand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const fragments = [
    '夜空', '光る星', '追いかけて', 'グスングスン', 'ヒトカラ', 'いいんじゃない？',
    '\u3000', ' ', '  ', '、', '。', '！？', '……', '（笑）', '(yeah)',
    'melody', 'forever', 'starlight', '별빛', '밤하늘', '星光闪烁', 'ดวงดาว',
    '👨‍👩‍👧‍👦', 'e\u0301', '100%', '\n'
  ];

  const ctx = createProportionalCtx(20);
  for (let trial = 0; trial < 150; trial++) {
    const count = 2 + Math.floor(nextRand() * 10);
    let text = '';
    for (let i = 0; i < count; i++) {
      text += fragments[Math.floor(nextRand() * fragments.length)];
    }
    const maxWidth = 60 + Math.floor(nextRand() * 240);
    const lines = wrapTextLines(ctx, text, maxWidth);

    assert.ok(Array.isArray(lines) && lines.length >= 1, `Trial ${trial}: expected non-empty lines array`);
    for (const line of lines) {
      assert.ok(!hasLoneSurrogate(line), `Trial ${trial}: lone surrogate found in "${line}"`);
      const nonLeadingSpaceGraphemes = splitGraphemesForTest(line.replace(/^[ \t\u3000]+/, ''));
      if (nonLeadingSpaceGraphemes.length > 1) {
        assert.ok(
          ctx.measureText(line).width <= maxWidth + 1e-6,
          `Trial ${trial}: line "${line}" (${ctx.measureText(line).width}px) exceeded maxWidth=${maxWidth}px`
        );
      }
    }

    const expectedNonSpace = text.replace(/[\r\n \t\u3000]/g, '');
    const actualNonSpace = lines.join('').replace(/[\r\n \t\u3000]/g, '');
    assert.equal(
      actualNonSpace,
      expectedNonSpace,
      `Trial ${trial}: non-space content mismatch for input=${JSON.stringify(text)}`
    );
  }
});

// --- Smart Line Wrap Edge Cases (issue-9) ---

test('issue-9 #1: splitCjkRun keeps small kana, prolonged sound marks, wave dash, and iteration marks intact in words', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // Tokens must not pre-split small kana, prolonged marks, wave dashes, or iteration marks as standalone tokens
  const tokens = segmentPhrases('ずっとパーティーあ〜あ時々');
  for (const ch of ['っ', 'ー', 'ィ', '〜', '々']) {
    assert.ok(
      !tokens.includes(ch),
      `Expected "${ch}" not to be pre-split as a standalone token, got: ${JSON.stringify(tokens)}`
    );
  }

  // Wrapping must not break inside "ずっと" or "パーティー"
  const text = 'あの日からずっとパーティーでいいんじゃない？';
  const lines = wrapTextLines(ctx, text, 280);
  assert.equal(lines.length, 2, `Expected 2 lines, got: ${JSON.stringify(lines)}`);
  assert.ok(lines.some((l) => l.includes('ずっと')), `Split inside "ずっと": ${JSON.stringify(lines)}`);
  assert.ok(lines.some((l) => l.includes('パーティー')), `Split inside "パーティー": ${JSON.stringify(lines)}`);
});

test('issue-9 #2: typographic apostrophe (U+2019) inside words stays attached and does not close outer quotes', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // Contraction "don’t" must never split as "don’" / "t"
  const en = wrapTextLines(ctx, 'I don’t wanna stop tonight', 180);
  assert.ok(en.length >= 2);
  assert.equal(en.join(' '), 'I don’t wanna stop tonight');
  assert.ok(en.some((l) => l.includes('don’t')), `Split contraction don’t: ${JSON.stringify(en)}`);

  // Word-internal U+2019 must not prematurely close an outer ‘...’ quotation
  const quoted = wrapTextLines(ctx, 'She said ‘I don’t know’ forever', 280);
  assert.ok(quoted.length >= 2);
  assert.ok(
    quoted.some((l) => l.includes('‘I don’t know’')),
    `Outer single quotation was broken by word-internal apostrophe: ${JSON.stringify(quoted)}`
  );
});

test('issue-9 #3: NBSP (U+00A0) protects only adjacent boundaries without disabling CJK segmentation or bracket nesting', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  const jpInput = '夜空に光る星を追いかけて\u00a0ずっと探してる';
  const jpTokens = segmentPhrases(jpInput);
  assert.ok(
    jpTokens.length > 3,
    `Expected CJK sentence with NBSP to be segmented instead of skipped as one token, got: ${JSON.stringify(jpTokens)}`
  );

  const jpLines = wrapTextLines(ctx, jpInput, 260);
  assert.equal(jpLines.length, 2, `Expected 2 balanced lines, got: ${JSON.stringify(jpLines)}`);
  assert.ok(
    jpLines.some((l) => l.includes('追いかけて\u00a0ずっと')),
    `Expected NBSP-joined phrase intact while wrapping at natural CJK boundary, got: ${JSON.stringify(jpLines)}`
  );

  // Bracketed Latin with NBSP must keep both bracket integrity and NBSP binding
  const latinLines = wrapTextLines(ctx, 'hello (world\u00a0forever) today', 200);
  assert.ok(
    latinLines.some((l) => l.includes('(world\u00a0forever)')),
    `Expected bracketed NBSP phrase intact: ${JSON.stringify(latinLines)}`
  );
});

test('issue-9 #4: prefixW pruning excludes trimmed breakable space runs so repeated fullwidth spaces do not add extra lines', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // "夜空に光る" (100px) and "星を追いかけて" (140px) each fit in maxWidth=140px.
  // The 5 fullwidth spaces (100px) are trimmed at the soft break and must not trigger early pruning.
  const lines = wrapTextLines(ctx, '夜空に光る\u3000\u3000\u3000\u3000\u3000星を追いかけて', 140);
  assert.deepEqual(lines, ['夜空に光る', '星を追いかけて']);
});

test('issue-9 #5: leading indent plus overlong first token expands only the first token and preserves DP for trailing text', () => {
  clearLayoutCaches();
  const ctx = createProportionalCtx(20);

  // Case A: indent (60px) + "あいうえお" (100px) = 160px > maxWidth (120px), while "あいうえお" alone fits.
  // DP must survive instead of dropping the whole paragraph into naive grapheme fallback (which splits "言葉" into "言"/"葉").
  const normalOver = wrapTextLines(ctx, '\u3000\u3000\u3000あいうえお 次の言葉です', 120);
  assert.ok(normalOver[0].startsWith('\u3000\u3000\u3000'), `Leading indent lost: ${JSON.stringify(normalOver)}`);
  assert.ok(
    normalOver.some((l) => l.includes('言葉です')),
    `Expected trailing clause preserved by DP without naive fallback, got: ${JSON.stringify(normalOver)}`
  );
  for (const line of normalOver) {
    assert.ok(ctx.measureText(line).width <= 120, `Line exceeded maxWidth=120: ${JSON.stringify(normalOver)}`);
    assert.ok(!line.endsWith(' '), `Trailing space not trimmed: ${JSON.stringify(normalOver)}`);
  }

  // Case B: extreme indent (100px) + first grapheme (20px) = 120px > maxWidth (100px).
  // Line 1 accepts the minimum unit (indent + 1 grapheme) and keeps DP active for subsequent lines.
  const extremeOver = wrapTextLines(ctx, '\u3000\u3000\u3000\u3000\u3000あいうえお\u3000次の言葉', 100);
  assert.equal(extremeOver[0], '\u3000\u3000\u3000\u3000\u3000あ', `Expected minimum unit on line 1, got: ${JSON.stringify(extremeOver)}`);
  assert.ok(
    extremeOver.some((l) => l === '次の言葉'),
    `Expected subsequent lines to retain DP and trim fullwidth break space, got: ${JSON.stringify(extremeOver)}`
  );
});

// --- issue-10 & outer-fade: Band-only auto-crop, outer fade geometry, and safe-zone placement ---

test('issue-10: DEFAULT_STYLE and resolveEffectiveDimensions crop solid + outer fade width with even rounding', () => {
  assert.equal(DEFAULT_STYLE.bgOpacity, 0.85);
  assert.equal(DEFAULT_STYLE.bandOnly, false);
  assert.equal(DEFAULT_STYLE.bandWidthPct, 36);
  assert.equal(DEFAULT_STYLE.bandFadePct, 12);

  const cropped = resolveEffectiveDimensions({
    resolutionKey: 'band-only',
    width: 1920,
    height: 1080,
    baseWidth: 1920,
    baseHeight: 1080,
    bandWidthPct: 36,
    bandFadePct: 12
  });
  // solidW = round(1920 * 0.36) = 691, fadeW = round(1920 * 0.12) = 230 -> sum 921 -> even 922
  assert.deepEqual(cropped, { width: 922, height: 1080, bandOnly: true });

  const fullPlacement = computeTextPlacement({
    width: 1920,
    height: 1080,
    baseWidth: 1920,
    bandWidthPct: 36,
    bandFadePct: 12,
    bandOnly: false,
    position: 'left',
    textAlign: 'left',
    marginX: 56,
    focusYPct: 42
  });
  const bandOnlyPlacement = computeTextPlacement({
    width: cropped.width,
    height: cropped.height,
    baseWidth: 1920,
    bandWidthPct: 36,
    bandFadePct: 12,
    bandOnly: true,
    position: 'left',
    textAlign: 'left',
    marginX: 56,
    focusYPct: 42
  });
  assert.equal(bandOnlyPlacement.bandW, 922);
  assert.equal(bandOnlyPlacement.solidW, fullPlacement.solidW);
  assert.equal(bandOnlyPlacement.maxTextW, fullPlacement.maxTextW);
});

test('outer-fade: computeBandGeometry separates solid lyrics stage from outer fade and clamps to canvas width', () => {
  const normal = computeBandGeometry({
    width: 1920,
    bandWidthPct: 36,
    bandFadePct: 12,
    bandOnly: false
  });
  assert.equal(normal.solidW, 691);
  assert.equal(normal.fadeW, 230);
  assert.equal(normal.totalBandW, 921);
  assert.ok(Math.abs(normal.effectiveFadePct - (230 / 921) * 100) < 1e-6);

  const clamped = computeBandGeometry({
    width: 1920,
    bandWidthPct: 80,
    bandFadePct: 40,
    bandOnly: false
  });
  assert.equal(clamped.solidW, 1536);
  assert.equal(clamped.fadeW, 384);
  assert.equal(clamped.totalBandW, 1920);

  const fullSolid = computeBandGeometry({
    width: 1920,
    bandWidthPct: 100,
    bandFadePct: 12,
    bandOnly: false
  });
  assert.equal(fullSolid.solidW, 1920);
  assert.equal(fullSolid.fadeW, 0);
  assert.equal(fullSolid.totalBandW, 1920);
  assert.equal(fullSolid.effectiveFadePct, 0);

  const noFade = computeBandGeometry({
    width: 1920,
    bandWidthPct: 36,
    bandFadePct: 0,
    bandOnly: false
  });
  assert.equal(noFade.solidW, 691);
  assert.equal(noFade.fadeW, 0);
  assert.equal(noFade.totalBandW, 691);
  assert.equal(noFade.effectiveFadePct, 0);

  const bandOnlyWithBase = computeBandGeometry({
    width: 922,
    baseWidth: 1920,
    bandWidthPct: 36,
    bandFadePct: 12,
    bandOnly: true
  });
  assert.equal(bandOnlyWithBase.solidW, 691);
  assert.equal(bandOnlyWithBase.fadeW, 231);
  assert.equal(bandOnlyWithBase.totalBandW, 922);

  const bandOnlyFallback = computeBandGeometry({
    width: 922,
    bandWidthPct: 36,
    bandFadePct: 12,
    bandOnly: true
  });
  assert.equal(bandOnlyFallback.solidW, 692);
  assert.equal(bandOnlyFallback.fadeW, 230);
  assert.equal(bandOnlyFallback.totalBandW, 922);
});

test('outer-fade: computeTextPlacement is invariant to bandFadePct and keeps text strictly inside solidW', () => {
  const combos = [
    { position: 'left', textAlign: 'left' },
    { position: 'left', textAlign: 'right' },
    { position: 'right', textAlign: 'right' },
    { position: 'right', textAlign: 'left' }
  ];

  for (const combo of combos) {
    const p0 = computeTextPlacement({
      width: 1920,
      height: 1080,
      bandWidthPct: 36,
      bandFadePct: 0,
      bandOnly: false,
      position: combo.position,
      textAlign: combo.textAlign,
      marginX: 56,
      focusYPct: 42
    });
    const p12 = computeTextPlacement({
      width: 1920,
      height: 1080,
      bandWidthPct: 36,
      bandFadePct: 12,
      bandOnly: false,
      position: combo.position,
      textAlign: combo.textAlign,
      marginX: 56,
      focusYPct: 42
    });
    const p40 = computeTextPlacement({
      width: 1920,
      height: 1080,
      bandWidthPct: 36,
      bandFadePct: 40,
      bandOnly: false,
      position: combo.position,
      textAlign: combo.textAlign,
      marginX: 56,
      focusYPct: 42
    });

    // Metamorphic invariant: changing outer fade width must never move or re-wrap text
    assert.equal(p12.textX, p0.textX);
    assert.equal(p40.textX, p0.textX);
    assert.equal(p12.maxTextW, p0.maxTextW);
    assert.equal(p40.maxTextW, p0.maxTextW);
    assert.equal(p12.exoPosX, p0.exoPosX);
    assert.equal(p40.exoPosX, p0.exoPosX);

    // Safe-zone invariant: text span must lie strictly within solidW, never entering fadeW
    const solidStart = combo.position === 'left' ? 0 : (1920 - p12.solidW);
    const solidEnd = combo.position === 'left' ? p12.solidW : 1920;
    const textStart = p12.align === 'left' ? p12.textX : (p12.textX - p12.maxTextW);
    const textEnd = p12.align === 'left' ? (p12.textX + p12.maxTextW) : p12.textX;

    assert.ok(
      textStart >= solidStart && textEnd <= solidEnd,
      `Expected text [${textStart}, ${textEnd}] inside solid [${solidStart}, ${solidEnd}] for ${combo.position}+${combo.textAlign}`
    );
  }
});
