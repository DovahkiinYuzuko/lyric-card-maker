import { resolveLocaleCandidates, loadLocaleBundle, applyI18nToDocument } from './i18n.js';
import { createLogger } from './logger.js';
import { APP_STATES, createLifecycleFsm } from './state-machine.js';
import { parseLrc, decodeLrcBytes, formatTimeShort } from './lrc-parser.js';
import { DEFAULT_STYLE, resolveEffectiveDimensions, getFontOption, resolveExoFontBytes, initBudouX, clearLayoutCaches, createRenderSnapshot } from './layout-engine.js';
import { renderLyricCardToContext, clearRendererCaches } from './canvas-renderer.js';
import {
  buildCustomFontFamilyName,
  stripFontFileExtension,
  loadCustomFontFromBuffer,
  buildLocalFontSourceCandidates,
  loadLocalFontByName,
  isLocalFontAccessSupported,
  queryAvailableLocalFonts
} from './font-loader.js';
import { exportVideo } from './video-exporter.js';
import { buildSrt, buildExoBytes, exportBackgroundBandPng, triggerDownload } from './subtitle-exporter.js';
import { createSilentClockSource, createHtmlAudioSource } from './media-source.js';
import { collectElements, createUiController } from './ui-controller.js';

const log = createLogger('main');
const el = collectElements(document);
const ctx = el.canvas.getContext('2d');

let t = (key) => key;

const state = {
  ...DEFAULT_STYLE,
  lrcText: '',
  cues: [],
  title: 'lyrics',
  totalDuration: 22.8,
  currentTime: 0,
  bgMode: 'gradient',
  bgImage: null,
  bgImageUrl: null,
  bgVideo: null,
  volume: 0.8,
  isMuted: false,
  lastRafTs: null,
  rafId: null,
  activeCueIndex: -1,
  cancelExportFn: null
};

let bgImageSeq = 0;
let customFontSeq = 0;
let activeCustomFontHandle = null;

const fsm = createLifecycleFsm(APP_STATES.IDLE);

const ui = createUiController({
  el,
  getT: () => t,
  onSeekCue: (sec) => seekTo(sec)
});

const silentSource = createSilentClockSource({
  getDuration: () => state.totalDuration
});

const audioSource = createHtmlAudioSource({
  audioEl: el.audioPlayer,
  logger: createLogger('media-source'),
  onMetadataLoaded: ({ filename, hasVideo }) => {
    el.audioStatusText.textContent = filename;
    el.btnClearAudio.hidden = false;
    if (hasVideo) {
      state.bgVideo = audioSource.getMediaElement();
      state.bgMode = 'video';
      ui.syncSpecAndToggles(state);
    } else {
      state.bgVideo = null;
      if (state.bgMode === 'video') {
        state.bgMode = state.bgImage ? 'image' : 'gradient';
      }
      ui.syncSpecAndToggles(state);
    }
    rebuildFromLrc();
    ui.showNotice(t(hasVideo ? 'notice.videoBgLoaded' : 'notice.audioLoaded'));
  },
  onFrameReady: () => {
    if (state.bgVideo && state.bgMode === 'video') {
      renderPreview();
    }
  },
  onError: (kind) => {
    if (kind === 'load') {
      el.inputAudio.value = '';
      el.audioStatusText.textContent = t('preview.audioNone');
      el.btnClearAudio.hidden = true;
      state.bgVideo = null;
      if (state.bgMode === 'video') {
        state.bgMode = state.bgImage ? 'image' : 'gradient';
      }
      ui.syncSpecAndToggles(state);
      rebuildFromLrc();
      ui.showNotice(t('notice.audioLoadFailed'), { isError: true });
    } else if (kind === 'play') {
      pausePlayback();
      ui.showNotice(t('notice.audioPlayFailed'), { isError: true });
    }
  }
});

function getActiveMediaSource() {
  return audioSource.hasFile() ? audioSource : silentSource;
}

fsm.subscribe(({ prev, next, reason }) => {
  log.info(`FSM transition: ${prev} -> ${next}`, { reason });
  ui.syncLifecycleState(next);
  ui.setExportLock(fsm.isLocked());
  ui.syncPlayIcon(fsm.isPlaying());
});

