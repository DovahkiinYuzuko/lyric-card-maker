import { renderLyricCardToContext } from './canvas-renderer.js';
import { buildLayoutBlocks, computeTextPlacement } from './layout-engine.js';
import { APP_STATES } from './state-machine.js';
import { createLogger } from './logger.js';

export const MEDIABUNNY_URL = 'https://cdn.jsdelivr.net/npm/mediabunny@1.66.5/dist/bundles/mediabunny.min.mjs';
const VP9_SHOW_EXISTING_FRAME_SLOT0 = new Uint8Array([0x88]);
const VP9_CODEC_STRING = 'vp09.00.41.08';
const defaultLogger = createLogger('video-exporter');

let mediabunnyPromise = null;

function loadMediabunny(logger) {
  if (!mediabunnyPromise) {
    mediabunnyPromise = import(MEDIABUNNY_URL).catch((err) => {
      mediabunnyPromise = null;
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
    bandOnly: Boolean(snapshot.bandOnly || snapshot.resolutionKey === 'band-only'),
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

async function runParallelWorkerExport({
  snapshotWithBlocks,
  bgType,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  logger,
  mediabunnyLoader
}) {
  const framePlan = buildExportFramePlan(
    snapshotWithBlocks.cues,
    snapshotWithBlocks.scrollMs,
    snapshotWithBlocks.totalDuration,
    30
  );
  const dynamicIndices = [];
  for (let i = 0; i < framePlan.length; i++) {
    if (framePlan[i].needsRedraw) dynamicIndices.push(i);
  }
  if (dynamicIndices.length < 24) {
    return 'fallback';
  }

  const hwCores = (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency))
    ? navigator.hardwareConcurrency
    : 4;
  const workerCount = Math.min(4, Math.max(2, Math.floor(hwCores / 2)));

  // Split dynamicIndices into balanced contiguous GOP segments
  const segments = [];
  const baseSize = Math.floor(dynamicIndices.length / workerCount);
  let remainder = dynamicIndices.length % workerCount;
  let offset = 0;
  for (let w = 0; w < workerCount; w++) {
    const count = baseSize + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder--;
    if (count > 0) {
      segments.push(dynamicIndices.slice(offset, offset + count));
      offset += count;
    }
  }
  if (segments.length < 2) {
    return 'fallback';
  }

  const totalStart = performance.now();
  const isTransparent = bgType === 'transparent';
  let aborted = false;
  const workers = [];
  const segmentDoneCounts = new Array(segments.length).fill(0);

  const terminateAll = () => {
    for (const w of workers) {
      try { w.terminate(); } catch (_e) { /* ignore */ }
    }
    workers.length = 0;
  };

  onCancelReady(() => {
    if (aborted) return;
    aborted = true;
    if (fsm.canTransition(APP_STATES.CANCELLING)) {
      fsm.transition(APP_STATES.CANCELLING, 'user canceled parallel worker export');
    }
    for (const w of workers) {
      try { w.postMessage({ type: 'cancel' }); } catch (_e) { /* ignore */ }
    }
  });

  logger.enter('exportVideoParallelWorkers', {
    bgType,
    workers: segments.length,
    totalFrames: framePlan.length,
    dynamicFrames: dynamicIndices.length
  });

  try {
    // Load MediaBunny in parallel while workers encode
    const mbPromise = typeof mediabunnyLoader === 'function'
      ? mediabunnyLoader()
      : loadMediabunny(logger);

    const segmentPromises = segments.map((indices, segmentIndex) => new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
      } catch (err) {
        reject(err);
        return;
      }
      workers.push(worker);

      worker.onmessage = (ev) => {
        const msg = ev && ev.data ? ev.data : null;
        if (!msg) return;
        if (msg.type === 'segment-progress') {
          segmentDoneCounts[segmentIndex] = msg.done;
          const totalDone = segmentDoneCounts.reduce((a, b) => a + b, 0);
          const pct = Math.min(90, (totalDone / dynamicIndices.length) * 90);
          const estTime = (totalDone / dynamicIndices.length) * snapshotWithBlocks.totalDuration;
          if (!aborted) {
            onProgress({
              mode: 'offline',
              pct,
              current: estTime,
              total: snapshotWithBlocks.totalDuration
            });
          }
          return;
        }
        if (msg.type === 'segment-complete') {
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          resolve(msg);
          return;
        }
        if (msg.type === 'segment-canceled') {
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          resolve({ canceled: true });
          return;
        }
        if (msg.type === 'segment-error') {
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          reject(new Error(msg.reason || 'Segment encode failed'));
        }
      };

      worker.onerror = (err) => {
        try { worker.terminate(); } catch (_e) { /* ignore */ }
        reject(new Error(err && err.message ? err.message : 'Parallel worker error'));
      };

      worker.postMessage({
        type: 'encode-segment',
        segmentIndex,
        indices,
        framePlan,
        snapshot: snapshotWithBlocks,
        bgType
      });
    }));

    const [mb, segmentResults] = await Promise.all([mbPromise, Promise.all(segmentPromises)]);
    terminateAll();

    if (aborted || segmentResults.some((r) => r && r.canceled)) {
      onCancelReady(null);
      fsm.resetToIdle('parallel worker export canceled');
      logger.info('Parallel worker export canceled by user');
      onCanceled();
      return 'done';
    }

    if (!mb || !mb.Output || !mb.BufferTarget || !mb.WebMOutputFormat || !mb.EncodedVideoPacketSource || !mb.EncodedPacket) {
      onCancelReady(null);
      return 'fallback';
    }

    const finStart = performance.now();
    const encodedByFrame = new Map();
    let decoderConfig = null;
    let sumRenderMs = 0;
    let sumEncodeMs = 0;

    for (const seg of segmentResults) {
      if (!decoderConfig && seg.decoderConfig) decoderConfig = seg.decoderConfig;
      if (seg.metrics) {
        sumRenderMs += seg.metrics.renderMs || 0;
        sumEncodeMs += seg.metrics.encodeMs || 0;
      }
      for (const item of seg.results) {
        encodedByFrame.set(item.frameIndex, item);
      }
    }

    const target = new mb.BufferTarget();
    const output = new mb.Output({
      format: new mb.WebMOutputFormat(),
      target
    });
    const packetSource = new mb.EncodedVideoPacketSource('vp9');
    output.addVideoTrack(packetSource);
    await output.start();

    const finalDecoderConfig = decoderConfig || {
      codec: VP9_CODEC_STRING,
      codedWidth: snapshotWithBlocks.width,
      codedHeight: snapshotWithBlocks.height
    };

    for (let i = 0; i < framePlan.length; i++) {
      if (aborted) {
        try { packetSource.close(); } catch (_e) { /* ignore */ }
        onCancelReady(null);
        fsm.resetToIdle('parallel worker export canceled during mux');
        onCanceled();
        return 'done';
      }
      const item = framePlan[i];
      const meta = i === 0 ? { decoderConfig: finalDecoderConfig } : undefined;
      if (item.needsRedraw) {
        const rec = encodedByFrame.get(i);
        const sideData = isTransparent ? { alpha: rec.alphaBytes } : undefined;
        const packet = new mb.EncodedPacket(
          rec.rgbBytes,
          rec.type,
          item.time,
          item.duration,
          undefined,
          undefined,
          sideData
        );
        await packetSource.add(packet, meta);
      } else {
        const sideData = isTransparent ? { alpha: VP9_SHOW_EXISTING_FRAME_SLOT0 } : undefined;
        const packet = new mb.EncodedPacket(
          VP9_SHOW_EXISTING_FRAME_SLOT0,
          'delta',
          item.time,
          item.duration,
          undefined,
          undefined,
          sideData
        );
        await packetSource.add(packet, meta);
      }
    }

    packetSource.close();
    await output.finalize();
    const finalizeMs = performance.now() - finStart;
    const totalMs = performance.now() - totalStart;

    if (aborted) {
      onCancelReady(null);
      fsm.resetToIdle('parallel worker export canceled after finalize');
      logger.info('Parallel worker export canceled after finalize');
      onCanceled();
      return 'done';
    }

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      onCancelReady(null);
      return 'fallback';
    }

    onProgress({
      mode: 'offline',
      pct: 100,
      current: snapshotWithBlocks.totalDuration,
      total: snapshotWithBlocks.totalDuration
    });

    const blob = new Blob([buffer], { type: 'video/webm' });
    const suffix = isTransparent ? 'alpha' : 'black';
    const filename = `${snapshotWithBlocks.title}_${suffix}.webm`;
    const metrics = {
      engine: `webcodecs-parallel-gop-x${segments.length}`,
      bgType,
      codec: 'vp9',
      latencyMode: 'realtime',
      hardwareAcceleration: 'no-preference',
      workers: segments.length,
      totalFrames: framePlan.length,
      renderedFrames: dynamicIndices.length,
      reusedFrames: framePlan.length - dynamicIndices.length,
      renderMs: Number(sumRenderMs.toFixed(2)),
      encodeMs: Number(sumEncodeMs.toFixed(2)),
      finalizeMs: Number(finalizeMs.toFixed(2)),
      totalMs: Number(totalMs.toFixed(2)),
      byteLength: buffer.byteLength
    };
    onCancelReady(null);
    fsm.resetToIdle('parallel worker export completed');
    logger.success('exportVideoParallelWorkers', { filename, ...metrics });
    onComplete({ blob, filename, metrics });
    return 'done';
  } catch (err) {
    terminateAll();
    onCancelReady(null);
    if (aborted) {
      fsm.resetToIdle('parallel worker export canceled during error');
      onCanceled();
      return 'done';
    }
    logger.warn('Parallel GOP worker export failed; falling back to single worker', {
      reason: err instanceof Error ? err.message : String(err)
    });
    return 'fallback';
  }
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
  let sourceClosed = false;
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
          sourceClosed = true;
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
    sourceClosed = true;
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

    onCancelReady(null);
    logger.warn('Offline export produced empty buffer; falling back to MediaRecorder');
    return 'fallback';
  } catch (err) {
    if (source && !sourceClosed) {
      try {
        source.close();
        sourceClosed = true;
      } catch (_closeErr) {
        // Ignore close error during fallback
      }
    }
    onCancelReady(null);
    if (aborted) {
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

  let stream = null;
  let recorder;
  const stopStreamTracks = () => {
    if (!stream) return;
    try {
      stream.getTracks().forEach((track) => track.stop());
    } catch (_e) {
      // Ignore track stop errors
    }
    stream = null;
  };

  try {
    stream = offCanvas.captureStream(30);
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6000000 })
      : new MediaRecorder(stream);
  } catch (err) {
    stopStreamTracks();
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
    stopStreamTracks();
    onCancelReady(null);
    fsm.resetToIdle('MediaRecorder error');
    logger.failure('exportVideoRealtimeFallback', err, { mimeType });
    onError('exportFailed', err);
  };

  recorder.onstop = () => {
    if (recRafId !== null) cancelAnimationFrame(recRafId);
    stopStreamTracks();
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
      stopStreamTracks();
      onCancelReady(null);
      fsm.resetToIdle('realtime export already inactive');
      onCanceled();
    }
  });

  const firstStart = performance.now();
  renderLyricCardToContext(octx, snapshot.width, snapshot.height, 0, bgType, snapshot);
  renderMs += performance.now() - firstStart;
  renderedFrames++;
  try {
    recorder.start(250);
  } catch (err) {
    stopStreamTracks();
    onCancelReady(null);
    fsm.resetToIdle('MediaRecorder start failed');
    logger.failure('exportVideoRealtimeFallback', err, { mimeType });
    onError('startFailed', err);
    return;
  }

  const step = (now) => {
    if (aborted || failed) return;
    const elapsed = (now - startWall) / 1000;
    const clamped = Math.max(0, Math.min(elapsed, totalDur));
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
    if (canUseWorker && typeof workerFactory !== 'function' && typeof VideoFrame === 'function') {
      const parallelOutcome = await runParallelWorkerExport({
        snapshotWithBlocks,
        bgType,
        fsm,
        onProgress,
        onCancelReady,
        onComplete,
        onCanceled,
        logger,
        mediabunnyLoader
      });
      if (parallelOutcome !== 'fallback') return;
    }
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
