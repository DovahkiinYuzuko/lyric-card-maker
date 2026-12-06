import { formatSrtTime } from './lrc-parser.js';
import { resolveExoFontBytes, computeTextPlacement, wrapTextLines } from './layout-engine.js';
import { drawFadeBand } from './canvas-renderer.js';
import { createLogger } from './logger.js';

const defaultLogger = createLogger('subtitle-exporter');

const CP932 = Object.freeze({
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
});

function resolveWrappedCueText(text, snapshot, measureCtx) {
  const raw = String(text || '');
  if (!measureCtx || !snapshot) return raw;
  const { maxTextW } = computeTextPlacement(snapshot);
  return wrapTextLines(measureCtx, raw, maxTextW).join('\n');
}

export function buildSrt(cues, { snapshot, measureCtx } = {}) {
  return cues
    .map((c, idx) => {
      const wrappedText = resolveWrappedCueText(c.text, snapshot, measureCtx).replace(/\r?\n/g, '\r\n');
      return `${idx + 1}\r\n${formatSrtTime(c.start)} --> ${formatSrtTime(c.end)}\r\n${wrappedText}\r\n`;
    })
    .join('\r\n');
}

export function encodeAviUtlTextHex(str) {
  const normalized = String(str || '').replace(/\r?\n/g, '\r\n');
  let hex = '';
  let maxChars = Math.min(normalized.length, 1024);
  if (maxChars === 1024 && normalized.length > 1024) {
    const lastCode = normalized.charCodeAt(1023);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      maxChars = 1023;
    }
  }
  for (let i = 0; i < maxChars; i++) {
    const code = normalized.charCodeAt(i);
    hex += (code & 0xff).toString(16).padStart(2, '0') + ((code >> 8) & 0xff).toString(16).padStart(2, '0');
  }
  return hex.padEnd(4096, '0');
}

export function buildExoBytes(snapshot, { measureCtx } = {}) {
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
  const exoFont = resolveExoFontBytes(snapshot.fontKey, snapshot.customFont);
  const placement = computeTextPlacement(snapshot);
  const posX = placement.exoPosX;
  const posY = placement.exoPosY;
  const exoAlign = placement.exoAlign;

  // Precompute non-overlapping layer=1 frame ranges before emitting [exedit]
  const plannedCues = [];
  let prevEndFrame = 0;
  for (let i = 0; i < snapshot.cues.length; i++) {
    const c = snapshot.cues[i];
    const startFrame = Math.max(prevEndFrame + 1, Math.round(c.start * fps) + 1);
    const endFrame = Math.max(startFrame, Math.round(c.end * fps));
    plannedCues.push({ cue: c, startFrame, endFrame });
    prevEndFrame = endFrame;
  }

  const totalFrames = Math.max(1, Math.ceil(snapshot.totalDuration * fps), prevEndFrame);

  pushAscii(`[exedit]\r\nwidth=${snapshot.width}\r\nheight=${snapshot.height}\r\nrate=${fps}\r\nscale=1\r\nlength=${totalFrames}\r\naudio_rate=44100\r\naudio_ch=2\r\n`);

  plannedCues.forEach(({ cue: c, startFrame, endFrame }, idx) => {
    const wrappedText = resolveWrappedCueText(c.text, snapshot, measureCtx);
    pushAscii(`[${idx}]\r\nstart=${startFrame}\r\nend=${endFrame}\r\nlayer=1\r\noverlay=1\r\ncamera=0\r\n`);

    pushAscii(`[${idx}.0]\r\n_name=`);
    pushBytes(CP932.textName);
    pushCrlf();
    pushKv(CP932.size, String(snapshot.fontSize));
    pushKv(CP932.speed, '0.0');
    pushKv(CP932.perChar, '0');
    pushKv(CP932.onMove, '0');
    pushKv(CP932.autoScroll, '0');
    pushAscii(`B=0\r\nI=0\r\ntype=0\r\nautoadjust=0\r\nsoft=1\r\nmonospace=0\r\nalign=${exoAlign}\r\nspacing_x=0\r\nspacing_y=0\r\nprecision=1\r\ncolor=ffffff\r\ncolor2=000000\r\nfont=`);
    pushBytes(exoFont.bytes);
    pushCrlf();
    pushAscii(`text=${encodeAviUtlTextHex(wrappedText)}\r\n`);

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

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportBackgroundBandPng(snapshot, { onDone, onError, logger = defaultLogger } = {}) {
  logger.enter('exportBackgroundBandPng', {
    width: snapshot.width,
    height: snapshot.height,
    position: snapshot.position
  });
  const off = document.createElement('canvas');
  off.width = snapshot.width;
  off.height = snapshot.height;
  const octx = off.getContext('2d');
  if (!octx) {
    const err = new Error('2D canvas context unavailable for PNG export');
    logger.failure('exportBackgroundBandPng', err);
    if (typeof onError === 'function') onError(err);
    return;
  }
  drawFadeBand(octx, snapshot.width, snapshot.height, snapshot);
  off.toBlob((blob) => {
    if (!blob) {
      const err = new Error('canvas.toBlob returned null');
      logger.failure('exportBackgroundBandPng', err);
      if (typeof onError === 'function') onError(err);
      return;
    }
    const filename = `fade_band_${snapshot.position}_${snapshot.width}x${snapshot.height}.png`;
    triggerDownload(blob, filename);
    logger.success('exportBackgroundBandPng', { filename, size: blob.size });
    if (typeof onDone === 'function') onDone();
  }, 'image/png');
}