function renderPreview() {
  const w = state.width;
  const h = state.height;
  if (el.canvas.width !== w || el.canvas.height !== h) {
    el.canvas.width = w;
    el.canvas.height = h;
  }
  const activeIdx = renderLyricCardToContext(ctx, w, h, state.currentTime, 'preview', state);
  if (activeIdx !== state.activeCueIndex) {
    state.activeCueIndex = activeIdx;
    ui.updateCueHighlight(state.activeCueIndex, fsm.isPlaying());
  }
}

function rebuildFromLrc() {
  const parsed = parseLrc(state.lrcText, state.lastDuration);
  state.cues = parsed.cues;
  state.title = parsed.title;

  const audioDur = audioSource.getDuration();
  state.totalDuration = Math.max(parsed.totalDuration, audioDur);

  el.seekBar.max = String(state.totalDuration.toFixed(2));
  el.timeTotal.textContent = formatTimeShort(state.totalDuration);
  if (state.currentTime > state.totalDuration) {
    state.currentTime = 0;
    silentSource.seek(0);
    el.seekBar.value = '0';
    el.timeCurrent.textContent = formatTimeShort(0);
  }
  state.activeCueIndex = -1;
  ui.renderCueList(state.cues, state.activeCueIndex, fsm.isPlaying());
  renderPreview();
}

function stopLoop() {
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }
  state.lastRafTs = null;
}

function tick(ts) {
  if (!fsm.isPlaying()) {
    stopLoop();
    return;
  }

  const source = getActiveMediaSource();
  if (source.hasExternalClock()) {
    state.currentTime = source.getCurrentTime();
    if (source.isEnded() || state.currentTime >= state.totalDuration) {
      state.currentTime = state.totalDuration;
      pausePlayback();
    }
  } else {
    if (state.lastRafTs !== null) {
      const dt = (ts - state.lastRafTs) / 1000;
      state.currentTime = silentSource.advance(dt);
      if (silentSource.isEnded() || state.currentTime >= state.totalDuration) {
        state.currentTime = state.totalDuration;
        pausePlayback();
      }
    }
    state.lastRafTs = ts;
  }

  el.seekBar.value = String(state.currentTime.toFixed(2));
  el.timeCurrent.textContent = formatTimeShort(state.currentTime);
  renderPreview();

  if (fsm.isPlaying()) {
    state.rafId = requestAnimationFrame(tick);
  }
}

function startPlayback() {
  if (fsm.isLocked() || fsm.isPlaying()) return;
  if (state.currentTime >= state.totalDuration - 0.05) {
    state.currentTime = 0;
  }

  fsm.transition(APP_STATES.PLAYING, 'startPlayback');
  const source = getActiveMediaSource();
  source.seek(state.currentTime);
  source.play().catch(() => {
    // Error is logged and surfaced via audioSource onError handler
  });

  stopLoop();
  state.rafId = requestAnimationFrame(tick);
}

function pausePlayback() {
  getActiveMediaSource().pause();
  stopLoop();
  if (fsm.isPlaying()) {
    fsm.transition(APP_STATES.IDLE, 'pausePlayback');
  }
}

function seekTo(sec) {
  if (fsm.isLocked()) return;
  state.currentTime = Math.max(0, Math.min(state.totalDuration, sec));
  el.seekBar.value = String(state.currentTime.toFixed(2));
  el.timeCurrent.textContent = formatTimeShort(state.currentTime);
  silentSource.seek(state.currentTime);
  if (audioSource.hasFile()) {
    audioSource.seek(state.currentTime);
  }
  renderPreview();
}

function finishExportUi() {
  state.cancelExportFn = null;
  el.recordStatus.hidden = true;
}

