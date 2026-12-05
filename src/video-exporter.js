import { renderLyricCardToContext } from './canvas-renderer.js';
import { buildLayoutBlocks, computeTextPlacement } from './layout-engine.js';
import { APP_STATES } from './state-machine.js';
import { createLogger } from './logger.js';

export const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/bundles/mediabunny.min.mjs';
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

export function buildExportFramePlan(cues, scrollMs, totalDur, fps = 30) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const step = 1 / safeFps;
  const scrollSec = Math.max(0.05, scrollMs / 1000);
  const safeDur = Math.max(0, Number.isFinite(totalDur) ? totalDur : 0);
  if (safeDur <= 0) return [];

  const totalFrames = Math.max(1, Math.ceil((safeDur - 1e-6) * safeFps));
  const safeCues = Array.isArray(cues) ? cues : [];

  const isDynamicAt = (t) => {
    for (let i = 0; i < safeCues.length; i++) {
      const c = safeCues[i];
      if (t >= c.start - 0.0005 && t < c.start + scrollSec + step) {
        return true;
      }
      if (Number.isFinite(c.end) && t >= c.end - 0.0005 && t < c.end + scrollSec + step) {
        return true;
      }
    }
    return false;
  };

  const plan = [];
  let prevWasDynamic = false;
  for (let i = 0; i < totalFrames; i++) {
    const time = i * step;
    const remaining = safeDur - time;
    if (remaining <= 1e-6) break;
    const duration = Math.min(step, remaining);
    const dynamic = isDynamicAt(time);
    const needsRedraw = i === 0 || dynamic || prevWasDynamic;
    plan.push({ time, duration, needsRedraw });
    prevWasDynamic = dynamic;
  }
  return plan;
}

export function resolveExportEncoderOptions(mb, { isTransparent, codec = 'vp9' }) {
  const quality = (mb && mb.QUALITY_MEDIUM) ? mb.QUALITY_MEDIUM : (mb ? mb.QUALITY_HIGH : undefined);
  const options = {
    codec,
    quality,
    alpha: isTransparent ? 'keep' : 'discard',
    keyFrameInterval: 2,
    latencyMode: 'realtime'
  };
  if (!isTransparent) {
    options.hardwareAcceleration = 'no-preference';
  }
  return options;
}

export async function startOfflineOutputWithFallback(mb, canvas, baseOptions, logger) {
  const attempts = [baseOptions];
  if (baseOptions.hardwareAcceleration) {
    const withoutHw = { ...baseOptions };
    delete withoutHw.hardwareAcceleration;
    attempts.push(withoutHw);
  }
  if (baseOptions.latencyMode) {
    const minimal = { ...baseOptions };
    delete minimal.hardwareAcceleration;
    delete minimal.latencyMode;
    attempts.push(minimal);
  }

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    const opts = attempts[i];
    const target = new mb.BufferTarget();
    const output = new mb.Output({
      format: new mb.WebMOutputFormat(),
      target
    });
    let source = null;
    try {
      source = new mb.CanvasSource(canvas, opts);
      output.addVideoTrack(source);
      await output.start();
      if (i > 0 && logger && typeof logger.warn === 'function') {
        logger.warn('Offline encoder fell back to reduced options after start failure', { usedOptions: opts });
      }
      return { target, output, source, usedOptions: opts };
    } catch (err) {
      lastErr = err;
      if (source && typeof source.close === 'function') {
        try {
          source.close();
        } catch (_ignore) {
          // Ignore close errors on failed start
        }
      }
    }
  }
  throw lastErr || new Error('Failed to start offline WebM output');
}

function buildMetricsSummary({
  engine,
  bgType,
  usedOptions,
  totalFrames,
  renderedFrames,
  reusedFrames,
  renderMs,
  encodeMs,
  finalizeMs,
  totalMs,
  byteLength
}) {
  return {
    engine,
    bgType,
    codec: usedOptions ? usedOptions.codec : null,
    latencyMode: usedOptions ? (usedOptions.latencyMode || 'default') : null,
    hardwareAcceleration: usedOptions ? (usedOptions.hardwareAcceleration || 'default') : null,
    totalFrames,
    renderedFrames,
    reusedFrames,
    renderMs: Number(renderMs.toFixed(2)),
    avgRenderMs: renderedFrames > 0 ? Number((renderMs / renderedFrames).toFixed(3)) : 0,
    encodeMs: Number(encodeMs.toFixed(2)),
    avgEncodeMs: totalFrames > 0 ? Number((encodeMs / totalFrames).toFixed(3)) : 0,
    finalizeMs: Number(finalizeMs.toFixed(2)),
    totalMs: Number(totalMs.toFixed(2)),
    byteLength: byteLength || 0
  };
}

