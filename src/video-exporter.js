import { renderLyricCardToContext } from './canvas-renderer.js';
import { buildLayoutBlocks, computeTextPlacement } from './layout-engine.js';
import { APP_STATES } from './state-machine.js';
import { createLogger } from './logger.js';
import {
  buildMovSampleSchedule,
  buildPngMovParts
} from './mov-muxer.js';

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

export async function startOfflineOutputWithFallback(mb, canvas, baseOptions, logger, format = 'webm') {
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

  const isMp4 = format === 'mp4';
  const FormatCtor = isMp4 ? mb.Mp4OutputFormat : mb.WebMOutputFormat;
  if (typeof FormatCtor !== 'function') {
    throw new Error(`Unsupported offline output format: ${format}`);
  }

  let lastErr = null;
  for (let i = 0; i < attempts.length; i++) {
    const opts = attempts[i];
    const target = new mb.BufferTarget();
    const output = new mb.Output({
      format: new FormatCtor(),
      target
    });
    let source = null;
    try {
      source = new mb.CanvasSource(canvas, opts);
      output.addVideoTrack(source);
      await output.start();
      if (i > 0 && logger && typeof logger.warn === 'function') {
        logger.warn('Offline encoder fell back to reduced options after start failure', { format, usedOptions: opts });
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
  throw lastErr || new Error(`Failed to start offline ${format.toUpperCase()} output`);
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
    baseWidth: snapshot.baseWidth,
    bandWidthPct: snapshot.bandWidthPct,
    bandFadePct: snapshot.bandFadePct,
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

function encodeCanvasToPngBlob(canvas, customEncoder) {
  if (typeof customEncoder === 'function') {
    return customEncoder(canvas);
  }
  if (typeof canvas.convertToBlob === 'function') {
    return canvas.convertToBlob({ type: 'image/png' });
  }
  if (typeof canvas.toBlob === 'function') {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('canvas.toBlob(image/png) returned null'));
        },
        'image/png'
      );
    });
  }
  return Promise.reject(new Error('Canvas PNG encoding API is unavailable'));
}