async function handleExportVideo({ bgType, format = 'webm' }) {
  if (fsm.isLocked()) {
    ui.showNotice(t('notice.alreadyExporting'));
    return;
  }
  if (state.cues.length === 0) {
    ui.showNotice(t('notice.noLyrics'));
    return;
  }

  pausePlayback();
  const snapshot = createRenderSnapshot(state);
  el.recordStatus.hidden = false;
  el.recordProgressFill.style.width = '0%';
  el.recordStatusText.textContent = t('export.preparing');

  try {
    await exportVideo({
      snapshot,
      bgType,
      format,
      fsm,
      logger: createLogger('video-exporter'),
      onCancelReady: (cancelFn) => {
        state.cancelExportFn = cancelFn;
      },
      onProgress: ({ mode, pct, current, total }) => {
        el.recordProgressFill.style.width = `${pct.toFixed(1)}%`;
        if (mode === 'offline') {
          el.recordStatusText.textContent = t('export.progressOffline', {
            pct: Math.round(pct),
            current: formatTimeShort(current),
            total: formatTimeShort(total)
          });
        } else {
          el.recordStatusText.textContent = t('export.progressRealtime', {
            current: formatTimeShort(current),
            total: formatTimeShort(total)
          });
        }
      },
      onComplete: ({ blob, filename, fellBackToWebm }) => {
        finishExportUi();
        triggerDownload(blob, filename);
        ui.showNotice(t(fellBackToWebm ? 'notice.mp4FallbackSaved' : 'notice.videoSaved'));
      },
      onCanceled: () => {
        finishExportUi();
        ui.showNotice(t('notice.exportCanceled'));
      },
      onError: (code) => {
        finishExportUi();
        if (code === 'unsupported') {
          ui.showNotice(t('notice.videoUnsupported'), { isError: true });
        } else if (code === 'startFailed') {
          ui.showNotice(t('notice.videoStartFailed'), { isError: true });
        } else {
          ui.showNotice(t('notice.exportFailed'), { isError: true });
        }
      }
    });
  } catch (err) {
    log.failure('handleExportVideo', err, { bgType, format });
    state.cancelExportFn = null;
    fsm.resetToIdle('export threw unexpected error');
    finishExportUi();
    ui.showNotice(t('notice.exportFailed'), { isError: true });
  }
}

function loadBackgroundImage(file) {
  log.enter('loadBackgroundImage', { name: file.name, size: file.size, type: file.type });
  const mySeq = ++bgImageSeq;
  const nextUrl = URL.createObjectURL(file);
  const img = new Image();

  img.onload = () => {
    if (mySeq !== bgImageSeq) {
      URL.revokeObjectURL(nextUrl);
      return;
    }
    if (state.bgImageUrl) URL.revokeObjectURL(state.bgImageUrl);
    state.bgImage = img;
    state.bgImageUrl = nextUrl;
    state.bgMode = 'image';
    el.btnClearBgImage.hidden = false;
    ui.syncSpecAndToggles(state);
    renderPreview();
    log.success('loadBackgroundImage', { name: file.name, width: img.naturalWidth, height: img.naturalHeight });
    ui.showNotice(t('notice.bgImageLoaded'));
  };

  img.onerror = () => {
    URL.revokeObjectURL(nextUrl);
    if (mySeq !== bgImageSeq) return;
    el.inputBgImage.value = '';
    log.failure('loadBackgroundImage', new Error('Image decode or load failed'), { name: file.name });
    ui.showNotice(t('notice.bgImageLoadFailed'), { isError: true });
  };

  img.src = nextUrl;
}

function readLrcFile(file) {
  log.enter('readLrcFile', { name: file.name, size: file.size });
  const reader = new FileReader();
  reader.onload = () => {
    const { text, encoding } = decodeLrcBytes(reader.result);
    state.lrcText = text;
    el.lrcInput.value = state.lrcText;
    rebuildFromLrc();
    seekTo(state.cues[0] ? state.cues[0].start + 0.02 : 0);
    log.success('readLrcFile', { name: file.name, encoding, cues: state.cues.length });
    ui.showNotice(t('notice.lrcLoaded'));
  };
  reader.onerror = () => {
    log.failure('readLrcFile', reader.error || new Error('FileReader failed'), { name: file.name });
    ui.showNotice(t('notice.lrcLoadFailed'), { isError: true });
  };
  reader.readAsArrayBuffer(file);
}

