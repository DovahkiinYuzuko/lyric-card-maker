import { renderLyricCardToContext } from './canvas-renderer.js';
import { APP_STATES } from './state-machine.js';
import { createLogger } from './logger.js';

const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/modules/src/index.js';
const defaultLogger = createLogger('video-exporter');

let mediabunnyPromise = null;

function loadMediabunny(logger) {
  if (!mediabunnyPromise) {
    mediabunnyPromise = import(MEDIABUNNY_URL).catch((err) => {
      logger.warn('mediabunny import failed; falling back to MediaRecorder', {
        reason: err instanceof Error ? err.message : String(err)
      });
      return null;
    });
  }
  return mediabunnyPromise;
}

export function buildExportFramePlan(cues, scrollMs, totalDur) {
  const fps = 30;
  const step = 1 / fps;
  const scrollSec = Math.max(0.05, scrollMs / 1000);
  const holdChunk = 0.5;

  const plan = [];
  let t = 0;
  while (t < totalDur - 0.001) {
    let inTransition = false;
    let nextTransitionStart = totalDur;
    for (let i = 0; i < cues.length; i++) {
      const cStart = cues[i].start;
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

async function runOfflineExport({
  mb,
  offCanvas,
  octx,
  snapshot,
  bgType,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  logger
}) {
  let aborted = false;
  onCancelReady(() => {
    if (aborted) return;
    aborted = true;
    if (fsm.canTransition(APP_STATES.CANCELLING)) {
      fsm.transition(APP_STATES.CANCELLING, 'user canceled offline export');
    }
  });

  const isTransparent = bgType === 'transparent';
  const framePlan = buildExportFramePlan(snapshot.cues, snapshot.scrollMs, snapshot.totalDuration);
  logger.enter('exportVideoOffline', {
    bgType,
    width: snapshot.width,
    height: snapshot.height,
    frames: framePlan.length,
    totalDuration: snapshot.totalDuration
  });

  let source = null;
  try {
    const target = new mb.BufferTarget();
    const output = new mb.Output({
      format: new mb.WebMOutputFormat(),
      target
    });

    source = new mb.CanvasSource(offCanvas, {
      codec: 'vp9',
      quality: mb.QUALITY_HIGH,
      alpha: isTransparent ? 'keep' : 'discard',
      keyFrameInterval: 2
    });
    output.addVideoTrack(source);
    await output.start();

    for (let i = 0; i < framePlan.length; i++) {
      if (aborted) {
        try {
          source.close();
        } catch (closeErr) {
          logger.warn('Failed to close CanvasSource during cancel', {
            reason: closeErr instanceof Error ? closeErr.message : String(closeErr)
          });
        }
        onCancelReady(null);
        fsm.resetToIdle('offline export canceled');
        logger.info('Offline export canceled by user', { frameIndex: i });
        onCanceled();
        return 'done';
      }

      const item = framePlan[i];
      renderLyricCardToContext(octx, snapshot.width, snapshot.height, item.time, bgType, snapshot);
      await source.add(item.time, item.duration);

      if (i % 4 === 0 || i === framePlan.length - 1) {
        const pct = ((i + 1) / framePlan.length) * 100;
        onProgress({
          mode: 'offline',
          pct,
          current: item.time,
          total: snapshot.totalDuration
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    source.close();
    await output.finalize();

    if (aborted) {
      onCancelReady(null);
      fsm.resetToIdle('offline export canceled after finalize');
      logger.info('Offline export canceled after finalize');
      onCanceled();
      return 'done';
    }

    const buffer = target.buffer;
    if (buffer && buffer.byteLength > 0) {
      const blob = new Blob([buffer], { type: 'video/webm' });
      const suffix = isTransparent ? 'alpha' : 'black';
      const filename = `${snapshot.title}_${suffix}.webm`;
      onCancelReady(null);
      fsm.resetToIdle('offline export completed');
      logger.success('exportVideoOffline', { filename, byteLength: buffer.byteLength });
      onComplete({ blob, filename });
      return 'done';
    }

    logger.warn('Offline export produced empty buffer; falling back to MediaRecorder');
    return 'fallback';
  } catch (err) {
    if (aborted) {
      onCancelReady(null);
      fsm.resetToIdle('offline export canceled during error');
      logger.info('Offline export canceled during error', {
        reason: err instanceof Error ? err.message : String(err)
      });
      onCanceled();
      return 'done';
    }
    logger.failure('exportVideoOffline', err, { bgType });
    return 'fallback';
  }
}

function runRealtimeFallback({
  offCanvas,
  octx,
  snapshot,
  bgType,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  onError,
  logger
}) {
  logger.enter('exportVideoRealtimeFallback', {
    bgType,
    width: snapshot.width,
    height: snapshot.height,
    totalDuration: snapshot.totalDuration
  });

  if (typeof MediaRecorder === 'undefined') {
    const err = new Error('MediaRecorder is unavailable in this browser');
    onCancelReady(null);
    fsm.resetToIdle('MediaRecorder unsupported');
    logger.failure('exportVideoRealtimeFallback', err);
    onError('unsupported', err);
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
  } catch (err) {
    onCancelReady(null);
    fsm.resetToIdle('MediaRecorder initialization failed');
    logger.failure('exportVideoRealtimeFallback', err, { mimeType });
    onError('startFailed', err);
    return;
  }

  const chunks = [];
  let aborted = false;
  let failed = false;
  let recRafId = null;
  const startWall = performance.now();
  const totalDur = snapshot.totalDuration;

  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  recorder.onerror = (ev) => {
    failed = true;
    const err = ev && ev.error ? ev.error : new Error('MediaRecorder error');
    if (recRafId !== null) cancelAnimationFrame(recRafId);
    onCancelReady(null);
    fsm.resetToIdle('MediaRecorder error');
    logger.failure('exportVideoRealtimeFallback', err, { mimeType });
    onError('exportFailed', err);
  };

  recorder.onstop = () => {
    if (recRafId !== null) cancelAnimationFrame(recRafId);
    onCancelReady(null);
    fsm.resetToIdle(aborted ? 'realtime export canceled' : 'realtime export stopped');
    if (failed) return;

    if (!aborted && chunks.length > 0) {
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
      const suffix = bgType === 'transparent' ? 'alpha' : 'black';
      const filename = `${snapshot.title}_${suffix}.webm`;
      logger.success('exportVideoRealtimeFallback', { filename, size: blob.size, mimeType });
      onComplete({ blob, filename });
    } else if (aborted) {
      logger.info('Realtime export canceled by user');
      onCanceled();
    } else {
      const err = new Error('MediaRecorder produced no data chunks');
      logger.failure('exportVideoRealtimeFallback', err);
      onError('exportFailed', err);
    }
  };

  onCancelReady(() => {
    if (aborted) return;
    aborted = true;
    if (fsm.canTransition(APP_STATES.CANCELLING)) {
      fsm.transition(APP_STATES.CANCELLING, 'user canceled realtime export');
    }
    if (recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      onCancelReady(null);
      fsm.resetToIdle('realtime export already inactive');
      onCanceled();
    }
  });

  renderLyricCardToContext(octx, snapshot.width, snapshot.height, 0, bgType, snapshot);
  recorder.start(250);

  const step = (now) => {
    if (aborted || failed) return;
    const elapsed = (now - startWall) / 1000;
    const clamped = Math.min(elapsed, totalDur);
    renderLyricCardToContext(octx, snapshot.width, snapshot.height, clamped, bgType, snapshot);

    const pct = totalDur > 0 ? Math.min(100, (clamped / totalDur) * 100) : 100;
    onProgress({
      mode: 'realtime',
      pct,
      current: clamped,
      total: totalDur
    });

    if (elapsed >= totalDur) {
      if (recorder.state !== 'inactive') recorder.stop();
      return;
    }
    recRafId = requestAnimationFrame(step);
  };
  recRafId = requestAnimationFrame(step);
}

export async function exportVideo({
  snapshot,
  bgType,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  onError,
  logger = defaultLogger
}) {
  const offCanvas = document.createElement('canvas');
  offCanvas.width = snapshot.width;
  offCanvas.height = snapshot.height;
  const octx = offCanvas.getContext('2d');
  if (!octx) {
    const err = new Error('2D canvas context unavailable for video export');
    fsm.resetToIdle('canvas context unavailable');
    logger.failure('exportVideo', err);
    onError('startFailed', err);
    return;
  }

  if (typeof VideoEncoder !== 'undefined') {
    fsm.transition(APP_STATES.EXPORTING_OFFLINE, `start offline export (${bgType})`);
    const mb = await loadMediabunny(logger);
    if (mb && mb.Output && mb.BufferTarget && mb.WebMOutputFormat && mb.CanvasSource) {
      const outcome = await runOfflineExport({
        mb,
        offCanvas,
        octx,
        snapshot,
        bgType,
        fsm,
        onProgress,
        onCancelReady,
        onComplete,
        onCanceled,
        logger
      });
      if (outcome !== 'fallback') return;
    }
    if (fsm.canTransition(APP_STATES.EXPORTING_REALTIME)) {
      fsm.transition(APP_STATES.EXPORTING_REALTIME, 'fallback to realtime export');
    }
  } else {
    fsm.transition(APP_STATES.EXPORTING_REALTIME, `start realtime export (${bgType})`);
  }

  runRealtimeFallback({
    offCanvas,
    octx,
    snapshot,
    bgType,
    fsm,
    onProgress,
    onCancelReady,
    onComplete,
    onCanceled,
    onError,
    logger
  });
}