async function runParallelMovWorkerExport({
  workerFactory,
  snapshotWithBlocks,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  logger
}) {
  const framePlan = buildExportFramePlan(
    snapshotWithBlocks.cues,
    snapshotWithBlocks.scrollMs,
    snapshotWithBlocks.totalDuration,
    30
  );
  const schedule = buildMovSampleSchedule(framePlan, 30);
  if (schedule.uniqueIndices.length === 0) {
    return 'fallback';
  }

  const hwCores = (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency))
    ? navigator.hardwareConcurrency
    : 4;
  const maxWorkers = typeof workerFactory === 'function'
    ? Math.min(4, schedule.uniqueIndices.length)
    : Math.min(6, Math.max(2, Math.floor(hwCores / 2)));
  const workerCount = Math.max(1, Math.min(maxWorkers, schedule.uniqueIndices.length));

  // Distribute unique frame slots round-robin for balanced load across workers
  const buckets = Array.from({ length: workerCount }, () => []);
  for (let slotIndex = 0; slotIndex < schedule.uniqueIndices.length; slotIndex++) {
    const frameIdx = schedule.uniqueIndices[slotIndex];
    buckets[slotIndex % workerCount].push({
      slotIndex,
      time: framePlan[frameIdx].time
    });
  }

  const totalStart = performance.now();
  let aborted = false;
  const workers = [];
  const bucketDoneCounts = new Array(workerCount).fill(0);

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
      fsm.transition(APP_STATES.CANCELLING, 'user canceled parallel mov worker export');
    }
    for (const w of workers) {
      try { w.postMessage({ type: 'cancel' }); } catch (_e) { /* ignore */ }
    }
  });

  logger.enter('exportMovParallelWorkers', {
    workers: workerCount,
    width: snapshotWithBlocks.width,
    height: snapshotWithBlocks.height,
    totalFrames: framePlan.length,
    uniqueFrames: schedule.uniqueIndices.length
  });

  try {
    const segmentPromises = buckets.map((slots, segmentIndex) => new Promise((resolve, reject) => {
      let worker;
      try {
        worker = typeof workerFactory === 'function'
          ? workerFactory()
          : new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' });
      } catch (err) {
        reject(err);
        return;
      }
      workers.push(worker);

      worker.onmessage = (ev) => {
        const msg = ev && ev.data ? ev.data : null;
        if (!msg) return;
        if (msg.type === 'png-segment-progress') {
          bucketDoneCounts[segmentIndex] = msg.done;
          const totalDone = bucketDoneCounts.reduce((a, b) => a + b, 0);
          const pct = Math.min(95, (totalDone / schedule.uniqueIndices.length) * 95);
          const estTime = (totalDone / schedule.uniqueIndices.length) * snapshotWithBlocks.totalDuration;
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
        if (msg.type === 'png-segment-complete') {
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          resolve(msg);
          return;
        }
        if (msg.type === 'png-segment-canceled') {
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          resolve({ canceled: true });
          return;
        }
        if (msg.type === 'png-segment-error') {
          try { worker.terminate(); } catch (_e) { /* ignore */ }
          reject(new Error(msg.reason || 'PNG segment encode failed'));
        }
      };

      worker.onerror = (err) => {
        try { worker.terminate(); } catch (_e) { /* ignore */ }
        reject(new Error(err && err.message ? err.message : 'Parallel MOV worker error'));
      };

      worker.postMessage({
        type: 'encode-png-segment',
        segmentIndex,
        slots,
        snapshot: snapshotWithBlocks
      });
    }));

    const segmentResults = await Promise.all(segmentPromises);
    terminateAll();

    if (aborted || segmentResults.some((r) => r && r.canceled)) {
      onCancelReady(null);
      fsm.resetToIdle('parallel mov worker export canceled');
      logger.info('Parallel MOV worker export canceled by user');
      onCanceled();
      return 'done';
    }

    const finStart = performance.now();
    const uniquePngs = new Array(schedule.uniqueIndices.length);
    let sumRenderMs = 0;
    let sumEncodeMs = 0;

    for (const seg of segmentResults) {
      if (seg.metrics) {
        sumRenderMs += seg.metrics.renderMs || 0;
        sumEncodeMs += seg.metrics.encodeMs || 0;
      }
      for (const item of seg.results) {
        uniquePngs[item.slotIndex] = new Uint8Array(item.buffer);
      }
    }

    for (let i = 0; i < uniquePngs.length; i++) {
      if (!uniquePngs[i]) {
        throw new Error(`Missing encoded PNG frame at slot ${i}`);
      }
    }

    const movParts = buildPngMovParts({
      width: snapshotWithBlocks.width,
      height: snapshotWithBlocks.height,
      uniquePngs,
      samplePngIndices: schedule.samplePngIndices,
      sampleDurations: schedule.sampleDurations,
      timescale: schedule.timescale
    });
    const blob = new Blob(movParts, { type: 'video/quicktime' });
    const finalizeMs = performance.now() - finStart;
    const totalMs = performance.now() - totalStart;

    if (aborted) {
      onCancelReady(null);
      fsm.resetToIdle('parallel mov worker export canceled after finalize');
      onCanceled();
      return 'done';
    }

    onProgress({
      mode: 'offline',
      pct: 100,
      current: snapshotWithBlocks.totalDuration,
      total: snapshotWithBlocks.totalDuration
    });

    const filename = `${snapshotWithBlocks.title}_alpha.mov`;
    const metrics = {
      engine: `png-mov-parallel-x${workerCount}`,
      bgType: 'transparent',
      format: 'mov',
      codec: 'png ',
      workers: workerCount,
      totalFrames: framePlan.length,
      renderedFrames: schedule.uniqueIndices.length,
      reusedFrames: framePlan.length - schedule.uniqueIndices.length,
      renderMs: Number(sumRenderMs.toFixed(2)),
      encodeMs: Number(sumEncodeMs.toFixed(2)),
      finalizeMs: Number(finalizeMs.toFixed(2)),
      totalMs: Number(totalMs.toFixed(2)),
      byteLength: blob.size
    };

    onCancelReady(null);
    fsm.resetToIdle('parallel mov worker export completed');
    logger.success('exportMovParallelWorkers', { filename, ...metrics });
    onComplete({ blob, filename, metrics });
    return 'done';
  } catch (err) {
    terminateAll();
    onCancelReady(null);
    if (aborted) {
      fsm.resetToIdle('parallel mov worker export canceled during error');
      onCanceled();
      return 'done';
    }
    logger.warn('Parallel MOV worker export failed; falling back to main-thread MOV', {
      reason: err instanceof Error ? err.message : String(err)
    });
    return 'fallback';
  }
}