function clearActiveCustomFont({ silent = false } = {}) {
  customFontSeq++;
  if (activeCustomFontHandle) {
    activeCustomFontHandle.dispose();
    activeCustomFontHandle = null;
  }
  state.customFont = null;
  if (el.inputFontFile) {
    el.inputFontFile.value = '';
  }
  clearLayoutCaches();
  clearRendererCaches();
  ui.syncSliders(state);
  ui.syncSpecAndToggles(state);
  renderPreview();
  if (!silent) {
    ui.showNotice(t('notice.customFontCleared'));
  }
}

async function applyCustomFontBuffer({ buffer, displayName, source }) {
  log.enter('applyCustomFontBuffer', { displayName, source, byteLength: buffer ? buffer.byteLength : 0 });
  const mySeq = ++customFontSeq;
  const family = buildCustomFontFamilyName(mySeq);
  try {
    const handle = await loadCustomFontFromBuffer({ buffer, family });
    if (mySeq !== customFontSeq || fsm.isLocked()) {
      handle.dispose();
      return;
    }
    if (activeCustomFontHandle) {
      activeCustomFontHandle.dispose();
    }
    activeCustomFontHandle = handle;
    state.customFont = {
      source,
      family,
      displayName,
      buffer: buffer.slice(0)
    };
    clearLayoutCaches();
    clearRendererCaches();
    ui.syncSliders(state);
    ui.syncSpecAndToggles(state);
    renderPreview();
    log.success('applyCustomFontBuffer', { displayName, source, family });
    ui.showNotice(t('notice.customFontLoaded', { name: displayName }));
  } catch (err) {
    if (mySeq !== customFontSeq) return;
    log.failure('applyCustomFontBuffer', err, { displayName, source });
    ui.showNotice(t('notice.customFontLoadFailed'), { isError: true });
  }
}

async function loadFontFile(file) {
  if (!file) return;
  try {
    const buffer = await file.arrayBuffer();
    const displayName = stripFontFileExtension(file.name);
    await applyCustomFontBuffer({ buffer, displayName, source: 'file' });
  } catch (err) {
    log.failure('loadFontFile', err, { name: file.name });
    ui.showNotice(t('notice.customFontLoadFailed'), { isError: true });
  } finally {
    if (el.inputFontFile) {
      el.inputFontFile.value = '';
    }
  }
}

async function applyLocalFontItem(item) {
  if (!item || typeof item.family !== 'string' || !item.family.trim()) {
    ui.showNotice(t('notice.customFontLoadFailed'), { isError: true });
    return;
  }
  const displayName = item.family.trim();
  const localNames = buildLocalFontSourceCandidates(item);
  log.enter('applyLocalFontItem', { displayName, localNamesCount: localNames.length });
  const mySeq = ++customFontSeq;
  const alias = buildCustomFontFamilyName(mySeq);

  let nextHandle = null;
  let nextFamily = alias;
  let nextBuffer = null;
  let mode = 'buffer';

  try {
    const blob = await item.raw.blob();
    const buffer = await blob.arrayBuffer();
    nextHandle = await loadCustomFontFromBuffer({ buffer, family: alias });
    nextBuffer = buffer.slice(0);
  } catch (bufferErr) {
    if (mySeq !== customFontSeq || fsm.isLocked()) return;
    log.warn('applyLocalFontItem buffer load failed; falling back to local font reference', {
      displayName,
      reason: bufferErr instanceof Error ? `${bufferErr.name}: ${bufferErr.message}` : String(bufferErr)
    });
    const localHandle = await loadLocalFontByName({ family: alias, localNames });
    if (mySeq !== customFontSeq || fsm.isLocked()) {
      if (localHandle) localHandle.dispose();
      return;
    }
    if (localHandle) {
      nextHandle = localHandle;
      nextFamily = alias;
      mode = 'local-face';
    } else {
      nextHandle = null;
      nextFamily = displayName;
      mode = 'system-family';
    }
  }

  if (mySeq !== customFontSeq || fsm.isLocked()) {
    if (nextHandle) nextHandle.dispose();
    return;
  }

  if (activeCustomFontHandle) {
    activeCustomFontHandle.dispose();
  }
  activeCustomFontHandle = nextHandle;
  state.customFont = {
    source: 'local',
    family: nextFamily,
    displayName,
    buffer: nextBuffer,
    localNames
  };
  clearLayoutCaches();
  clearRendererCaches();
  ui.syncSliders(state);
  ui.syncSpecAndToggles(state);
  renderPreview();
  log.success('applyLocalFontItem', { displayName, family: nextFamily, mode });
  ui.showNotice(t('notice.customFontLoaded', { name: displayName }));
}

