import { resolveLocaleCandidates, loadLocaleBundle, applyI18nToDocument } from './src/i18n.js';

let t = (key) => key;

  const BUDOUX_URL = 'https://cdn.jsdelivr.net/npm/budoux@0.10.5/module/index.js';
  const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/modules/src/index.js';

  const RESOLUTION_OPTIONS = [
    { value: '1920x1080', labelKey: 'style.resolutions.1920x1080' },
    { value: '1280x720', labelKey: 'style.resolutions.1280x720' },
    { value: '1080x1920', labelKey: 'style.resolutions.1080x1920' },
    { value: '640x1080', labelKey: 'style.resolutions.640x1080' },
    { value: 'custom', labelKey: 'style.resolutions.custom' }
  ];

  const FONT_OPTIONS = [
    {
      value: 'Yu Gothic',
      labelKey: 'style.fonts.Yu Gothic',
      css: '"Yu Gothic", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif',
      cp932: [159, 224, 131, 83, 131, 86, 131, 98, 131, 78]
    },
    {
      value: 'Meiryo',
      labelKey: 'style.fonts.Meiryo',
      css: '"Meiryo", "Hiragino Kaku Gothic ProN", sans-serif',
      cp932: [131, 129, 131, 67, 131, 138, 131, 73]
    },
    {
      value: 'MS UI Gothic',
      labelKey: 'style.fonts.MS UI Gothic',
      css: '"MS UI Gothic", "Hiragino Kaku Gothic ProN", sans-serif',
      cp932: [77, 83, 32, 85, 73, 32, 71, 111, 116, 104, 105, 99]
    }
  ];

  const CP932 = {
    textName: [131, 101, 131, 76, 131, 88, 131, 103],
    size: [131, 84, 131, 67, 131, 89],
    speed: [149, 92, 142, 166, 145, 172, 147, 120],
    perChar: [149, 182, 142, 154, 150, 136, 130, 201, 140, 194, 149, 202, 131, 73, 131, 117, 131, 87, 131, 70, 131, 78, 131, 103],
    onMove: [136, 218, 147, 174, 141, 192, 149, 87, 143, 227, 130, 201, 149, 92, 142, 166, 130, 183, 130, 233],
    autoScroll: [142, 169, 147, 174, 131, 88, 131, 78, 131, 141, 129, 91, 131, 139],
    stdDraw: [149, 87, 143, 128, 149, 96, 137, 230],
    scale: [138, 103, 145, 229, 151, 166],
    alpha: [147, 167, 150, 190, 147, 120],
    rotate: [137, 241, 147, 93],
    fade: [131, 116, 131, 70, 129, 91, 131, 104],
    fadeIn: [131, 67, 131, 147],
    fadeOut: [131, 65, 131, 69, 131, 103]
  };

  const DEFAULT_STYLE = {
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
  };

  const state = {
    ...DEFAULT_STYLE,
    lrcText: '',
    cues: [],
    title: 'lyrics',
    totalDuration: 22.8,
    currentTime: 0,
    isPlaying: false,
    bgMode: 'gradient',
    bgImage: null,
    bgImageUrl: null,
    audioUrl: null,
    hasAudio: false,
    volume: 0.8,
    isMuted: false,
    lastRafTs: null,
    rafId: null,
    activeCueIndex: -1,
    isRecording: false,
    cancelRecordingFn: null
  };

  // Lazy-loaded phrase parser (BudouX with Intl.Segmenter fallback)
  let budouxParser = null;
  const phraseCache = new Map();
  const jaSegmenter = (typeof Intl !== 'undefined' && Intl.Segmenter)
    ? new Intl.Segmenter('ja', { granularity: 'word' })
    : null;

  async function initBudouX() {
    try {
      const mod = await import(BUDOUX_URL);
      if (mod && typeof mod.loadDefaultJapaneseParser === 'function') {
        budouxParser = mod.loadDefaultJapaneseParser();
        phraseCache.clear();
        renderPreview();
      }
    } catch {
      // Keep Intl.Segmenter fallback
    }
  }

  function segmentPhrases(text) {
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

  let mediabunnyPromise = null;
  function loadMediabunny() {
    if (!mediabunnyPromise) {
      mediabunnyPromise = import(MEDIABUNNY_URL).catch(() => null);
    }
    return mediabunnyPromise;
  }

  const el = {
    specResolution: document.getElementById('specResolution'),
    specPlacement: document.getElementById('specPlacement'),
    specCueCount: document.getElementById('specCueCount'),
    specState: document.getElementById('specState'),
    canvas: document.getElementById('previewCanvas'),
    bgModeGradient: document.getElementById('bgModeGradient'),
    bgModeChecker: document.getElementById('bgModeChecker'),
    inputBgImage: document.getElementById('inputBgImage'),
    btnClearBgImage: document.getElementById('btnClearBgImage'),
    inputAudio: document.getElementById('inputAudio'),
    btnClearAudio: document.getElementById('btnClearAudio'),
    audioPlayer: document.getElementById('audioPlayer'),
    audioStatusText: document.getElementById('audioStatusText'),
    btnPlayPause: document.getElementById('btnPlayPause'),
    iconPlaySvg: document.getElementById('iconPlaySvg'),
    labelPlayPause: document.getElementById('labelPlayPause'),
    btnResetTime: document.getElementById('btnResetTime'),
    seekBar: document.getElementById('seekBar'),
    timeCurrent: document.getElementById('timeCurrent'),
    timeTotal: document.getElementById('timeTotal'),
    btnMute: document.getElementById('btnMute'),
    iconVolumeSvg: document.getElementById('iconVolumeSvg'),
    labelMute: document.getElementById('labelMute'),
    rangeVolume: document.getElementById('rangeVolume'),
    valVolume: document.getElementById('valVolume'),
    cueList: document.getElementById('cueList'),
    btnPosLeft: document.getElementById('btnPosLeft'),
    btnPosRight: document.getElementById('btnPosRight'),
    btnAlignLeft: document.getElementById('btnAlignLeft'),
    btnAlignRight: document.getElementById('btnAlignRight'),
    triggerRes: document.getElementById('triggerRes'),
    textRes: document.getElementById('textRes'),
    menuRes: document.getElementById('menuRes'),
    triggerFont: document.getElementById('triggerFont'),
    textFont: document.getElementById('textFont'),
    menuFont: document.getElementById('menuFont'),
    customResGrid: document.getElementById('customResGrid'),
    inputCustomW: document.getElementById('inputCustomW'),
    inputCustomH: document.getElementById('inputCustomH'),
    rangeBgOpacity: document.getElementById('rangeBgOpacity'),
    valBgOpacity: document.getElementById('valBgOpacity'),
    rangeBandWidth: document.getElementById('rangeBandWidth'),
    valBandWidth: document.getElementById('valBandWidth'),
    rangeFontSize: document.getElementById('rangeFontSize'),
    valFontSize: document.getElementById('valFontSize'),
    rangeLineGap: document.getElementById('rangeLineGap'),
    valLineGap: document.getElementById('valLineGap'),
    rangeFocusY: document.getElementById('rangeFocusY'),
    valFocusY: document.getElementById('valFocusY'),
    rangeMarginX: document.getElementById('rangeMarginX'),
    valMarginX: document.getElementById('valMarginX'),
    rangeScrollMs: document.getElementById('rangeScrollMs'),
    valScrollMs: document.getElementById('valScrollMs'),
    rangeLastDur: document.getElementById('rangeLastDur'),
    valLastDur: document.getElementById('valLastDur'),
    btnResetStyle: document.getElementById('btnResetStyle'),
    lrcInput: document.getElementById('lrcInput'),
    inputLrcFile: document.getElementById('inputLrcFile'),
    btnLoadSample: document.getElementById('btnLoadSample'),
    btnOpenHelpHeader: document.getElementById('btnOpenHelpHeader'),
    btnOpenHelpLyrics: document.getElementById('btnOpenHelpLyrics'),
    helpModalBackdrop: document.getElementById('helpModalBackdrop'),
    btnCloseHelp: document.getElementById('btnCloseHelp'),
    btnQuickExportVideo: document.getElementById('btnQuickExportVideo'),
    btnQuickExportSrt: document.getElementById('btnQuickExportSrt'),
    btnExportWebmAlpha: document.getElementById('btnExportWebmAlpha'),
    btnExportWebmBlack: document.getElementById('btnExportWebmBlack'),
    btnExportSrt: document.getElementById('btnExportSrt'),
    btnExportExo: document.getElementById('btnExportExo'),
    btnExportBgPng: document.getElementById('btnExportBgPng'),
    recordStatus: document.getElementById('recordStatus'),
    recordStatusText: document.getElementById('recordStatusText'),
    recordProgressFill: document.getElementById('recordProgressFill'),
    btnCancelRecord: document.getElementById('btnCancelRecord'),
    mobileSheetBackdrop: document.getElementById('mobileSheetBackdrop'),
    sheetTitle: document.getElementById('sheetTitle'),
    sheetList: document.getElementById('sheetList'),
    btnCloseSheet: document.getElementById('btnCloseSheet'),
    noticeBar: document.getElementById('noticeBar')
  };

  const ctx = el.canvas.getContext('2d');
  let noticeTimer = null;

  function showNotice(msg) {
    el.noticeBar.textContent = msg;
    el.noticeBar.classList.add('is-visible');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      el.noticeBar.classList.remove('is-visible');
    }, 2800);
  }

  function formatTimeShort(sec) {
    const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const m = Math.floor(safe / 60);
    const s = Math.floor(safe % 60);
    const cs = Math.floor((safe - Math.floor(safe)) * 100);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
  }

  function formatSrtTime(sec) {
    const msTotal = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
    const h = Math.floor(msTotal / 3600000);
    const m = Math.floor((msTotal % 3600000) / 60000);
    const s = Math.floor((msTotal % 60000) / 1000);
    const ms = msTotal % 1000;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
  }

  function getFontOption() {
    return FONT_OPTIONS.find((f) => f.value === state.fontKey) || FONT_OPTIONS[0];
  }

  function parseLrc(rawText, lastDurSec) {
    const lines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    let offsetMs = 0;
    let title = 'lyrics';
    const rawEntries = [];
    const timeTagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
    const inlineTagRe = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      const offsetMatch = trimmed.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
      if (offsetMatch) {
        offsetMs = parseInt(offsetMatch[1], 10) || 0;
        continue;
      }
      const tiMatch = trimmed.match(/^\[ti:\s*(.+?)\s*\]$/i);
      if (tiMatch) {
        title = tiMatch[1].replace(/[\\/:*?"<>|]/g, '_').trim() || 'lyrics';
        continue;
      }
      if (/^\[[a-zA-Z]+:.*\]$/.test(trimmed)) continue;

      const matches = [...trimmed.matchAll(timeTagRe)];
      if (matches.length === 0) continue;

      const textOnly = trimmed
        .replace(timeTagRe, '')
        .replace(inlineTagRe, '')
        .trim();

      for (const m of matches) {
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10);
        let frac = 0;
        if (m[3]) {
          frac = m[3].length === 3
            ? parseInt(m[3], 10) / 1000
            : m[3].length === 2
              ? parseInt(m[3], 10) / 100
              : parseInt(m[3], 10) / 10;
        }
        const t = Math.max(0, min * 60 + sec + frac + offsetMs / 1000);
        rawEntries.push({ start: t, text: textOnly });
      }
    }

    rawEntries.sort((a, b) => a.start - b.start);

    const cues = [];
    for (let i = 0; i < rawEntries.length; i++) {
      const cur = rawEntries[i];
      const next = rawEntries[i + 1];
      if (!cur.text) continue;
      const end = next ? Math.max(cur.start + 0.1, next.start) : cur.start + lastDurSec;
      cues.push({
        id: cues.length + 1,
        start: cur.start,
        end,
        text: cur.text
      });
    }

    const maxEnd = cues.length > 0 ? cues[cues.length - 1].end : 10;
    return { cues, title, totalDuration: Math.max(4, maxEnd) };
  }

  function easeOutCubic(x) {
    const t = Math.max(0, Math.min(1, x));
    return 1 - Math.pow(1 - t, 3);
  }

  function wrapTextLines(targetCtx, text, maxWidth) {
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

  function drawFadeBand(targetCtx, w, h) {
    const bandW = Math.round(w * (state.bandWidthPct / 100));
    const alpha = state.bgOpacity;
    if (alpha <= 0 || bandW <= 0) return;

    if (state.bandWidthPct >= 100) {
      targetCtx.fillStyle = `rgba(0, 0, 0, ${alpha})`;
      targetCtx.fillRect(0, 0, w, h);
      return;
    }

    let grad;
    if (state.position === 'left') {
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

  function drawPreviewBackdrop(targetCtx, w, h) {
    if (state.bgMode === 'image' && state.bgImage) {
      const img = state.bgImage;
      const scale = Math.max(w / img.width, h / img.height);
      const dw = img.width * scale;
      const dh = img.height * scale;
      targetCtx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
      return;
    }

    if (state.bgMode === 'checker') {
      const cell = Math.max(20, Math.round(Math.min(w, h) / 26));
      for (let y = 0; y < h; y += cell) {
        for (let x = 0; x < w; x += cell) {
          const even = ((Math.floor(x / cell) + Math.floor(y / cell)) % 2) === 0;
          targetCtx.fillStyle = even ? '#323236' : '#222226';
          targetCtx.fillRect(x, y, cell, cell);
        }
      }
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

  function getCueTiming(t) {
    if (state.cues.length === 0) return { activeIndex: -1, progress: 1 };
    let activeIndex = -1;
    for (let i = 0; i < state.cues.length; i++) {
      if (t >= state.cues[i].start) {
        activeIndex = i;
      } else {
        break;
      }
    }
    if (activeIndex < 0) return { activeIndex: -1, progress: 1 };
    const elapsed = t - state.cues[activeIndex].start;
    const durSec = Math.max(0.05, state.scrollMs / 1000);
    const progress = easeOutCubic(elapsed / durSec);
    return { activeIndex, progress };
  }

  function renderLyricCardToContext(targetCtx, w, h, t, bgType) {
    targetCtx.clearRect(0, 0, w, h);

    if (bgType === 'preview') {
      drawPreviewBackdrop(targetCtx, w, h);
    } else if (bgType === 'black') {
      targetCtx.fillStyle = '#000000';
      targetCtx.fillRect(0, 0, w, h);
    }

    drawFadeBand(targetCtx, w, h);

    if (state.cues.length === 0) return -1;

    const fontCfg = getFontOption();
    const bandW = Math.round(w * (state.bandWidthPct / 100));
    const maxTextW = Math.max(140, bandW - state.marginX * 1.6);
    const baseSize = state.fontSize;
    const activeScale = 1.12;
    const lineHeight = baseSize * 1.38;

    targetCtx.font = `700 ${Math.round(baseSize * activeScale)}px ${fontCfg.css}`;
    const blocks = [];
    let cursorY = 0;
    for (let i = 0; i < state.cues.length; i++) {
      const lines = wrapTextLines(targetCtx, state.cues[i].text, maxTextW);
      const blockH = lines.length * lineHeight;
      blocks.push({
        index: i,
        lines,
        topY: cursorY,
        centerY: cursorY + blockH / 2,
        height: blockH
      });
      cursorY += blockH + state.lineGap;
    }

    const { activeIndex, progress } = getCueTiming(t);

    let scrollY;
    if (activeIndex <= 0) {
      scrollY = blocks[0].centerY;
    } else {
      const prevY = blocks[activeIndex - 1].centerY;
      const curY = blocks[activeIndex].centerY;
      scrollY = prevY + (curY - prevY) * progress;
    }

    const focusY = h * (state.focusYPct / 100);
    const topFadeZone = h * 0.14;
    const bottomFadeZone = h * 0.16;

    let textX;
    let align;
    if (state.position === 'left') {
      if (state.textAlign === 'left') {
        align = 'left';
        textX = state.marginX;
      } else {
        align = 'right';
        textX = Math.max(state.marginX + 100, bandW - state.marginX * 0.85);
      }
    } else {
      if (state.textAlign === 'right') {
        align = 'right';
        textX = w - state.marginX;
      } else {
        align = 'left';
        textX = Math.min(w - state.marginX - 100, w - bandW + state.marginX * 0.85);
      }
    }

    targetCtx.save();
    targetCtx.textAlign = align;
    targetCtx.textBaseline = 'middle';

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      const screenCenterY = focusY + (b.centerY - scrollY);
      const blockTop = screenCenterY - b.height / 2;
      const blockBottom = screenCenterY + b.height / 2;

      if (blockBottom < -40 || blockTop > h + 40) continue;

      let emphasis = 0;
      if (i === activeIndex) {
        emphasis = progress;
      } else if (i === activeIndex - 1 && progress < 1) {
        emphasis = 1 - progress;
      }

      const isPast = activeIndex >= 0 && i < activeIndex;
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

  function renderPreview() {
    const w = state.width;
    const h = state.height;
    if (el.canvas.width !== w || el.canvas.height !== h) {
      el.canvas.width = w;
      el.canvas.height = h;
    }
    const activeIdx = renderLyricCardToContext(ctx, w, h, state.currentTime, 'preview');
    if (activeIdx !== state.activeCueIndex) {
      state.activeCueIndex = activeIdx;
      updateCueHighlight();
    }
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderCueList() {
    el.specCueCount.textContent = t('spec.cueCount', { count: state.cues.length });
    if (state.cues.length === 0) {
      el.cueList.innerHTML = `<div style="padding: 16px; text-align: center; color: var(--ink-muted); font-size: 13px;">${escapeHtml(t('timeline.empty'))}</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    state.cues.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cue-item';
      btn.dataset.cueIndex = String(idx);
      btn.innerHTML = `<span class="cue-time mono">${formatTimeShort(c.start)}</span><span class="cue-text">${escapeHtml(c.text)}</span>`;
      btn.addEventListener('click', () => {
        seekTo(c.start + 0.02);
      });
      frag.appendChild(btn);
    });
    el.cueList.innerHTML = '';
    el.cueList.appendChild(frag);
    updateCueHighlight();
  }

  function updateCueHighlight() {
    const items = el.cueList.querySelectorAll('[data-cue-index]');
    items.forEach((item) => {
      const idx = parseInt(item.dataset.cueIndex, 10);
      const isCur = idx === state.activeCueIndex;
      item.classList.toggle('is-active', isCur);
      if (isCur && state.isPlaying) {
        item.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  function rebuildFromLrc() {
    const parsed = parseLrc(state.lrcText, state.lastDuration);
    state.cues = parsed.cues;
    state.title = parsed.title;

    const audioDur = (state.hasAudio && Number.isFinite(el.audioPlayer.duration) && el.audioPlayer.duration > 0)
      ? el.audioPlayer.duration
      : 0;
    state.totalDuration = Math.max(parsed.totalDuration, audioDur);

    el.seekBar.max = String(state.totalDuration.toFixed(2));
    el.timeTotal.textContent = formatTimeShort(state.totalDuration);
    if (state.currentTime > state.totalDuration) {
      state.currentTime = 0;
      el.seekBar.value = '0';
      el.timeCurrent.textContent = formatTimeShort(0);
    }
    state.activeCueIndex = -1;
    renderCueList();
    renderPreview();
  }

  function syncPlayIcon() {
    if (state.isPlaying) {
      el.iconPlaySvg.innerHTML = '<path d="M8 5v14M16 5v14" />';
      el.labelPlayPause.textContent = t('preview.pause');
    } else {
      el.iconPlaySvg.innerHTML = '<path d="M7 5l12 7-12 7V5z" />';
      el.labelPlayPause.textContent = t('preview.play');
    }
  }

  function syncAudioVolume() {
    const effVol = state.isMuted ? 0 : state.volume;
    el.audioPlayer.volume = effVol;
    el.audioPlayer.muted = state.isMuted;
    el.rangeVolume.value = String(Math.round(state.volume * 100));
    el.valVolume.textContent = state.isMuted ? '0%' : `${Math.round(state.volume * 100)}%`;
    el.btnMute.setAttribute('aria-pressed', String(state.isMuted));
    el.labelMute.textContent = state.isMuted ? t('preview.muted') : t('preview.volume');
    if (state.isMuted || state.volume === 0) {
      el.iconVolumeSvg.innerHTML = '<path d="M4 10v4h4l5 4V6L8 10H4z" /><path d="M16 9l5 6M21 9l-5 6" />';
    } else {
      el.iconVolumeSvg.innerHTML = '<path d="M4 10v4h4l5 4V6L8 10H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7" /><path d="M19 6a8.5 8.5 0 0 1 0 12" />';
    }
  }

  function stopLoop() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    state.lastRafTs = null;
  }

  function tick(ts) {
    if (!state.isPlaying) {
      stopLoop();
      return;
    }
    if (state.hasAudio) {
      state.currentTime = el.audioPlayer.currentTime;
      if (el.audioPlayer.ended || state.currentTime >= state.totalDuration) {
        state.currentTime = state.totalDuration;
        pausePlayback();
      }
    } else {
      if (state.lastRafTs !== null) {
        const dt = (ts - state.lastRafTs) / 1000;
        state.currentTime += dt;
        if (state.currentTime >= state.totalDuration) {
          state.currentTime = state.totalDuration;
          pausePlayback();
        }
      }
      state.lastRafTs = ts;
    }

    el.seekBar.value = String(state.currentTime.toFixed(2));
    el.timeCurrent.textContent = formatTimeShort(state.currentTime);
    renderPreview();

    if (state.isPlaying) {
      state.rafId = requestAnimationFrame(tick);
    }
  }

  function startPlayback() {
    if (state.isRecording) return;
    if (state.currentTime >= state.totalDuration - 0.05) {
      state.currentTime = 0;
    }
    state.isPlaying = true;
    syncPlayIcon();
    el.specState.textContent = t('spec.statePlaying');
    if (state.hasAudio) {
      el.audioPlayer.currentTime = Math.min(state.currentTime, el.audioPlayer.duration || state.currentTime);
      el.audioPlayer.play().catch(() => {});
    }
    stopLoop();
    state.rafId = requestAnimationFrame(tick);
  }

  function pausePlayback() {
    state.isPlaying = false;
    syncPlayIcon();
    if (!state.isRecording) {
      el.specState.textContent = t('spec.stateIdle');
    }
    if (state.hasAudio) {
      el.audioPlayer.pause();
    }
    stopLoop();
  }

  function seekTo(sec) {
    state.currentTime = Math.max(0, Math.min(state.totalDuration, sec));
    el.seekBar.value = String(state.currentTime.toFixed(2));
    el.timeCurrent.textContent = formatTimeShort(state.currentTime);
    if (state.hasAudio) {
      el.audioPlayer.currentTime = Math.min(state.currentTime, el.audioPlayer.duration || state.currentTime);
    }
    renderPreview();
  }

  function buildExportFramePlan(totalDur) {
    const fps = 30;
    const step = 1 / fps;
    const scrollSec = Math.max(0.05, state.scrollMs / 1000);
    const holdChunk = 0.5;

    const plan = [];
    let t = 0;
    while (t < totalDur - 0.001) {
      let inTransition = false;
      let nextTransitionStart = totalDur;
      for (let i = 0; i < state.cues.length; i++) {
        const cStart = state.cues[i].start;
        const cEndAnim = cStart + scrollSec + step;
        if (t >= cStart - 0.0005 && t < cEndAnim) {
          inTransition = true;
          break;
        }
        if (cStart > t && cStart < nextTransitionStart) {
          nextTransitionStart = cStart;
        }
      }

      let dur;
      if (inTransition) {
        dur = Math.min(step, totalDur - t);
      } else {
        const distToNext = nextTransitionStart - t;
        dur = Math.min(holdChunk, distToNext, totalDur - t);
      }
      dur = Math.max(0.01, dur);
      plan.push({ time: t, duration: dur });
      t += dur;
    }
    return plan;
  }

  async function exportVideo(bgType) {
    if (state.isRecording) {
      showNotice(t('notice.alreadyExporting'));
      return;
    }
    if (state.cues.length === 0) {
      showNotice(t('notice.noLyrics'));
      return;
    }

    pausePlayback();
    state.isRecording = true;
    el.specState.textContent = t('spec.stateExporting');
    el.specState.classList.remove('spec-cell--ok');
    el.specState.classList.add('spec-cell--warn');
    el.recordStatus.hidden = false;
    el.recordProgressFill.style.width = '0%';
    el.recordStatusText.textContent = t('export.preparing');

    const offCanvas = document.createElement('canvas');
    offCanvas.width = state.width;
    offCanvas.height = state.height;
    const octx = offCanvas.getContext('2d');

    if (typeof VideoEncoder !== 'undefined') {
      const mb = await loadMediabunny();
      if (mb && mb.Output && mb.BufferTarget && mb.WebMOutputFormat && mb.CanvasSource) {
        const ok = await exportVideoOffline(mb, offCanvas, octx, bgType);
        if (ok !== 'fallback') return;
      }
    }

    exportVideoRealtimeFallback(offCanvas, octx, bgType);
  }

  async function exportVideoOffline(mb, offCanvas, octx, bgType) {
    let aborted = false;
    state.cancelRecordingFn = () => {
      aborted = true;
    };

    const isTransparent = bgType === 'transparent';
    const framePlan = buildExportFramePlan(state.totalDuration);

    try {
      const target = new mb.BufferTarget();
      const output = new mb.Output({
        format: new mb.WebMOutputFormat(),
        target
      });

      const source = new mb.CanvasSource(offCanvas, {
        codec: 'vp9',
        quality: mb.QUALITY_HIGH,
        alpha: isTransparent ? 'keep' : 'discard',
        keyFrameInterval: 2
      });
      output.addVideoTrack(source);
      await output.start();

      for (let i = 0; i < framePlan.length; i++) {
        if (aborted) {
          try { source.close(); } catch {}
          finishRecordingUi();
          showNotice(t('notice.exportCanceled'));
          return true;
        }
        const item = framePlan[i];
        renderLyricCardToContext(octx, state.width, state.height, item.time, bgType);
        await source.add(item.time, item.duration);

        if (i % 4 === 0 || i === framePlan.length - 1) {
          const pct = ((i + 1) / framePlan.length) * 100;
          el.recordProgressFill.style.width = `${pct.toFixed(1)}%`;
          el.recordStatusText.textContent = t('export.progressOffline', {
            pct: Math.round(pct),
            current: formatTimeShort(item.time),
            total: formatTimeShort(state.totalDuration)
          });
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      source.close();
      await output.finalize();

      if (aborted) {
        finishRecordingUi();
        showNotice(t('notice.exportCanceled'));
        return true;
      }

      const buffer = target.buffer;
      finishRecordingUi();
      if (buffer && buffer.byteLength > 0) {
        const blob = new Blob([buffer], { type: 'video/webm' });
        const suffix = isTransparent ? 'alpha' : 'black';
        triggerDownload(blob, `${state.title}_${suffix}.webm`);
        showNotice(t('notice.videoSaved'));
        return true;
      }
      return 'fallback';
    } catch {
      if (aborted) {
        finishRecordingUi();
        showNotice(t('notice.exportCanceled'));
        return true;
      }
      return 'fallback';
    }
  }

  function exportVideoRealtimeFallback(offCanvas, octx, bgType) {
    if (typeof MediaRecorder === 'undefined') {
      finishRecordingUi();
      showNotice(t('notice.videoUnsupported'));
      return;
    }

    const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) || '';

    let recorder;
    try {
      const stream = offCanvas.captureStream(30);
      recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6000000 })
        : new MediaRecorder(stream);
    } catch {
      finishRecordingUi();
      showNotice(t('notice.videoStartFailed'));
      return;
    }

    const chunks = [];
    let aborted = false;
    let recRafId = null;
    const startWall = performance.now();
    const totalDur = state.totalDuration;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    recorder.onstop = () => {
      if (recRafId !== null) cancelAnimationFrame(recRafId);
      finishRecordingUi();
      if (!aborted && chunks.length > 0) {
        const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
        const suffix = bgType === 'transparent' ? 'alpha' : 'black';
        triggerDownload(blob, `${state.title}_${suffix}.webm`);
        showNotice(t('notice.videoSaved'));
      } else if (aborted) {
        showNotice(t('notice.exportCanceled'));
      }
    };

    state.cancelRecordingFn = () => {
      aborted = true;
      if (recorder.state !== 'inactive') recorder.stop();
    };

    renderLyricCardToContext(octx, state.width, state.height, 0, bgType);
    recorder.start(250);

    const step = (now) => {
      if (aborted) return;
      const elapsed = (now - startWall) / 1000;
      const clamped = Math.min(elapsed, totalDur);
      renderLyricCardToContext(octx, state.width, state.height, clamped, bgType);

      const pct = totalDur > 0 ? Math.min(100, (clamped / totalDur) * 100) : 100;
      el.recordProgressFill.style.width = `${pct.toFixed(1)}%`;
      el.recordStatusText.textContent = t('export.progressRealtime', {
        current: formatTimeShort(clamped),
        total: formatTimeShort(totalDur)
      });

      if (elapsed >= totalDur) {
        if (recorder.state !== 'inactive') recorder.stop();
        return;
      }
      recRafId = requestAnimationFrame(step);
    };
    recRafId = requestAnimationFrame(step);
  }

  function finishRecordingUi() {
    state.isRecording = false;
    state.cancelRecordingFn = null;
    el.recordStatus.hidden = true;
    el.specState.textContent = t('spec.stateIdle');
    el.specState.classList.remove('spec-cell--warn');
    el.specState.classList.add('spec-cell--ok');
  }

  function buildSrt() {
    return state.cues
      .map((c, idx) => `${idx + 1}\r\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\r\n${c.text}\r\n`)
      .join('\r\n');
  }

  function encodeAviUtlTextHex(str) {
    const normalized = str.replace(/\r?\n/g, '\r\n');
    let hex = '';
    const maxChars = Math.min(normalized.length, 1024);
    for (let i = 0; i < maxChars; i++) {
      const code = normalized.charCodeAt(i);
      hex += (code & 0xff).toString(16).padStart(2, '0') + ((code >> 8) & 0xff).toString(16).padStart(2, '0');
    }
    return hex.padEnd(4096, '0');
  }

  function buildExoBytes() {
    const bytes = [];
    const pushAscii = (s) => {
      for (let i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i) & 0x7f);
    };
    const pushBytes = (arr) => {
      for (let i = 0; i < arr.length; i++) bytes.push(arr[i]);
    };
    const pushCrlf = () => bytes.push(13, 10);
    const pushKv = (keyBytes, valAscii) => {
      pushBytes(keyBytes);
      pushAscii('=' + valAscii);
      pushCrlf();
    };

    const fps = 30;
    const totalFrames = Math.max(1, Math.ceil(state.totalDuration * fps));
    const fontCfg = getFontOption();
    const bandW = Math.round(state.width * (state.bandWidthPct / 100));
    let posX;
    if (state.position === 'left') {
      posX = state.textAlign === 'left'
        ? -(state.width / 2) + state.marginX
        : -(state.width / 2) + Math.max(state.marginX + 100, bandW - state.marginX * 0.85);
    } else {
      posX = state.textAlign === 'right'
        ? (state.width / 2) - state.marginX
        : (state.width / 2) - bandW + state.marginX * 0.85;
    }
    const posY = (state.height * (state.focusYPct / 100)) - (state.height / 2);
    const exoAlign = state.textAlign === 'left' ? 3 : 5;

    pushAscii(`[exedit]\r\nwidth=${state.width}\r\nheight=${state.height}\r\nrate=${fps}\r\nscale=1\r\nlength=${totalFrames}\r\naudio_rate=44100\r\naudio_ch=2\r\n`);

    state.cues.forEach((c, idx) => {
      const startFrame = Math.max(1, Math.round(c.start * fps) + 1);
      const endFrame = Math.max(startFrame, Math.round(c.end * fps));
      pushAscii(`[${idx}]\r\nstart=${startFrame}\r\nend=${endFrame}\r\nlayer=1\r\noverlay=1\r\ncamera=0\r\n`);

      pushAscii(`[${idx}.0]\r\n_name=`);
      pushBytes(CP932.textName);
      pushCrlf();
      pushKv(CP932.size, String(state.fontSize));
      pushKv(CP932.speed, '0.0');
      pushKv(CP932.perChar, '0');
      pushKv(CP932.onMove, '0');
      pushKv(CP932.autoScroll, '0');
      pushAscii(`B=0\r\nI=0\r\ntype=0\r\nautoadjust=0\r\nsoft=1\r\nmonospace=0\r\nalign=${exoAlign}\r\nspacing_x=0\r\nspacing_y=0\r\nprecision=1\r\ncolor=ffffff\r\ncolor2=000000\r\nfont=`);
      pushBytes(fontCfg.cp932);
      pushCrlf();
      pushAscii(`text=${encodeAviUtlTextHex(c.text)}\r\n`);

      pushAscii(`[${idx}.1]\r\n_name=`);
      pushBytes(CP932.fade);
      pushCrlf();
      pushKv(CP932.fadeIn, '0.18');
      pushKv(CP932.fadeOut, '0.18');

      pushAscii(`[${idx}.2]\r\n_name=`);
      pushBytes(CP932.stdDraw);
      pushCrlf();
      pushAscii(`X=${posX.toFixed(1)}\r\nY=${posY.toFixed(1)}\r\nZ=0.0\r\n`);
      pushKv(CP932.scale, '100.00');
      pushKv(CP932.alpha, '0.0');
      pushKv(CP932.rotate, '0.00');
      pushAscii('blend=0\r\n');
    });

    return new Uint8Array(bytes);
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function syncSpecAndToggles() {
    el.specResolution.textContent = `${state.width} × ${state.height}`;
    const posLabel = state.position === 'left' ? t('style.posLeft') : t('style.posRight');
    const alignLabel = state.textAlign === 'left' ? t('style.alignLeft') : t('style.alignRight');
    el.specPlacement.textContent = t('spec.placement', { position: posLabel, align: alignLabel });

    el.btnPosLeft.setAttribute('aria-pressed', String(state.position === 'left'));
    el.btnPosRight.setAttribute('aria-pressed', String(state.position === 'right'));
    el.btnAlignLeft.setAttribute('aria-pressed', String(state.textAlign === 'left'));
    el.btnAlignRight.setAttribute('aria-pressed', String(state.textAlign === 'right'));

    el.bgModeGradient.setAttribute('aria-pressed', String(state.bgMode === 'gradient'));
    el.bgModeChecker.setAttribute('aria-pressed', String(state.bgMode === 'checker'));
  }

  function syncSliders() {
    el.rangeBgOpacity.value = String(Math.round(state.bgOpacity * 100));
    el.valBgOpacity.textContent = `${Math.round(state.bgOpacity * 100)}%`;

    el.rangeBandWidth.value = String(state.bandWidthPct);
    el.valBandWidth.textContent = `${state.bandWidthPct}%`;

    el.rangeFontSize.value = String(state.fontSize);
    el.valFontSize.textContent = `${state.fontSize}px`;

    el.rangeLineGap.value = String(state.lineGap);
    el.valLineGap.textContent = `${state.lineGap}px`;

    el.rangeFocusY.value = String(state.focusYPct);
    el.valFocusY.textContent = `${state.focusYPct}%`;

    el.rangeMarginX.value = String(state.marginX);
    el.valMarginX.textContent = `${state.marginX}px`;

    el.rangeScrollMs.value = String(state.scrollMs);
    el.valScrollMs.textContent = `${state.scrollMs}ms`;

    el.rangeLastDur.value = String(state.lastDuration);
    el.valLastDur.textContent = `${state.lastDuration.toFixed(1)}s`;

    const resOpt = RESOLUTION_OPTIONS.find((o) => o.value === state.resolutionKey) || RESOLUTION_OPTIONS[0];
    el.textRes.textContent = t(resOpt.labelKey);
    el.customResGrid.hidden = state.resolutionKey !== 'custom';
    el.inputCustomW.value = String(state.width);
    el.inputCustomH.value = String(state.height);

    const fontOpt = getFontOption();
    el.textFont.textContent = t(fontOpt.labelKey);
  }

  function isCompactViewport() {
    return window.matchMedia('(max-width: 640px), (pointer: coarse)').matches;
  }

  function closeAllMenus() {
    el.menuRes.hidden = true;
    el.triggerRes.setAttribute('aria-expanded', 'false');
    el.menuFont.hidden = true;
    el.triggerFont.setAttribute('aria-expanded', 'false');
    el.mobileSheetBackdrop.hidden = true;
  }

  function openHelpModal() {
    closeAllMenus();
    el.helpModalBackdrop.hidden = false;
    el.btnCloseHelp.focus();
  }

  function closeHelpModal() {
    el.helpModalBackdrop.hidden = true;
  }

  function openSelectMenu(kind) {
    const isRes = kind === 'resolution';
    const options = isRes ? RESOLUTION_OPTIONS : FONT_OPTIONS;
    const currentVal = isRes ? state.resolutionKey : state.fontKey;
    const titleText = isRes ? t('style.resolutionLabelHtml') : t('style.fontLabelHtml');
    const onPick = (val) => {
      if (isRes) {
        state.resolutionKey = val;
        if (val !== 'custom') {
          const [w, h] = val.split('x').map(Number);
          state.width = w;
          state.height = h;
        }
      } else {
        state.fontKey = val;
      }
      closeAllMenus();
      syncSliders();
      syncSpecAndToggles();
      renderPreview();
    };

    if (isCompactViewport()) {
      closeAllMenus();
      el.sheetTitle.textContent = titleText;
      el.sheetList.innerHTML = '';
      options.forEach((opt) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'custom-select-option';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(opt.value === currentVal));
        btn.textContent = t(opt.labelKey);
        btn.addEventListener('click', () => onPick(opt.value));
        li.appendChild(btn);
        el.sheetList.appendChild(li);
      });
      el.mobileSheetBackdrop.hidden = false;
      return;
    }

    const menu = isRes ? el.menuRes : el.menuFont;
    const trigger = isRes ? el.triggerRes : el.triggerFont;
    const wasOpen = !menu.hidden;
    closeAllMenus();
    if (wasOpen) return;

    menu.innerHTML = '';
    options.forEach((opt) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'custom-select-option';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', String(opt.value === currentVal));
      btn.textContent = t(opt.labelKey);
      btn.addEventListener('click', () => onPick(opt.value));
      li.appendChild(btn);
      menu.appendChild(li);
    });
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  }

  // Event listeners
  el.btnOpenHelpHeader.addEventListener('click', openHelpModal);
  el.btnOpenHelpLyrics.addEventListener('click', openHelpModal);
  el.btnCloseHelp.addEventListener('click', closeHelpModal);
  el.helpModalBackdrop.addEventListener('click', (e) => {
    if (e.target === el.helpModalBackdrop) closeHelpModal();
  });

  el.triggerRes.addEventListener('click', (e) => {
    e.stopPropagation();
    openSelectMenu('resolution');
  });

  el.triggerFont.addEventListener('click', (e) => {
    e.stopPropagation();
    openSelectMenu('font');
  });

  el.btnCloseSheet.addEventListener('click', closeAllMenus);
  el.mobileSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === el.mobileSheetBackdrop) closeAllMenus();
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.custom-select')) {
      el.menuRes.hidden = true;
      el.triggerRes.setAttribute('aria-expanded', 'false');
      el.menuFont.hidden = true;
      el.triggerFont.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeAllMenus();
      closeHelpModal();
      return;
    }
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    if (!el.helpModalBackdrop.hidden) return;
    if (e.code === 'Space') {
      e.preventDefault();
      if (state.isPlaying) pausePlayback();
      else startPlayback();
    }
  });

  el.btnPlayPause.addEventListener('click', () => {
    if (state.isPlaying) pausePlayback();
    else startPlayback();
  });

  el.btnResetTime.addEventListener('click', () => seekTo(0));

  el.seekBar.addEventListener('input', (e) => {
    seekTo(parseFloat(e.target.value) || 0);
  });

  el.btnMute.addEventListener('click', () => {
    state.isMuted = !state.isMuted;
    syncAudioVolume();
  });

  el.rangeVolume.addEventListener('input', (e) => {
    const pct = parseInt(e.target.value, 10) || 0;
    state.volume = pct / 100;
    if (pct > 0 && state.isMuted) {
      state.isMuted = false;
    }
    syncAudioVolume();
  });

  el.bgModeGradient.addEventListener('click', () => {
    state.bgMode = 'gradient';
    syncSpecAndToggles();
    renderPreview();
  });

  el.bgModeChecker.addEventListener('click', () => {
    state.bgMode = 'checker';
    syncSpecAndToggles();
    renderPreview();
  });

  el.inputBgImage.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (state.bgImageUrl) URL.revokeObjectURL(state.bgImageUrl);
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      state.bgImage = img;
      state.bgImageUrl = url;
      state.bgMode = 'image';
      el.btnClearBgImage.hidden = false;
      syncSpecAndToggles();
      renderPreview();
      showNotice(t('notice.bgImageLoaded'));
    };
    img.src = url;
  });

  el.btnClearBgImage.addEventListener('click', () => {
    if (state.bgImageUrl) URL.revokeObjectURL(state.bgImageUrl);
    state.bgImage = null;
    state.bgImageUrl = null;
    state.bgMode = 'gradient';
    el.inputBgImage.value = '';
    el.btnClearBgImage.hidden = true;
    syncSpecAndToggles();
    renderPreview();
  });

  el.inputAudio.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = URL.createObjectURL(file);
    el.audioPlayer.src = state.audioUrl;
    state.hasAudio = true;
    syncAudioVolume();
    el.audioStatusText.textContent = file.name;
    el.btnClearAudio.hidden = false;
    el.audioPlayer.onloadedmetadata = () => {
      rebuildFromLrc();
      showNotice(t('notice.audioLoaded'));
    };
  });

  el.btnClearAudio.addEventListener('click', () => {
    pausePlayback();
    if (state.audioUrl) URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = null;
    state.hasAudio = false;
    el.audioPlayer.removeAttribute('src');
    el.inputAudio.value = '';
    el.audioStatusText.textContent = t('preview.audioNone');
    el.btnClearAudio.hidden = true;
    rebuildFromLrc();
  });

  el.btnPosLeft.addEventListener('click', () => {
    state.position = 'left';
    syncSpecAndToggles();
    renderPreview();
  });

  el.btnPosRight.addEventListener('click', () => {
    state.position = 'right';
    syncSpecAndToggles();
    renderPreview();
  });

  el.btnAlignLeft.addEventListener('click', () => {
    state.textAlign = 'left';
    syncSpecAndToggles();
    renderPreview();
  });

  el.btnAlignRight.addEventListener('click', () => {
    state.textAlign = 'right';
    syncSpecAndToggles();
    renderPreview();
  });

  function applyCustomResolution() {
    let w = Math.max(240, Math.min(3840, parseInt(el.inputCustomW.value, 10) || 1920));
    let h = Math.max(240, Math.min(3840, parseInt(el.inputCustomH.value, 10) || 1080));
    w = w % 2 === 0 ? w : w + 1;
    h = h % 2 === 0 ? h : h + 1;
    state.width = w;
    state.height = h;
    syncSpecAndToggles();
    renderPreview();
  }

  el.inputCustomW.addEventListener('input', applyCustomResolution);
  el.inputCustomH.addEventListener('input', applyCustomResolution);

  el.rangeBgOpacity.addEventListener('input', (e) => {
    const pct = parseInt(e.target.value, 10) || 0;
    state.bgOpacity = pct / 100;
    el.valBgOpacity.textContent = `${pct}%`;
    renderPreview();
  });

  el.rangeBandWidth.addEventListener('input', (e) => {
    state.bandWidthPct = parseInt(e.target.value, 10) || 44;
    el.valBandWidth.textContent = `${state.bandWidthPct}%`;
    renderPreview();
  });

  el.rangeFontSize.addEventListener('input', (e) => {
    state.fontSize = parseInt(e.target.value, 10) || 40;
    el.valFontSize.textContent = `${state.fontSize}px`;
    renderPreview();
  });

  el.rangeLineGap.addEventListener('input', (e) => {
    state.lineGap = parseInt(e.target.value, 10) || 34;
    el.valLineGap.textContent = `${state.lineGap}px`;
    renderPreview();
  });

  el.rangeFocusY.addEventListener('input', (e) => {
    state.focusYPct = parseInt(e.target.value, 10) || 42;
    el.valFocusY.textContent = `${state.focusYPct}%`;
    renderPreview();
  });

  el.rangeMarginX.addEventListener('input', (e) => {
    state.marginX = parseInt(e.target.value, 10) || 56;
    el.valMarginX.textContent = `${state.marginX}px`;
    renderPreview();
  });

  el.rangeScrollMs.addEventListener('input', (e) => {
    state.scrollMs = parseInt(e.target.value, 10) || 420;
    el.valScrollMs.textContent = `${state.scrollMs}ms`;
    renderPreview();
  });

  el.rangeLastDur.addEventListener('input', (e) => {
    state.lastDuration = parseFloat(e.target.value) || 4.0;
    el.valLastDur.textContent = `${state.lastDuration.toFixed(1)}s`;
    rebuildFromLrc();
  });

  el.btnResetStyle.addEventListener('click', () => {
    Object.assign(state, DEFAULT_STYLE);
    syncSliders();
    syncSpecAndToggles();
    rebuildFromLrc();
    showNotice(t('notice.styleReset'));
  });

  el.lrcInput.addEventListener('input', (e) => {
    state.lrcText = e.target.value;
    rebuildFromLrc();
  });

  function readLrcFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      state.lrcText = String(reader.result || '');
      el.lrcInput.value = state.lrcText;
      rebuildFromLrc();
      seekTo(state.cues[0] ? state.cues[0].start + 0.02 : 0);
      showNotice(t('notice.lrcLoaded'));
    };
    reader.readAsText(file, 'utf-8');
  }

  el.inputLrcFile.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) readLrcFile(file);
  });

  el.lrcInput.addEventListener('dragover', (e) => e.preventDefault());
  el.lrcInput.addEventListener('drop', (e) => {
    e.preventDefault();
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) readLrcFile(file);
  });

  el.btnLoadSample.addEventListener('click', () => {
    const sampleLrc = t('sample.lrc');
    state.lrcText = sampleLrc;
    el.lrcInput.value = sampleLrc;
    rebuildFromLrc();
    seekTo(8.5);
    showNotice(t('notice.sampleLoaded'));
  });

  el.btnQuickExportVideo.addEventListener('click', () => exportVideo('transparent'));
  el.btnExportWebmAlpha.addEventListener('click', () => exportVideo('transparent'));
  el.btnExportWebmBlack.addEventListener('click', () => exportVideo('black'));
  el.btnCancelRecord.addEventListener('click', () => {
    if (state.cancelRecordingFn) state.cancelRecordingFn();
  });

  const handleExportSrt = () => {
    if (state.cues.length === 0) {
      showNotice(t('notice.noLyrics'));
      return;
    }
    const blob = new Blob([buildSrt()], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, `${state.title}.srt`);
    showNotice(t('notice.srtSaved'));
  };

  el.btnQuickExportSrt.addEventListener('click', handleExportSrt);
  el.btnExportSrt.addEventListener('click', handleExportSrt);

  el.btnExportExo.addEventListener('click', () => {
    if (state.cues.length === 0) {
      showNotice(t('notice.noLyrics'));
      return;
    }
    const blob = new Blob([buildExoBytes()], { type: 'application/octet-stream' });
    triggerDownload(blob, `${state.title}_aviutl.exo`);
    showNotice(t('notice.exoSaved'));
  });

  el.btnExportBgPng.addEventListener('click', () => {
    const off = document.createElement('canvas');
    off.width = state.width;
    off.height = state.height;
    const octx = off.getContext('2d');
    drawFadeBand(octx, state.width, state.height);
    off.toBlob((blob) => {
      if (!blob) return;
      triggerDownload(blob, `fade_band_${state.position}_${state.width}x${state.height}.png`);
      showNotice(t('notice.bgPngSaved'));
    }, 'image/png');
  });

  // Sticky INDEX IntersectionObserver
  const headings = document.querySelectorAll('h2[id], h3[id]');
  const desktopLinks = document.querySelectorAll('#desktopTocList .toc-link');
  if ('IntersectionObserver' in window && headings.length > 0) {
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.find((e) => e.isIntersecting);
      if (!visible) return;
      const id = visible.target.id;
      desktopLinks.forEach((link) => {
        if (link.getAttribute('href') === `#${id}`) {
          link.setAttribute('aria-current', 'location');
        } else {
          link.removeAttribute('aria-current');
        }
      });
    }, { rootMargin: '-12% 0px -70% 0px', threshold: 0.1 });
    headings.forEach((h) => observer.observe(h));
  }

  document.querySelectorAll('#mobileTocList a').forEach((a) => {
    a.addEventListener('click', () => {
      const det = a.closest('details');
      if (det) det.open = false;
    });
  });

  // Boot
  async function boot() {
    const candidates = resolveLocaleCandidates(window.location.search, navigator.languages || [navigator.language]);
    const bundle = await loadLocaleBundle(candidates);
    t = bundle.t;
    applyI18nToDocument(document, bundle.locale, t);

    el.specState.textContent = t('spec.stateIdle');
    el.audioStatusText.textContent = t('preview.audioNone');
    state.lrcText = t('sample.lrc');
    el.lrcInput.value = state.lrcText;

    syncSliders();
    syncSpecAndToggles();
    syncAudioVolume();
    syncPlayIcon();
    rebuildFromLrc();
    seekTo(8.5);
    initBudouX();
  }

  boot().catch((err) => {
    console.error('[app] FAILURE during boot:', err);
  });
