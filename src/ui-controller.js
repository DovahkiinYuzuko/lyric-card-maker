import { RESOLUTION_OPTIONS, FONT_OPTIONS, getFontOption } from './layout-engine.js';
import { filterLocalFonts } from './font-loader.js';
import { formatTimeShort } from './lrc-parser.js';
import { APP_STATES } from './state-machine.js';

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])'
].join(', ');

function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return [];
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter((node) => {
    if (node.hidden || node.disabled) return false;
    if (typeof node.closest === 'function' && node.closest('[hidden], [inert]')) return false;
    return true;
  });
}

export function collectElements(doc = document) {
  return {
    pageShell: doc.querySelector('.page-shell'),
    specResolution: doc.getElementById('specResolution'),
    specPlacement: doc.getElementById('specPlacement'),
    specCueCount: doc.getElementById('specCueCount'),
    specState: doc.getElementById('specState'),
    canvas: doc.getElementById('previewCanvas'),
    bgModeGradient: doc.getElementById('bgModeGradient'),
    bgModeLight: doc.getElementById('bgModeLight'),
    bgModeChecker: doc.getElementById('bgModeChecker'),
    bgModeVideo: doc.getElementById('bgModeVideo'),
    inputBgImage: doc.getElementById('inputBgImage'),
    labelBgImage: doc.querySelector('label[for="inputBgImage"]'),
    btnClearBgImage: doc.getElementById('btnClearBgImage'),
    inputAudio: doc.getElementById('inputAudio'),
    labelAudio: doc.querySelector('label[for="inputAudio"]'),
    btnClearAudio: doc.getElementById('btnClearAudio'),
    audioPlayer: doc.getElementById('audioPlayer'),
    audioStatusText: doc.getElementById('audioStatusText'),
    btnPlayPause: doc.getElementById('btnPlayPause'),
    iconPlaySvg: doc.getElementById('iconPlaySvg'),
    labelPlayPause: doc.getElementById('labelPlayPause'),
    btnResetTime: doc.getElementById('btnResetTime'),
    seekBar: doc.getElementById('seekBar'),
    timeCurrent: doc.getElementById('timeCurrent'),
    timeTotal: doc.getElementById('timeTotal'),
    btnMute: doc.getElementById('btnMute'),
    iconVolumeSvg: doc.getElementById('iconVolumeSvg'),
    labelMute: doc.getElementById('labelMute'),
    rangeVolume: doc.getElementById('rangeVolume'),
    valVolume: doc.getElementById('valVolume'),
    cueList: doc.getElementById('cueList'),
    btnPosLeft: doc.getElementById('btnPosLeft'),
    btnPosRight: doc.getElementById('btnPosRight'),
    btnAlignLeft: doc.getElementById('btnAlignLeft'),
    btnAlignRight: doc.getElementById('btnAlignRight'),
    triggerRes: doc.getElementById('triggerRes'),
    textRes: doc.getElementById('textRes'),
    menuRes: doc.getElementById('menuRes'),
    triggerFont: doc.getElementById('triggerFont'),
    textFont: doc.getElementById('textFont'),
    menuFont: doc.getElementById('menuFont'),
    inputFontFile: doc.getElementById('inputFontFile'),
    labelFontFile: doc.querySelector('label[for="inputFontFile"]'),
    btnOpenLocalFonts: doc.getElementById('btnOpenLocalFonts'),
    btnClearCustomFont: doc.getElementById('btnClearCustomFont'),
    localFontModalBackdrop: doc.getElementById('localFontModalBackdrop'),
    btnCloseLocalFont: doc.getElementById('btnCloseLocalFont'),
    inputLocalFontSearch: doc.getElementById('inputLocalFontSearch'),
    localFontCount: doc.getElementById('localFontCount'),
    localFontList: doc.getElementById('localFontList'),
    customResGrid: doc.getElementById('customResGrid'),
    inputCustomW: doc.getElementById('inputCustomW'),
    inputCustomH: doc.getElementById('inputCustomH'),
    rangeBgOpacity: doc.getElementById('rangeBgOpacity'),
    valBgOpacity: doc.getElementById('valBgOpacity'),
    btnOpacityLight: doc.getElementById('btnOpacityLight'),
    btnOpacityDefault: doc.getElementById('btnOpacityDefault'),
    btnOpacityDark: doc.getElementById('btnOpacityDark'),
    rangeBandWidth: doc.getElementById('rangeBandWidth'),
    valBandWidth: doc.getElementById('valBandWidth'),
    rangeBandFade: doc.getElementById('rangeBandFade'),
    valBandFade: doc.getElementById('valBandFade'),
    rangeFontSize: doc.getElementById('rangeFontSize'),
    valFontSize: doc.getElementById('valFontSize'),
    rangeLineGap: doc.getElementById('rangeLineGap'),
    valLineGap: doc.getElementById('valLineGap'),
    rangeFocusY: doc.getElementById('rangeFocusY'),
    valFocusY: doc.getElementById('valFocusY'),
    rangeMarginX: doc.getElementById('rangeMarginX'),
    valMarginX: doc.getElementById('valMarginX'),
    rangeScrollMs: doc.getElementById('rangeScrollMs'),
    valScrollMs: doc.getElementById('valScrollMs'),
    rangeLastDur: doc.getElementById('rangeLastDur'),
    valLastDur: doc.getElementById('valLastDur'),
    btnResetStyle: doc.getElementById('btnResetStyle'),
    lrcInput: doc.getElementById('lrcInput'),
    inputLrcFile: doc.getElementById('inputLrcFile'),
    labelLrcFile: doc.querySelector('label[for="inputLrcFile"]'),
    btnLoadSample: doc.getElementById('btnLoadSample'),
    btnOpenHelpHeader: doc.getElementById('btnOpenHelpHeader'),
    btnOpenHelpLyrics: doc.getElementById('btnOpenHelpLyrics'),
    helpModalBackdrop: doc.getElementById('helpModalBackdrop'),
    btnCloseHelp: doc.getElementById('btnCloseHelp'),
    btnExportMovAlpha: doc.getElementById('btnExportMovAlpha'),
    btnExportWebmAlpha: doc.getElementById('btnExportWebmAlpha'),
    btnExportMp4Black: doc.getElementById('btnExportMp4Black'),
    btnExportSrt: doc.getElementById('btnExportSrt'),
    btnExportExo: doc.getElementById('btnExportExo'),
    btnExportBgPng: doc.getElementById('btnExportBgPng'),
    recordStatus: doc.getElementById('recordStatus'),
    recordStatusText: doc.getElementById('recordStatusText'),
    recordProgressFill: doc.getElementById('recordProgressFill'),
    btnCancelRecord: doc.getElementById('btnCancelRecord'),
    mobileSheetBackdrop: doc.getElementById('mobileSheetBackdrop'),
    sheetTitle: doc.getElementById('sheetTitle'),
    sheetList: doc.getElementById('sheetList'),
    btnCloseSheet: doc.getElementById('btnCloseSheet'),
    noticeBar: doc.getElementById('noticeBar')
  };
}