async function openLocalFontsPicker() {
  if (fsm.isLocked()) return;
  if (!isLocalFontAccessSupported(window)) {
    ui.showNotice(t('notice.localFontsUnavailable'), { isError: true });
    return;
  }
  try {
    const fonts = await queryAvailableLocalFonts({ logger: createLogger('font-loader') });
    if (fonts.length === 0) {
      ui.showNotice(t('notice.localFontsEmpty'), { isError: true });
      return;
    }
    ui.openLocalFontModal(fonts, {
      onSelect: async (item) => {
        try {
          await applyLocalFontItem(item);
        } catch (err) {
          log.failure('selectLocalFont', err, { family: item && item.family });
          ui.showNotice(t('notice.customFontLoadFailed'), { isError: true });
        }
      }
    });
  } catch (err) {
    const isDenied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    ui.showNotice(
      t(isDenied ? 'notice.localFontsPermissionDenied' : 'notice.localFontsUnavailable'),
      { isError: true }
    );
  }
}

function syncEffectiveResolution() {
  const dims = resolveEffectiveDimensions({
    resolutionKey: state.resolutionKey,
    width: state.width,
    height: state.height,
    baseWidth: state.baseWidth,
    baseHeight: state.baseHeight,
    bandWidthPct: state.bandWidthPct,
    bandFadePct: state.bandFadePct
  });
  state.width = dims.width;
  state.height = dims.height;
  state.bandOnly = dims.bandOnly;
}

function applyCustomResolution() {
  if (fsm.isLocked()) return;
  let w = Math.max(240, Math.min(3840, parseInt(el.inputCustomW.value, 10) || 1920));
  let h = Math.max(240, Math.min(3840, parseInt(el.inputCustomH.value, 10) || 1080));
  w = w % 2 === 0 ? w : w + 1;
  h = h % 2 === 0 ? h : h + 1;
  state.baseWidth = w;
  state.baseHeight = h;
  state.width = w;
  state.height = h;
  state.bandOnly = false;
  ui.syncSpecAndToggles(state);
  renderPreview();
}