async function runMainMovExport({
  snapshot,
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  onError,
  logger,
  canvasFactory,
  pngEncoder
}) {
  let aborted = false;
  onCancelReady(() => {
    if (aborted) return;
    aborted = true;
    if (fsm.canTransition(APP_STATES.CANCELLING)) {
      fsm.transition(APP_STATES.CANCELLING, 'user canceled main-thread mov export');
    }
  });

  const totalStart = performance.now();
  const framePlan = buildExportFramePlan(snapshot.cues, snapshot.scrollMs, snapshot.totalDuration, 30);
  const schedule = buildMovSampleSchedule(framePlan, 30);

  logger.enter('exportMovMain', {
    width: snapshot.width,
    height: snapshot.height,
    totalFrames: framePlan.length,
    uniqueFrames: schedule.uniqueIndices.length
  });

  if (schedule.uniqueIndices.length === 0) {
    const err = new Error('No frames available for MOV export');
    onCancelReady(null);
    fsm.resetToIdle('empty mov frame plan');
    logger.failure('exportMovMain', err);
    onError('exportFailed', err);
    return;
  }

  const workCanvas = canvasFactory(snapshot.width, snapshot.height);
  const wctx = workCanvas.getContext('2d', { alpha: true });
  if (!wctx) {
    const err = new Error('2D canvas context unavailable for MOV export');
    onCancelReady(null);
    fsm.resetToIdle('mov canvas context unavailable');
    logger.failure('exportMovMain', err);
    onError('startFailed', err);
    return;
  }

  let renderMs = 0;
  let encodeMs = 0;
  const uniquePngs = [];

  try {
    for (let s = 0; s < schedule.uniqueIndices.length; s++) {
      if (aborted) {
        onCancelReady(null);
        fsm.resetToIdle('main-thread mov export canceled');
        logger.info('Main-thread MOV export canceled by user', { slotIndex: s });
        onCanceled();
        return;
      }

      const item = framePlan[schedule.uniqueIndices[s]];
      const rStart = performance.now();
      wctx.clearRect(0, 0, snapshot.width, snapshot.height);
      renderLyricCardToContext(wctx, snapshot.width, snapshot.height, item.time, 'transparent', snapshot);
      renderMs += performance.now() - rStart;

      const eStart = performance.now();
      const blob = await encodeCanvasToPngBlob(workCanvas, pngEncoder);
      if (!blob) {
        throw new Error('Canvas PNG encoder returned null');
      }
      uniquePngs.push(new Uint8Array(await blob.arrayBuffer()));
      encodeMs += performance.now() - eStart;

      if (s % 5 === 0 || s === schedule.uniqueIndices.length - 1) {
        const pct = ((s + 1) / schedule.uniqueIndices.length) * 95;
        onProgress({
          mode: 'offline',
          pct,
          current: item.time,
          total: snapshot.totalDuration
        });
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (aborted) {
      onCancelReady(null);
      fsm.resetToIdle('main-thread mov export canceled before mux');
      onCanceled();
      return;
    }

    const finStart = performance.now();
    const movParts = buildPngMovParts({
      width: snapshot.width,
      height: snapshot.height,
      uniquePngs,
      samplePngIndices: schedule.samplePngIndices,
      sampleDurations: schedule.sampleDurations,
      timescale: schedule.timescale
    });
    const blob = new Blob(movParts, { type: 'video/quicktime' });
    const finalizeMs = performance.now() - finStart;
    const totalMs = performance.now() - totalStart;

    onProgress({
      mode: 'offline',
      pct: 100,
      current: snapshot.totalDuration,
      total: snapshot.totalDuration
    });

    const filename = `${snapshot.title}_alpha.mov`;
    const metrics = {
      engine: 'png-mov-main',
      bgType: 'transparent',
      format: 'mov',
      codec: 'png ',
      totalFrames: framePlan.length,
      renderedFrames: schedule.uniqueIndices.length,
      reusedFrames: framePlan.length - schedule.uniqueIndices.length,
      renderMs: Number(renderMs.toFixed(2)),
      encodeMs: Number(encodeMs.toFixed(2)),
      finalizeMs: Number(finalizeMs.toFixed(2)),
      totalMs: Number(totalMs.toFixed(2)),
      byteLength: blob.size
    };

    onCancelReady(null);
    fsm.resetToIdle('main-thread mov export completed');
    logger.success('exportMovMain', { filename, ...metrics });
    onComplete({ blob, filename, metrics });
  } catch (err) {
    onCancelReady(null);
    if (aborted) {
      fsm.resetToIdle('main-thread mov export canceled during error');
      onCanceled();
      return;
    }
    fsm.resetToIdle('main-thread mov export failed');
    logger.failure('exportMovMain', err);
    onError('exportFailed', err);
  }
}

function runWorkerExport({
  workerFactory,
  snapshotWithBlocks,
  bgType,
  format = 'webm',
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
          const mimeType = msg.mimeType || (format === 'mp4' ? 'video/mp4' : 'video/webm');
          const blob = new Blob([buffer], { type: mimeType });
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
      format,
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
  format = 'webm',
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

  const isMp4 = format === 'mp4';
  const isTransparent = !isMp4 && bgType === 'transparent';
  const framePlan = buildExportFramePlan(snapshot.cues, snapshot.scrollMs, snapshot.totalDuration, 30);
  const totalStart = performance.now();
  let renderMs = 0;
  let encodeMs = 0;
  let renderedFrames = 0;
  let reusedFrames = 0;

  logger.enter('exportVideoOffline', {
    engine: isMp4 ? 'webcodecs-main-mp4' : 'webcodecs-main',
    bgType,
    format,
    width: snapshot.width,
    height: snapshot.height,
    frames: framePlan.length,
    totalDuration: snapshot.totalDuration
  });

  let source = null;
  let sourceClosed = false;
  let usedOptions = null;
  try {
    const encoderOpts = resolveExportEncoderOptions(mb, {
      isTransparent,
      codec: isMp4 ? 'avc' : 'vp9'
    });
    const started = await startOfflineOutputWithFallback(mb, offCanvas, encoderOpts, logger, format);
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
      const ext = isMp4 ? 'mp4' : 'webm';
      const mimeType = isMp4 ? 'video/mp4' : 'video/webm';
      const blob = new Blob([buffer], { type: mimeType });
      const suffix = isTransparent ? 'alpha' : 'black';
      const filename = `${snapshot.title}_${suffix}.${ext}`;
      const metrics = buildMetricsSummary({
        engine: isMp4 ? 'webcodecs-main-mp4' : 'webcodecs-main',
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
  format = 'webm',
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
    format,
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

  const mimeCandidates = format === 'mp4'
    ? ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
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
      const actualMime = mimeType || 'video/webm';
      const isActualMp4 = actualMime.startsWith('video/mp4');
      const blob = new Blob(chunks, { type: actualMime });
      const suffix = bgType === 'transparent' ? 'alpha' : 'black';
      const ext = isActualMp4 ? 'mp4' : 'webm';
      const filename = `${snapshot.title}_${suffix}.${ext}`;
      const fellBackToWebm = format === 'mp4' && !isActualMp4;
      const totalMs = performance.now() - startWall;
      const metrics = {
        engine: 'mediarecorder-realtime',
        bgType,
        format,
        mimeType: actualMime,
        renderedFrames,
        renderMs: Number(renderMs.toFixed(2)),
        avgRenderMs: renderedFrames > 0 ? Number((renderMs / renderedFrames).toFixed(3)) : 0,
        totalMs: Number(totalMs.toFixed(2)),
        byteLength: blob.size
      };
      logger.success('exportVideoRealtimeFallback', { filename, fellBackToWebm, ...metrics });
      onComplete({ blob, filename, metrics, ...(fellBackToWebm ? { fellBackToWebm: true } : {}) });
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
  format = 'webm',
  fsm,
  onProgress,
  onCancelReady,
  onComplete,
  onCanceled,
  onError,
  logger = defaultLogger,
  workerFactory,
  mediabunnyLoader,
  canvasFactory,
  pngEncoder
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

  // Format 1: Transparent QuickTime MOV (PNG-in-MOV, CFR 30fps zero-copy stco reuse, parallel workers)
  if (format === 'mov') {
    fsm.transition(APP_STATES.EXPORTING_OFFLINE, 'start offline mov export');
    const canUseWorker = typeof pngEncoder !== 'function' && typeof OffscreenCanvas === 'function' && (
      typeof workerFactory === 'function' || typeof Worker === 'function'
    );
    if (canUseWorker) {
      const workerOutcome = await runParallelMovWorkerExport({
        workerFactory,
        snapshotWithBlocks,
        fsm,
        onProgress,
        onCancelReady,
        onComplete,
        onCanceled,
        logger
      });
      if (workerOutcome !== 'fallback') return;
    }
    await runMainMovExport({
      snapshot: snapshotWithBlocks,
      fsm,
      onProgress,
      onCancelReady,
      onComplete,
      onCanceled,
      onError,
      logger,
      canvasFactory: createCanvas,
      pngEncoder
    });
    return;
  }

  // Format 2: Black BG MP4 (H.264 via MediaBunny Mp4OutputFormat, automatic fallback to WebM)
  const effectiveComplete = format === 'mp4'
    ? (res) => onComplete(res)
    : onComplete;
  const fallbackWebmComplete = (res) => onComplete({ ...res, fellBackToWebm: true });

  if (typeof VideoEncoder !== 'undefined') {
    fsm.transition(APP_STATES.EXPORTING_OFFLINE, `start offline export (${bgType}, ${format})`);

    const canUseWorker = typeof OffscreenCanvas === 'function' && (
      typeof workerFactory === 'function' || typeof Worker === 'function'
    );

    if (format === 'mp4') {
      if (canUseWorker) {
        const mp4WorkerOutcome = await runWorkerExport({
          workerFactory,
          snapshotWithBlocks,
          bgType: 'black',
          format: 'mp4',
          fsm,
          onProgress,
          onCancelReady,
          onComplete: effectiveComplete,
          onCanceled,
          logger
        });
        if (mp4WorkerOutcome !== 'fallback') return;
      }

      const mb = typeof mediabunnyLoader === 'function'
        ? await mediabunnyLoader()
        : await loadMediabunny(logger);
      if (mb && mb.Output && mb.BufferTarget && mb.Mp4OutputFormat && mb.CanvasSource) {
        const mp4MainOutcome = await runOfflineExport({
          mb,
          offCanvas,
          octx,
          snapshot: snapshotWithBlocks,
          bgType: 'black',
          format: 'mp4',
          fsm,
          onProgress,
          onCancelReady,
          onComplete: effectiveComplete,
          onCanceled,
          logger
        });
        if (mp4MainOutcome !== 'fallback') return;
      }

      // Automatic fallback from MP4 to offline WebM (black)
      logger.warn('MP4 export unavailable or failed; falling back to WebM', { bgType });
      if (mb && mb.Output && mb.BufferTarget && mb.WebMOutputFormat && mb.CanvasSource) {
        const webmFallbackOutcome = await runOfflineExport({
          mb,
          offCanvas,
          octx,
          snapshot: snapshotWithBlocks,
          bgType: 'black',
          format: 'webm',
          fsm,
          onProgress,
          onCancelReady,
          onComplete: fallbackWebmComplete,
          onCanceled,
          logger
        });
        if (webmFallbackOutcome !== 'fallback') return;
      }
    } else {
      // Format 3: WebM (VP9 parallel GOP -> single worker -> main-thread)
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
          format: 'webm',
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
          format: 'webm',
          fsm,
          onProgress,
          onCancelReady,
          onComplete,
          onCanceled,
          logger
        });
        if (outcome !== 'fallback') return;
      }
    }

    if (fsm.canTransition(APP_STATES.EXPORTING_REALTIME)) {
      fsm.transition(APP_STATES.EXPORTING_REALTIME, 'fallback to realtime export');
    }
  } else {
    fsm.transition(APP_STATES.EXPORTING_REALTIME, `start realtime export (${bgType}, ${format})`);
  }

  runRealtimeFallback({
    offCanvas,
    octx,
    snapshot: snapshotWithBlocks,
    bgType,
    format,
    fsm,
    onProgress,
    onCancelReady,
    onComplete,
    onCanceled,
    onError,
    logger
  });
}