export function createUiController({ el, getT, onSeekCue, doc } = {}) {
  let noticeTimer = null;
  let exportLocked = false;
  let previousHelpFocus = null;
  let previousLocalFontFocus = null;
  let localFontItems = [];
  let localFontSelectHandler = null;

  const t = (key, params) => getT()(key, params);
  const getOwnerDoc = () => doc || (el.helpModalBackdrop && el.helpModalBackdrop.ownerDocument) || (typeof document !== 'undefined' ? document : null);

  const lockableControls = [
    el.bgModeGradient,
    el.bgModeLight,
    el.bgModeChecker,
    el.bgModeVideo,
    el.inputBgImage,
    el.btnClearBgImage,
    el.inputAudio,
    el.btnClearAudio,
    el.btnPlayPause,
    el.btnResetTime,
    el.seekBar,
    el.btnMute,
    el.rangeVolume,
    el.btnPosLeft,
    el.btnPosRight,
    el.btnAlignLeft,
    el.btnAlignRight,
    el.triggerRes,
    el.triggerFont,
    el.inputFontFile,
    el.btnOpenLocalFonts,
    el.btnClearCustomFont,
    el.inputCustomW,
    el.inputCustomH,
    el.rangeBgOpacity,
    el.btnOpacityLight,
    el.btnOpacityDefault,
    el.btnOpacityDark,
    el.rangeBandWidth,
    el.rangeBandFade,
    el.rangeFontSize,
    el.rangeLineGap,
    el.rangeFocusY,
    el.rangeMarginX,
    el.rangeScrollMs,
    el.rangeLastDur,
    el.btnResetStyle,
    el.lrcInput,
    el.inputLrcFile,
    el.btnLoadSample,
    el.btnExportMovAlpha,
    el.btnExportWebmAlpha,
    el.btnExportMp4Black,
    el.btnExportSrt,
    el.btnExportExo,
    el.btnExportBgPng
  ].filter(Boolean);

  const lockableLabels = [
    el.labelBgImage,
    el.labelAudio,
    el.labelLrcFile,
    el.labelFontFile
  ].filter(Boolean);

  function showNotice(msg, { isError = false } = {}) {
    el.noticeBar.textContent = msg;
    el.noticeBar.classList.toggle('notice-bar--error', Boolean(isError));
    el.noticeBar.setAttribute('role', isError ? 'alert' : 'status');
    el.noticeBar.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    el.noticeBar.classList.add('is-visible');
    if (noticeTimer) clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      el.noticeBar.classList.remove('is-visible');
    }, isError ? 4200 : 2800);
  }

  function syncBodyScrollLock() {
    const ownerDoc = getOwnerDoc();
    const body = ownerDoc && ownerDoc.body;
    if (!body || !body.classList || typeof body.classList.toggle !== 'function') return;
    const anyOpen =
      Boolean(el.helpModalBackdrop && !el.helpModalBackdrop.hidden) ||
      Boolean(el.localFontModalBackdrop && !el.localFontModalBackdrop.hidden) ||
      Boolean(el.mobileSheetBackdrop && !el.mobileSheetBackdrop.hidden);
    body.classList.toggle('is-modal-open', anyOpen);
  }

  function closeAllMenus() {
    el.menuRes.hidden = true;
    el.triggerRes.setAttribute('aria-expanded', 'false');
    el.menuFont.hidden = true;
    el.triggerFont.setAttribute('aria-expanded', 'false');
    el.mobileSheetBackdrop.hidden = true;
    syncBodyScrollLock();
  }

  function setExportLock(locked) {
    exportLocked = Boolean(locked);
    if (exportLocked) {
      closeAllMenus();
    }
    for (const ctrl of lockableControls) {
      ctrl.disabled = exportLocked;
    }
    for (const label of lockableLabels) {
      if (exportLocked) {
        label.setAttribute('aria-disabled', 'true');
      } else {
        label.removeAttribute('aria-disabled');
      }
    }
    const cueButtons = el.cueList.querySelectorAll('.cue-item');
    cueButtons.forEach((btn) => {
      btn.disabled = exportLocked;
    });
  }

  function syncLifecycleState(appState) {
    const isWarn =
      appState === APP_STATES.EXPORTING_OFFLINE ||
      appState === APP_STATES.EXPORTING_REALTIME ||
      appState === APP_STATES.CANCELLING;

    if (appState === APP_STATES.PLAYING) {
      el.specState.textContent = t('spec.statePlaying');
    } else if (appState === APP_STATES.CANCELLING) {
      el.specState.textContent = t('spec.stateCancelling');
    } else if (appState === APP_STATES.EXPORTING_OFFLINE || appState === APP_STATES.EXPORTING_REALTIME) {
      el.specState.textContent = t('spec.stateExporting');
    } else {
      el.specState.textContent = t('spec.stateIdle');
    }

    el.specState.classList.toggle('spec-cell--ok', !isWarn);
    el.specState.classList.toggle('spec-cell--warn', isWarn);
    el.btnCancelRecord.disabled = appState === APP_STATES.CANCELLING;
  }

  function syncSpecAndToggles(state) {
    el.specResolution.textContent = `${state.width} × ${state.height}`;
    const posLabel = state.position === 'left' ? t('style.posLeft') : t('style.posRight');
    const alignLabel = state.textAlign === 'left' ? t('style.alignLeft') : t('style.alignRight');
    el.specPlacement.textContent = t('spec.placement', { position: posLabel, align: alignLabel });

    el.btnPosLeft.setAttribute('aria-pressed', String(state.position === 'left'));
    el.btnPosRight.setAttribute('aria-pressed', String(state.position === 'right'));
    el.btnAlignLeft.setAttribute('aria-pressed', String(state.textAlign === 'left'));
    el.btnAlignRight.setAttribute('aria-pressed', String(state.textAlign === 'right'));

    el.bgModeGradient.setAttribute('aria-pressed', String(state.bgMode === 'gradient'));
    if (el.bgModeLight) {
      el.bgModeLight.setAttribute('aria-pressed', String(state.bgMode === 'light'));
    }
    el.bgModeChecker.setAttribute('aria-pressed', String(state.bgMode === 'checker'));
    if (el.bgModeVideo) {
      el.bgModeVideo.hidden = !state.bgVideo;
      el.bgModeVideo.setAttribute('aria-pressed', String(state.bgMode === 'video'));
    }
  }

  function syncOpacityPresetButtons(bgOpacity) {
    const pct = Math.round(bgOpacity * 100);
    if (el.btnOpacityLight) {
      el.btnOpacityLight.setAttribute('aria-pressed', String(pct === 60));
    }
    if (el.btnOpacityDefault) {
      el.btnOpacityDefault.setAttribute('aria-pressed', String(pct === 85));
    }
    if (el.btnOpacityDark) {
      el.btnOpacityDark.setAttribute('aria-pressed', String(pct === 95));
    }
  }

  function syncSliders(state) {
    el.rangeBgOpacity.value = String(Math.round(state.bgOpacity * 100));
    el.valBgOpacity.textContent = `${Math.round(state.bgOpacity * 100)}%`;
    syncOpacityPresetButtons(state.bgOpacity);

    el.rangeBandWidth.value = String(state.bandWidthPct);
    el.valBandWidth.textContent = `${state.bandWidthPct}%`;

    if (el.rangeBandFade && el.valBandFade) {
      const fadePct = Number.isFinite(state.bandFadePct) ? state.bandFadePct : 12;
      el.rangeBandFade.value = String(fadePct);
      el.valBandFade.textContent = `${fadePct}%`;
    }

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

    const fontOpt = getFontOption(state.fontKey, state.customFont);
    if (state.customFont && state.customFont.displayName) {
      el.textFont.textContent = t('style.customFontLabel', { name: state.customFont.displayName });
    } else {
      el.textFont.textContent = t(fontOpt.labelKey);
    }
    if (el.btnClearCustomFont) {
      el.btnClearCustomFont.hidden = !state.customFont;
    }
  }

  function syncPlayIcon(isPlaying) {
    if (isPlaying) {
      el.iconPlaySvg.innerHTML = '<path d="M8 5v14M16 5v14" />';
      el.labelPlayPause.textContent = t('preview.pause');
    } else {
      el.iconPlaySvg.innerHTML = '<path d="M7 5l12 7-12 7V5z" />';
      el.labelPlayPause.textContent = t('preview.play');
    }
  }

  function syncAudioVolume(volume, isMuted) {
    el.rangeVolume.value = String(Math.round(volume * 100));
    el.valVolume.textContent = isMuted ? '0%' : `${Math.round(volume * 100)}%`;
    el.btnMute.setAttribute('aria-pressed', String(isMuted));
    el.labelMute.textContent = isMuted ? t('preview.muted') : t('preview.volume');
    if (isMuted || volume === 0) {
      el.iconVolumeSvg.innerHTML = '<path d="M4 10v4h4l5 4V6L8 10H4z" /><path d="M16 9l5 6M21 9l-5 6" />';
    } else {
      el.iconVolumeSvg.innerHTML = '<path d="M4 10v4h4l5 4V6L8 10H4z" /><path d="M16.5 8.5a5 5 0 0 1 0 7" /><path d="M19 6a8.5 8.5 0 0 1 0 12" />';
    }
  }

  function scrollCueItemIntoList(listEl, itemEl) {
    if (!listEl || !itemEl) return;
    const viewTop = Number(listEl.scrollTop) || 0;
    const clientHeight = Number(listEl.clientHeight) || 0;
    if (clientHeight <= 0) return;

    if (typeof listEl.getBoundingClientRect === 'function' && typeof itemEl.getBoundingClientRect === 'function') {
      const listRect = listEl.getBoundingClientRect();
      const itemRect = itemEl.getBoundingClientRect();
      const relTop = itemRect.top - listRect.top + viewTop;
      const relBottom = relTop + itemRect.height;
      if (relTop < viewTop) {
        listEl.scrollTop = Math.max(0, relTop);
      } else if (relBottom > viewTop + clientHeight) {
        listEl.scrollTop = Math.max(0, relBottom - clientHeight);
      }
      return;
    }

    if (typeof itemEl.offsetTop === 'number' && typeof itemEl.offsetHeight === 'number') {
      const relTop = itemEl.offsetTop;
      const relBottom = relTop + itemEl.offsetHeight;
      if (relTop < viewTop) {
        listEl.scrollTop = Math.max(0, relTop);
      } else if (relBottom > viewTop + clientHeight) {
        listEl.scrollTop = Math.max(0, relBottom - clientHeight);
      }
    }
  }

  function updateCueHighlight(activeCueIndex, isPlaying) {
    const items = el.cueList.querySelectorAll('[data-cue-index]');
    items.forEach((item) => {
      const idx = parseInt(item.dataset.cueIndex, 10);
      const isCur = idx === activeCueIndex;
      item.classList.toggle('is-active', isCur);
      if (isCur && isPlaying) {
        scrollCueItemIntoList(el.cueList, item);
      }
    });
  }

  function renderCueList(cues, activeCueIndex, isPlaying) {
    el.specCueCount.textContent = t('spec.cueCount', { count: cues.length });
    if (cues.length === 0) {
      el.cueList.innerHTML = `<div style="padding: 16px; text-align: center; color: var(--ink-muted); font-size: 13px;">${escapeHtml(t('timeline.empty'))}</div>`;
      return;
    }
    const frag = document.createDocumentFragment();
    cues.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cue-item';
      btn.disabled = exportLocked;
      btn.dataset.cueIndex = String(idx);
      btn.innerHTML = `<span class="cue-time mono">${formatTimeShort(c.start)}</span><span class="cue-text">${escapeHtml(c.text)}</span>`;
      btn.addEventListener('click', () => {
        if (!exportLocked && typeof onSeekCue === 'function') {
          onSeekCue(c.start + 0.02);
        }
      });
      frag.appendChild(btn);
    });
    el.cueList.innerHTML = '';
    el.cueList.appendChild(frag);
    updateCueHighlight(activeCueIndex, isPlaying);
  }

  function isCompactViewport() {
    return window.matchMedia('(max-width: 640px), (pointer: coarse)').matches;
  }

  function openSelectMenu(kind, currentVal, onPick) {
    if (exportLocked) return;
    const isRes = kind === 'resolution';
    const options = isRes ? RESOLUTION_OPTIONS : FONT_OPTIONS;
    const titleHtml = isRes ? t('style.resolutionLabelHtml') : t('style.fontLabelHtml');

    if (isCompactViewport()) {
      closeAllMenus();
      el.sheetTitle.innerHTML = titleHtml;
      el.sheetList.innerHTML = '';
      options.forEach((opt) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'custom-select-option';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(opt.value === currentVal));
        btn.textContent = t(opt.labelKey);
        btn.addEventListener('click', () => {
          closeAllMenus();
          onPick(opt.value);
        });
        li.appendChild(btn);
        el.sheetList.appendChild(li);
      });
      el.mobileSheetBackdrop.hidden = false;
      syncBodyScrollLock();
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
      btn.addEventListener('click', () => {
        closeAllMenus();
        onPick(opt.value);
      });
      li.appendChild(btn);
      menu.appendChild(li);
    });
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  }

  function trapTabInsideModal(e, backdrop) {
    if (e.key !== 'Tab') return;
    if (!backdrop || backdrop.hidden) return;
    const ownerDoc = getOwnerDoc();
    const focusables = getFocusableElements(backdrop);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = ownerDoc ? ownerDoc.activeElement : null;

    if (focusables.length === 1) {
      e.preventDefault();
      first.focus();
      return;
    }

    const isInside = typeof backdrop.contains === 'function'
      ? backdrop.contains(active)
      : focusables.includes(active);
    if (e.shiftKey) {
      if (!isInside || active === first) {
        e.preventDefault();
        last.focus();
      }
    } else if (!isInside || active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function handleHelpModalKeydown(e) {
    trapTabInsideModal(e, el.helpModalBackdrop);
  }

  function handleLocalFontModalKeydown(e) {
    trapTabInsideModal(e, el.localFontModalBackdrop);
  }

  function isHelpModalOpen() {
    return Boolean(el.helpModalBackdrop && !el.helpModalBackdrop.hidden);
  }

  function isLocalFontModalOpen() {
    return Boolean(el.localFontModalBackdrop && !el.localFontModalBackdrop.hidden);
  }

  function renderLocalFontList(query = '') {
    if (!el.localFontList) return;
    const filtered = filterLocalFonts(localFontItems, query);
    if (el.localFontCount) {
      el.localFontCount.textContent = t('localFontModal.count', {
        shown: filtered.length,
        total: localFontItems.length
      });
    }
    if (typeof el.localFontList.ownerDocument === 'object' && el.localFontList.ownerDocument && typeof el.localFontList.ownerDocument.createElement === 'function') {
      const ownerDoc = el.localFontList.ownerDocument;
      el.localFontList.innerHTML = '';
      if (filtered.length === 0) {
        const empty = ownerDoc.createElement('div');
        empty.className = 'local-font-empty';
        empty.textContent = t('localFontModal.empty');
        el.localFontList.appendChild(empty);
        return;
      }
      const frag = typeof ownerDoc.createDocumentFragment === 'function' ? ownerDoc.createDocumentFragment() : null;
      const target = frag || el.localFontList;
      filtered.forEach((item) => {
        const btn = ownerDoc.createElement('button');
        btn.type = 'button';
        btn.className = 'local-font-option';
        btn.setAttribute('role', 'option');
        btn.textContent = item.family;
        btn.style.fontFamily = `"${item.family.replace(/["\\]/g, '')}", sans-serif`;
        btn.addEventListener('click', () => {
          const handler = localFontSelectHandler;
          closeLocalFontModal();
          if (typeof handler === 'function') {
            handler(item);
          }
        });
        target.appendChild(btn);
      });
      if (frag) el.localFontList.appendChild(frag);
    }
  }

  function handleLocalFontSearchInput(e) {
    renderLocalFontList(e && e.target ? e.target.value : '');
  }

  function openLocalFontModal(fonts = [], { onSelect } = {}) {
    if (!el.localFontModalBackdrop || !el.localFontModalBackdrop.hidden) return;
    const ownerDoc = getOwnerDoc();
    previousLocalFontFocus = ownerDoc ? ownerDoc.activeElement : null;
    localFontItems = Array.isArray(fonts) ? fonts : [];
    localFontSelectHandler = typeof onSelect === 'function' ? onSelect : null;
    closeAllMenus();
    if (el.inputLocalFontSearch) {
      el.inputLocalFontSearch.value = '';
      if (typeof el.inputLocalFontSearch.addEventListener === 'function') {
        el.inputLocalFontSearch.addEventListener('input', handleLocalFontSearchInput);
      }
    }
    renderLocalFontList('');
    el.localFontModalBackdrop.hidden = false;
    syncBodyScrollLock();
    if (el.pageShell) {
      el.pageShell.inert = true;
    }
    if (ownerDoc && typeof ownerDoc.addEventListener === 'function') {
      ownerDoc.addEventListener('keydown', handleLocalFontModalKeydown);
    }
    if (el.inputLocalFontSearch && typeof el.inputLocalFontSearch.focus === 'function') {
      el.inputLocalFontSearch.focus();
    } else if (el.btnCloseLocalFont && typeof el.btnCloseLocalFont.focus === 'function') {
      el.btnCloseLocalFont.focus();
    }
  }

  function closeLocalFontModal() {
    if (!el.localFontModalBackdrop || el.localFontModalBackdrop.hidden) return;
    const ownerDoc = getOwnerDoc();
    el.localFontModalBackdrop.hidden = true;
    syncBodyScrollLock();
    if (el.pageShell && !isHelpModalOpen()) {
      el.pageShell.inert = false;
    }
    if (ownerDoc && typeof ownerDoc.removeEventListener === 'function') {
      ownerDoc.removeEventListener('keydown', handleLocalFontModalKeydown);
    }
    if (el.inputLocalFontSearch && typeof el.inputLocalFontSearch.removeEventListener === 'function') {
      el.inputLocalFontSearch.removeEventListener('input', handleLocalFontSearchInput);
    }
    localFontSelectHandler = null;
    localFontItems = [];
    if (el.localFontList) {
      el.localFontList.innerHTML = '';
    }
    const restoreTarget = previousLocalFontFocus;
    previousLocalFontFocus = null;
    if (restoreTarget && restoreTarget.isConnected !== false && typeof restoreTarget.focus === 'function') {
      restoreTarget.focus();
    }
  }

  function openHelpModal() {
    if (!el.helpModalBackdrop || !el.helpModalBackdrop.hidden) return;
    const ownerDoc = getOwnerDoc();
    previousHelpFocus = ownerDoc ? ownerDoc.activeElement : null;
    closeAllMenus();
    el.helpModalBackdrop.hidden = false;
    syncBodyScrollLock();
    if (el.pageShell) {
      el.pageShell.inert = true;
    }
    if (ownerDoc && typeof ownerDoc.addEventListener === 'function') {
      ownerDoc.addEventListener('keydown', handleHelpModalKeydown);
    }
    if (el.btnCloseHelp && typeof el.btnCloseHelp.focus === 'function') {
      el.btnCloseHelp.focus();
    }
  }

  function closeHelpModal() {
    if (!el.helpModalBackdrop || el.helpModalBackdrop.hidden) return;
    const ownerDoc = getOwnerDoc();
    el.helpModalBackdrop.hidden = true;
    syncBodyScrollLock();
    if (el.pageShell) {
      el.pageShell.inert = false;
    }
    if (ownerDoc && typeof ownerDoc.removeEventListener === 'function') {
      ownerDoc.removeEventListener('keydown', handleHelpModalKeydown);
    }
    const restoreTarget = previousHelpFocus;
    previousHelpFocus = null;
    if (restoreTarget && restoreTarget.isConnected !== false && typeof restoreTarget.focus === 'function') {
      restoreTarget.focus();
    }
  }

  function setupTocObserver(doc = document) {
    const headings = doc.querySelectorAll('h2[id], h3[id]');
    const desktopLinks = doc.querySelectorAll('#desktopTocList .toc-link');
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

    doc.querySelectorAll('#mobileTocList a').forEach((a) => {
      a.addEventListener('click', () => {
        const det = a.closest('details');
        if (det) det.open = false;
      });
    });
  }

  return {
    showNotice,
    setExportLock,
    syncLifecycleState,
    syncSpecAndToggles,
    syncOpacityPresetButtons,
    syncSliders,
    syncPlayIcon,
    syncAudioVolume,
    renderCueList,
    updateCueHighlight,
    closeAllMenus,
    openSelectMenu,
    openHelpModal,
    closeHelpModal,
    isHelpModalOpen,
    openLocalFontModal,
    closeLocalFontModal,
    isLocalFontModalOpen,
    setupTocObserver
  };
}