function bindEvents() {
  el.btnOpenHelpHeader.addEventListener('click', ui.openHelpModal);
  el.btnOpenHelpLyrics.addEventListener('click', ui.openHelpModal);
  el.btnCloseHelp.addEventListener('click', ui.closeHelpModal);
  el.helpModalBackdrop.addEventListener('click', (e) => {
    if (e.target === el.helpModalBackdrop) ui.closeHelpModal();
  });

  el.triggerRes.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.openSelectMenu('resolution', state.resolutionKey, (val) => {
      state.resolutionKey = val;
      if (val === 'band-only') {
        syncEffectiveResolution();
      } else if (val !== 'custom') {
        const [w, h] = val.split('x').map(Number);
        state.baseWidth = w;
        state.baseHeight = h;
        state.width = w;
        state.height = h;
        state.bandOnly = false;
      } else {
        state.width = state.baseWidth || state.width;
        state.height = state.baseHeight || state.height;
        state.bandOnly = false;
      }
      ui.syncSliders(state);
      ui.syncSpecAndToggles(state);
      renderPreview();
    });
  });

  el.triggerFont.addEventListener('click', (e) => {
    e.stopPropagation();
    ui.openSelectMenu('font', state.fontKey, (val) => {
      state.fontKey = val;
      if (state.customFont) {
        clearActiveCustomFont({ silent: true });
      } else {
        clearLayoutCaches();
        clearRendererCaches();
        ui.syncSliders(state);
        ui.syncSpecAndToggles(state);
        renderPreview();
      }
    });
  });

  if (el.inputFontFile) {
    el.inputFontFile.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file || fsm.isLocked()) return;
      loadFontFile(file);
    });
  }

  if (el.btnOpenLocalFonts) {
    el.btnOpenLocalFonts.addEventListener('click', () => {
      openLocalFontsPicker();
    });
  }

  if (el.btnClearCustomFont) {
    el.btnClearCustomFont.addEventListener('click', () => {
      if (fsm.isLocked()) return;
      clearActiveCustomFont();
    });
  }

  if (el.btnCloseLocalFont) {
    el.btnCloseLocalFont.addEventListener('click', ui.closeLocalFontModal);
  }
  if (el.localFontModalBackdrop) {
    el.localFontModalBackdrop.addEventListener('click', (e) => {
      if (e.target === el.localFontModalBackdrop) ui.closeLocalFontModal();
    });
  }

  el.btnCloseSheet.addEventListener('click', ui.closeAllMenus);
  el.mobileSheetBackdrop.addEventListener('click', (e) => {
    if (e.target === el.mobileSheetBackdrop) ui.closeAllMenus();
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
      ui.closeAllMenus();
      ui.closeHelpModal();
      ui.closeLocalFontModal();
      return;
    }
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'TEXTAREA' || tag === 'INPUT') return;
    if (ui.isHelpModalOpen() || ui.isLocalFontModalOpen()) return;
    if (e.code === 'Space') {
      if (fsm.isLocked()) return;
      e.preventDefault();
      if (fsm.isPlaying()) pausePlayback();
      else startPlayback();
    }
  });

  el.btnPlayPause.addEventListener('click', () => {
    if (fsm.isPlaying()) pausePlayback();
    else startPlayback();
  });

  el.btnResetTime.addEventListener('click', () => seekTo(0));

  el.seekBar.addEventListener('input', (e) => {
    seekTo(parseFloat(e.target.value) || 0);
  });

  el.btnMute.addEventListener('click', () => {
    state.isMuted = !state.isMuted;
    audioSource.setVolume(state.volume, state.isMuted);
    ui.syncAudioVolume(state.volume, state.isMuted);
  });

  el.rangeVolume.addEventListener('input', (e) => {
    const pct = parseInt(e.target.value, 10) || 0;
    state.volume = pct / 100;
    if (pct > 0 && state.isMuted) {
      state.isMuted = false;
    }
    audioSource.setVolume(state.volume, state.isMuted);
    ui.syncAudioVolume(state.volume, state.isMuted);
  });

  el.bgModeGradient.addEventListener('click', () => {
    state.bgMode = 'gradient';
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  if (el.bgModeLight) {
    el.bgModeLight.addEventListener('click', () => {
      state.bgMode = 'light';
      ui.syncSpecAndToggles(state);
      renderPreview();
    });
  }

  el.bgModeChecker.addEventListener('click', () => {
    state.bgMode = 'checker';
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  if (el.bgModeVideo) {
    el.bgModeVideo.addEventListener('click', () => {
      if (!state.bgVideo) return;
      state.bgMode = 'video';
      ui.syncSpecAndToggles(state);
      renderPreview();
    });
  }

  el.inputBgImage.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || fsm.isLocked()) return;
    loadBackgroundImage(file);
  });

  el.btnClearBgImage.addEventListener('click', () => {
    bgImageSeq++;
    if (state.bgImageUrl) URL.revokeObjectURL(state.bgImageUrl);
    state.bgImage = null;
    state.bgImageUrl = null;
    state.bgMode = state.bgVideo ? 'video' : 'gradient';
    el.inputBgImage.value = '';
    el.btnClearBgImage.hidden = true;
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  el.inputAudio.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file || fsm.isLocked()) return;
    pausePlayback();
    audioSource.loadFile(file, state.volume, state.isMuted);
  });

  el.btnClearAudio.addEventListener('click', () => {
    pausePlayback();
    audioSource.clear();
    state.bgVideo = null;
    if (state.bgMode === 'video') {
      state.bgMode = state.bgImage ? 'image' : 'gradient';
    }
    el.inputAudio.value = '';
    el.audioStatusText.textContent = t('preview.audioNone');
    el.btnClearAudio.hidden = true;
    ui.syncSpecAndToggles(state);
    rebuildFromLrc();
  });

  el.btnPosLeft.addEventListener('click', () => {
    state.position = 'left';
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  el.btnPosRight.addEventListener('click', () => {
    state.position = 'right';
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  el.btnAlignLeft.addEventListener('click', () => {
    state.textAlign = 'left';
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  el.btnAlignRight.addEventListener('click', () => {
    state.textAlign = 'right';
    ui.syncSpecAndToggles(state);
    renderPreview();
  });

  el.inputCustomW.addEventListener('input', applyCustomResolution);
  el.inputCustomH.addEventListener('input', applyCustomResolution);

  const applyBgOpacityPct = (pct) => {
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    state.bgOpacity = clamped / 100;
    el.rangeBgOpacity.value = String(clamped);
    el.valBgOpacity.textContent = `${clamped}%`;
    ui.syncOpacityPresetButtons(state.bgOpacity);
    renderPreview();
  };

  el.rangeBgOpacity.addEventListener('input', (e) => {
    const pct = parseInt(e.target.value, 10) || 0;
    applyBgOpacityPct(pct);
  });

  if (el.btnOpacityLight) {
    el.btnOpacityLight.addEventListener('click', () => applyBgOpacityPct(60));
  }
  if (el.btnOpacityDefault) {
    el.btnOpacityDefault.addEventListener('click', () => applyBgOpacityPct(85));
  }
  if (el.btnOpacityDark) {
    el.btnOpacityDark.addEventListener('click', () => applyBgOpacityPct(95));
  }

  el.rangeBandWidth.addEventListener('input', (e) => {
    state.bandWidthPct = parseInt(e.target.value, 10) || DEFAULT_STYLE.bandWidthPct;
    el.valBandWidth.textContent = `${state.bandWidthPct}%`;
    if (state.resolutionKey === 'band-only') {
      syncEffectiveResolution();
      ui.syncSpecAndToggles(state);
    }
    renderPreview();
  });

  if (el.rangeBandFade && el.valBandFade) {
    el.rangeBandFade.addEventListener('input', (e) => {
      const pct = Math.max(0, Math.min(40, parseInt(e.target.value, 10) || 0));
      state.bandFadePct = pct;
      el.valBandFade.textContent = `${pct}%`;
      if (state.resolutionKey === 'band-only') {
        syncEffectiveResolution();
        ui.syncSpecAndToggles(state);
      }
      renderPreview();
    });
  }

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
    customFontSeq++;
    if (activeCustomFontHandle) {
      activeCustomFontHandle.dispose();
      activeCustomFontHandle = null;
    }
    if (el.inputFontFile) {
      el.inputFontFile.value = '';
    }
    Object.assign(state, DEFAULT_STYLE);
    clearLayoutCaches();
    clearRendererCaches();
    ui.syncSliders(state);
    ui.syncSpecAndToggles(state);
    rebuildFromLrc();
    ui.showNotice(t('notice.styleReset'));
  });

  el.lrcInput.addEventListener('input', (e) => {
    state.lrcText = e.target.value;
    rebuildFromLrc();
  });

  el.inputLrcFile.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file && !fsm.isLocked()) readLrcFile(file);
  });

  el.lrcInput.addEventListener('dragover', (e) => e.preventDefault());
  el.lrcInput.addEventListener('drop', (e) => {
    e.preventDefault();
    if (fsm.isLocked()) return;
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) readLrcFile(file);
  });

  el.btnLoadSample.addEventListener('click', () => {
    const sampleLrc = t('sample.lrc');
    state.lrcText = sampleLrc;
    el.lrcInput.value = sampleLrc;
    rebuildFromLrc();
    seekTo(8.5);
    ui.showNotice(t('notice.sampleLoaded'));
  });

  if (el.btnExportMovAlpha) {
    el.btnExportMovAlpha.addEventListener('click', () => handleExportVideo({ bgType: 'transparent', format: 'mov' }));
  }
  el.btnExportWebmAlpha.addEventListener('click', () => handleExportVideo({ bgType: 'transparent', format: 'webm' }));
  if (el.btnExportMp4Black) {
    el.btnExportMp4Black.addEventListener('click', () => handleExportVideo({ bgType: 'black', format: 'mp4' }));
  }
  el.btnCancelRecord.addEventListener('click', () => {
    if (state.cancelExportFn) state.cancelExportFn();
  });

  const createSubtitleMeasureContext = (snapshot) => {
    const measureCanvas = document.createElement('canvas');
    const measureCtx = measureCanvas.getContext('2d');
    if (measureCtx) {
      const fontCfg = getFontOption(snapshot.fontKey, snapshot.customFont);
      measureCtx.font = `700 ${Math.round(snapshot.fontSize * 1.12)}px ${fontCfg.css}`;
    }
    return measureCtx;
  };

  const handleExportSrt = () => {
    if (fsm.isLocked()) return;
    if (state.cues.length === 0) {
      ui.showNotice(t('notice.noLyrics'));
      return;
    }
    const snapshot = createRenderSnapshot(state);
    const measureCtx = createSubtitleMeasureContext(snapshot);
    const blob = new Blob([buildSrt(snapshot.cues, { snapshot, measureCtx })], { type: 'text/plain;charset=utf-8' });
    triggerDownload(blob, `${snapshot.title}.srt`);
    log.success('exportSrt', { title: snapshot.title, cues: snapshot.cues.length });
    ui.showNotice(t('notice.srtSaved'));
  };

  el.btnExportSrt.addEventListener('click', handleExportSrt);

  el.btnExportExo.addEventListener('click', () => {
    if (fsm.isLocked()) return;
    if (state.cues.length === 0) {
      ui.showNotice(t('notice.noLyrics'));
      return;
    }
    const snapshot = createRenderSnapshot(state);
    const measureCtx = createSubtitleMeasureContext(snapshot);
    const exoFont = resolveExoFontBytes(snapshot.fontKey, snapshot.customFont);
    const blob = new Blob([buildExoBytes(snapshot, { measureCtx })], { type: 'application/octet-stream' });
    triggerDownload(blob, `${snapshot.title}_aviutl.exo`);
    log.success('exportExo', {
      title: snapshot.title,
      cues: snapshot.cues.length,
      exoFont: exoFont.resolvedName,
      usedFallback: exoFont.usedFallback
    });
    if (exoFont.usedFallback) {
      const fallbackLabel = t(getFontOption(snapshot.fontKey).labelKey);
      ui.showNotice(t('notice.exoSavedWithFallback', { font: fallbackLabel }));
    } else {
      ui.showNotice(t('notice.exoSaved'));
    }
  });

  el.btnExportBgPng.addEventListener('click', () => {
    if (fsm.isLocked()) return;
    const snapshot = createRenderSnapshot(state);
    exportBackgroundBandPng(snapshot, {
      onDone: () => ui.showNotice(t('notice.bgPngSaved')),
      onError: () => ui.showNotice(t('notice.bgPngFailed'), { isError: true })
    });
  });
}