function precomputeBlocksForSnapshot(octx, snapshot) {
  if (!octx || !snapshot || !Array.isArray(snapshot.cues) || snapshot.cues.length === 0) {
    return [];
  }
  const placement = computeTextPlacement({
    width: snapshot.width,
    height: snapshot.height,
    bandWidthPct: snapshot.bandWidthPct,
    position: snapshot.position,
    textAlign: snapshot.textAlign,
    marginX: snapshot.marginX,
    focusYPct: snapshot.focusYPct
  });
  const blocks = buildLayoutBlocks(octx, snapshot, placement);
  return blocks.map((b) => ({
    index: b.index,
    lines: [...b.lines],
    topY: b.topY,
    centerY: b.centerY,
    height: b.height
  }));
}

function runWorkerExport({
  workerFactory,
  snapshotWithBlocks,
  bgType,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  logger
}) {
  return new Promise((resolve) => {
    let worker;
    try {
      worker = typeof workerFactory === 'function'
        ? workerFactory()
        : new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
    } catch (err) {
      logger.warn('Failed to spawn export worker; falling back to main-thread WebCodecs', {
        reason: err instanceof Error ? err.message : String(err)
      });
      resolve('fallback');
      return;
    }

    let settled = false;
    let aborted = false;

    const cleanup = () => {
      onCancelReady(null);
      try {
        worker.terminate();
      } catch (_ignore) {
        // Ignore termination errors
      }
    };

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    onCancelReady(() => {
      if (aborted || settled) return;
      aborted = true;
      if (fsm.canTransition(APP_STATES.CANCELLING)) {
        fsm.transition(APP_STATES.CANCELLING, 'user canceled worker export');
      }
      try {
        worker.postMessage({ type: 'cancel' });
      } catch (_ignore) {
        fsm.resetToIdle('worker export canceled (postMessage failed)');
        onCanceled();
        finish('done');
      }
    });

    logger.enter('exportVideoWorker', {
      bgType,
      width: snapshotWithBlocks.width,
      height: snapshotWithBlocks.height,
      totalDuration: snapshotWithBlocks.totalDuration
    });

    worker.onmessage = (ev) => {
      const msg = ev && ev.data ? ev.data : null;
      if (!msg) return;

      if (msg.type === 'progress') {
        if (!aborted) {
          onProgress({
            mode: 'offline',
            pct: msg.pct,
            current: msg.current,
            total: msg.total
          });
        }
        return;
      }

      if (msg.type === 'complete') {
        if (aborted) {
          fsm.resetToIdle('worker export canceled after complete');
          logger.info('Worker export canceled after complete', msg.metrics || {});
          onCanceled();
          finish('done');
          return;
        }
        const buffer = msg.buffer;
        if (buffer && buffer.byteLength > 0) {
          const blob = new Blob([buffer], { type: 'video/webm' });
          fsm.resetToIdle('worker export completed');
          logger.success('exportVideoWorker', {
            filename: msg.filename,
            ...(msg.metrics || {})
          });
          onComplete({ blob, filename: msg.filename, metrics: msg.metrics });
          finish('done');
          return;
        }
        logger.warn('Worker export produced empty buffer; falling back to main-thread WebCodecs');
        finish('fallback');
        return;
      }

      if (msg.type === 'canceled') {
        fsm.resetToIdle('worker export canceled');
        logger.info('Worker export canceled by user', msg.metrics || {});
        onCanceled();
        finish('done');
        return;
      }

      if (msg.type === 'error') {
        if (aborted) {
          fsm.resetToIdle('worker export canceled during error');
          onCanceled();
          finish('done');
          return;
        }
        logger.warn('Worker export reported error; falling back to main-thread WebCodecs', {
          reason: msg.reason
        });
        finish('fallback');
      }
    };

    worker.onerror = (err) => {
      if (aborted) {
        fsm.resetToIdle('worker export canceled during worker error');
        onCanceled();
        finish('done');
        return;
      }
      logger.warn('Export worker threw runtime error; falling back to main-thread WebCodecs', {
        reason: err && err.message ? err.message : String(err)
      });
      finish('fallback');
    };

    worker.postMessage({
      type: 'start',
      snapshot: snapshotWithBlocks,
      bgType,
      mediabunnyUrl: MEDIABUNNY_URL
    });
  });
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
  const framePlan = buildExportFramePlan(snapshot.cues, snapshot.scrollMs, snapshot.totalDuration, 30);
  const totalStart = performance.now();
  let renderMs = 0;
  let encodeMs = 0;
  let renderedFrames = 0;
  let reusedFrames = 0;

  logger.enter('exportVideoOffline', {
    engine: 'webcodecs-main',
    bgType,
    width: snapshot.width,
    height: snapshot.height,
    frames: framePlan.length,
    totalDuration: snapshot.totalDuration
  });

  let source = null;
  let usedOptions = null;
  try {
    const encoderOpts = resolveExportEncoderOptions(mb, { isTransparent });
    const started = await startOfflineOutputWithFallback(mb, offCanvas, encoderOpts, logger);
    const { target, output } = started;
    source = started.source;
    usedOptions = started.usedOptions;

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
        logger.info('Offline export canceled by user', { frameIndex: i, engine: 'webcodecs-main' });
        onCanceled();
        return 'done';
      }

      const item = framePlan[i];
      if (item.needsRedraw) {
        const rStart = performance.now();
        renderLyricCardToContext(octx, snapshot.width, snapshot.height, item.time, bgType, snapshot);
        renderMs += performance.now() - rStart;
        renderedFrames++;
      } else {
        reusedFrames++;
      }

      const eStart = performance.now();
      await source.add(item.time, item.duration);
      encodeMs += performance.now() - eStart;

      if (i % 10 === 0 || i === framePlan.length - 1) {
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

    const finStart = performance.now();
    source.close();
    await output.finalize();
    const finalizeMs = performance.now() - finStart;
    const totalMs = performance.now() - totalStart;

    if (aborted) {
      onCancelReady(null);
      fsm.resetToIdle('offline export canceled after finalize');
      logger.info('Offline export canceled after finalize', { engine: 'webcodecs-main' });
      onCanceled();
      return 'done';
    }

    const buffer = target.buffer;
    if (buffer && buffer.byteLength > 0) {
      const blob = new Blob([buffer], { type: 'video/webm' });
      const suffix = isTransparent ? 'alpha' : 'black';
      const filename = `${snapshot.title}_${suffix}.webm`;
      const metrics = buildMetricsSummary({
        engine: 'webcodecs-main',
        bgType,
        usedOptions,
        totalFrames: framePlan.length,
        renderedFrames,
        reusedFrames,
        renderMs,
        encodeMs,
        finalizeMs,
        totalMs,
        byteLength: buffer.byteLength
      });
      onCancelReady(null);
      fsm.resetToIdle('offline export completed');
      logger.success('exportVideoOffline', { filename, ...metrics });
      onComplete({ blob, filename, metrics });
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
    logger.failure('exportVideoOffline', err, { bgType, engine: 'webcodecs-main' });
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
    engine: 'mediarecorder-realtime',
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
  let renderedFrames = 0;
  let renderMs = 0;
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
      const totalMs = performance.now() - startWall;
      const metrics = {
        engine: 'mediarecorder-realtime',
        bgType,
        mimeType: mimeType || 'video/webm',
        renderedFrames,
        renderMs: Number(renderMs.toFixed(2)),
        avgRenderMs: renderedFrames > 0 ? Number((renderMs / renderedFrames).toFixed(3)) : 0,
        totalMs: Number(totalMs.toFixed(2)),
        byteLength: blob.size
      };
      logger.success('exportVideoRealtimeFallback', { filename, ...metrics });
      onComplete({ blob, filename, metrics });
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

  const firstStart = performance.now();
  renderLyricCardToContext(octx, snapshot.width, snapshot.height, 0, bgType, snapshot);
  renderMs += performance.now() - firstStart;
  renderedFrames++;
  recorder.start(250);

  const step = (now) => {
    if (aborted || failed) return;
    const elapsed = (now - startWall) / 1000;
    const clamped = Math.min(elapsed, totalDur);
    const rStart = performance.now();
    renderLyricCardToContext(octx, snapshot.width, snapshot.height, clamped, bgType, snapshot);
    renderMs += performance.now() - rStart;
    renderedFrames++;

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
  logger = defaultLogger,
  workerFactory,
  mediabunnyLoader,
  canvasFactory
}) {
  const createCanvas = typeof canvasFactory === 'function'
    ? canvasFactory
    : (w, h) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        return c;
      };

  const offCanvas = createCanvas(snapshot.width, snapshot.height);
  const octx = offCanvas.getContext('2d', { alpha: bgType === 'transparent' });
  if (!octx) {
    const err = new Error('2D canvas context unavailable for video export');
    fsm.resetToIdle('canvas context unavailable');
    logger.failure('exportVideo', err);
    onError('startFailed', err);
    return;
  }

  const precomputedBlocks = precomputeBlocksForSnapshot(octx, snapshot);
  const snapshotWithBlocks = {
    ...snapshot,
    precomputedBlocks
  };

  if (typeof VideoEncoder !== 'undefined') {
    fsm.transition(APP_STATES.EXPORTING_OFFLINE, `start offline export (${bgType})`);

    const canUseWorker = typeof OffscreenCanvas === 'function' && (
      typeof workerFactory === 'function' || typeof Worker === 'function'
    );
    if (canUseWorker) {
      const workerOutcome = await runWorkerExport({
        workerFactory,
        snapshotWithBlocks,
        bgType,
        fsm,
        onProgress,
        onCancelReady,
        onComplete,
        onCanceled,
        logger
      });
      if (workerOutcome !== 'fallback') return;
    }

    const mb = typeof mediabunnyLoader === 'function'
      ? await mediabunnyLoader()
      : await loadMediabunny(logger);
    if (mb && mb.Output && mb.BufferTarget && mb.WebMOutputFormat && mb.CanvasSource) {
      const outcome = await runOfflineExport({
        mb,
        offCanvas,
        octx,
        snapshot: snapshotWithBlocks,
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
    snapshot: snapshotWithBlocks,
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