async function boot() {
  log.enter('boot');
  const candidates = resolveLocaleCandidates(window.location.search, navigator.languages || [navigator.language]);
  const bundle = await loadLocaleBundle(candidates);
  t = bundle.t;
  applyI18nToDocument(document, bundle.locale, t);

  bindEvents();
  ui.setupTocObserver(document);

  if (el.btnOpenLocalFonts) {
    el.btnOpenLocalFonts.hidden = !isLocalFontAccessSupported(window);
  }

  el.audioStatusText.textContent = t('preview.audioNone');
  state.lrcText = t('sample.lrc');
  el.lrcInput.value = state.lrcText;

  ui.syncLifecycleState(fsm.getState());
  ui.syncSliders(state);
  ui.syncSpecAndToggles(state);
  audioSource.setVolume(state.volume, state.isMuted);
  ui.syncAudioVolume(state.volume, state.isMuted);
  ui.syncPlayIcon(fsm.isPlaying());
  rebuildFromLrc();
  seekTo(8.5);

  log.success('boot', { locale: bundle.locale, cues: state.cues.length });
  initBudouX({
    onLoaded: () => renderPreview()
  });
}

boot().catch((err) => {
  log.failure('boot', err);
  if (el.noticeBar) {
    ui.showNotice(t('notice.bootFailed'), { isError: true });
  }
});
