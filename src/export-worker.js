import { renderLyricCardToContext, clearRendererCaches } from './canvas-renderer.js';
import { loadCustomFontFromBuffer, loadLocalFontByName } from './font-loader.js';
import {
  MEDIABUNNY_URL,
  buildExportFramePlan,
  resolveExportEncoderOptions,
  startOfflineOutputWithFallback
} from './video-exporter.js';

// VP9 Profile 0 uncompressed header:
// frame_marker(10) + profile_low(0) + profile_high(0) + show_existing_frame(1) + frame_to_show_map_idx(000) = 0b10001000 = 0x88
const VP9_SHOW_EXISTING_FRAME_SLOT0 = new Uint8Array([0x88]);
const VP9_CODEC_STRING = 'vp09.00.41.08';

let aborted = false;
let mediabunnyPromise = null;
const loadedWorkerFontFamilies = new Set();

async function ensureWorkerCustomFont(customFont) {
  if (!customFont || !customFont.family) {
    return;
  }
  if (loadedWorkerFontFamilies.has(customFont.family)) {
    return;
  }
  if (customFont.buffer instanceof ArrayBuffer) {
    try {
      await loadCustomFontFromBuffer({
        buffer: customFont.buffer,
        family: customFont.family
      });
      loadedWorkerFontFamilies.add(customFont.family);
      return;
    } catch (_err) {
      // Fall through to local() fallback if available
    }
  }
  if (Array.isArray(customFont.localNames) && customFont.localNames.length > 0 && customFont.family.startsWith('lcm-custom-font-')) {
    try {
      const handle = await loadLocalFontByName({
        family: customFont.family,
        localNames: customFont.localNames
      });
      if (handle) {
        loadedWorkerFontFamilies.add(customFont.family);
      }
    } catch (_err) {
      // Fall back to system/preset font stack
    }
  }
}

function loadMediabunnyInWorker(url) {
  if (!mediabunnyPromise) {
    mediabunnyPromise = import(url || MEDIABUNNY_URL);
  }
  return mediabunnyPromise;
}

function estimateTargetBitrate(width, height, isAlphaPlane = false) {
  const pixels = Math.max(1, width * height);
  const scale = pixels / (1920 * 1080);
  const base = isAlphaPlane ? 1_200_000 : 2_800_000;
  return Math.max(400_000, Math.round(base * scale));
}

function extractAlphaToOpaqueGrayscale(alphaCtx, srcCanvas, width, height) {
  alphaCtx.save();
  alphaCtx.globalCompositeOperation = 'copy';
  alphaCtx.drawImage(srcCanvas, 0, 0);
  alphaCtx.globalCompositeOperation = 'source-in';
  alphaCtx.fillStyle = '#ffffff';
  alphaCtx.fillRect(0, 0, width, height);
  alphaCtx.globalCompositeOperation = 'destination-over';
  alphaCtx.fillStyle = '#000000';
  alphaCtx.fillRect(0, 0, width, height);
  alphaCtx.restore();
}

function waitForEncoderQueueRoom(encoder, maxQueue = 6) {
  if (!encoder || encoder.encodeQueueSize <= maxQueue) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    let timerId = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if ('ondequeue' in encoder) {
        encoder.ondequeue = null;
      }
      resolve();
    };

    const check = () => {
      if (settled) return;
      if (aborted || encoder.state === 'closed' || encoder.encodeQueueSize <= maxQueue) {
        finish();
      } else {
        timerId = setTimeout(check, 2);
      }
    };

    if ('ondequeue' in encoder) {
      encoder.ondequeue = () => {
        if (aborted || encoder.state === 'closed' || encoder.encodeQueueSize <= maxQueue) {
          finish();
        }
      };
      timerId = setTimeout(check, 8);
    } else {
      timerId = setTimeout(check, 2);
    }
  });
}

async function runFastShowExistingExport({ mb, offCanvas, octx, snapshot, bgType, framePlan, totalStart }) {
  const isTransparent = bgType === 'transparent';
  const width = snapshot.width;
  const height = snapshot.height;

  const target = new mb.BufferTarget();
  const output = new mb.Output({
    format: new mb.WebMOutputFormat(),
    target
  });
  const packetSource = new mb.EncodedVideoPacketSource('vp9');
  output.addVideoTrack(packetSource);
  await output.start();

  const rgbChunks = [];
  const alphaChunks = [];
  let encoderError = null;
  let rgbDecoderConfig = null;
  let rgbEncoder = null;
  let alphaCanvas = null;
  let alphaCtx = null;
  let alphaEncoder = null;

  let renderMs = 0;
  let encodeMs = 0;
  let renderedFrames = 0;
  let reusedFrames = 0;
  const encodedFrameIndices = [];
  let lastKeyFrameTime = -Infinity;
  let lastProgressAt = performance.now();

  try {
    rgbEncoder = new VideoEncoder({
      output(chunk, meta) {
        if (!rgbDecoderConfig && meta && meta.decoderConfig) {
          rgbDecoderConfig = meta.decoderConfig;
        }
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        rgbChunks.push({
          bytes,
          type: chunk.type,
          timestampUs: chunk.timestamp,
          durationUs: chunk.duration || 0
        });
      },
      error(err) {
        encoderError = err;
      }
    });

    rgbEncoder.configure({
      codec: VP9_CODEC_STRING,
      width,
      height,
      bitrate: estimateTargetBitrate(width, height, false),
      framerate: 30,
      latencyMode: 'realtime',
      hardwareAcceleration: 'no-preference'
    });

    if (isTransparent) {
      alphaCanvas = new OffscreenCanvas(width, height);
      alphaCtx = alphaCanvas.getContext('2d', { alpha: true });
      if (!alphaCtx) {
        throw new Error('Alpha OffscreenCanvas context unavailable');
      }
      alphaEncoder = new VideoEncoder({
        output(chunk) {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          alphaChunks.push({
            bytes,
            type: chunk.type,
            timestampUs: chunk.timestamp,
            durationUs: chunk.duration || 0
          });
        },
        error(err) {
          encoderError = err;
        }
      });
      alphaEncoder.configure({
        codec: VP9_CODEC_STRING,
        width,
        height,
        bitrate: estimateTargetBitrate(width, height, true),
        framerate: 30,
        latencyMode: 'realtime',
        hardwareAcceleration: 'no-preference'
      });
    }

    for (let i = 0; i < framePlan.length; i++) {
      if (aborted || encoderError) break;

      const item = framePlan[i];
      if (!item.needsRedraw) {
        reusedFrames++;
        continue;
      }

      const rStart = performance.now();
      renderLyricCardToContext(octx, width, height, item.time, bgType, snapshot);
      if (isTransparent) {
        extractAlphaToOpaqueGrayscale(alphaCtx, offCanvas, width, height);
      }
      renderMs += performance.now() - rStart;
      renderedFrames++;
      encodedFrameIndices.push(i);

      const nextIsStatic = (i + 1 < framePlan.length) && !framePlan[i + 1].needsRedraw;
      const needPeriodicKey = (item.time - lastKeyFrameTime) >= 2.0;
      const keyFrame = (i === 0) || nextIsStatic || needPeriodicKey;
      if (keyFrame) {
        lastKeyFrameTime = item.time;
      }

      const eStart = performance.now();
      await waitForEncoderQueueRoom(rgbEncoder, 6);
      if (alphaEncoder) {
        await waitForEncoderQueueRoom(alphaEncoder, 6);
      }
      if (aborted || encoderError) break;

      const tsUs = Math.round(item.time * 1e6);
      const durUs = Math.round(item.duration * 1e6);

      const rgbFrame = new VideoFrame(offCanvas, { timestamp: tsUs, duration: durUs });
      try {
        rgbEncoder.encode(rgbFrame, { keyFrame });
      } finally {
        rgbFrame.close();
      }

      if (alphaEncoder) {
        const alphaFrame = new VideoFrame(alphaCanvas, { timestamp: tsUs, duration: durUs });
        try {
          alphaEncoder.encode(alphaFrame, { keyFrame });
        } finally {
          alphaFrame.close();
        }
      }
      encodeMs += performance.now() - eStart;

      const now = performance.now();
      if (i === framePlan.length - 1 || (now - lastProgressAt) >= 80) {
        lastProgressAt = now;
        const pct = ((i + 1) / framePlan.length) * 85;
        self.postMessage({
          type: 'progress',
          pct,
          current: item.time,
          total: snapshot.totalDuration
        });
      }
    }

    if (aborted) {
      try { rgbEncoder.close(); } catch (_e) { /* ignore */ }
      if (alphaEncoder) { try { alphaEncoder.close(); } catch (_e) { /* ignore */ } }
      try { packetSource.close(); } catch (_e) { /* ignore */ }
      self.postMessage({
        type: 'canceled',
        metrics: {
          engine: 'webcodecs-worker-sef',
          totalFrames: framePlan.length,
          renderedFrames,
          reusedFrames,
          totalMs: Number((performance.now() - totalStart).toFixed(2))
        }
      });
      return true;
    }

    if (encoderError) throw encoderError;

    const flushStart = performance.now();
    await rgbEncoder.flush();
    if (alphaEncoder) {
      await alphaEncoder.flush();
    }
    encodeMs += performance.now() - flushStart;

    rgbEncoder.close();
    if (alphaEncoder) alphaEncoder.close();

    if (encoderError) throw encoderError;
    if (rgbChunks.length !== encodedFrameIndices.length) {
      throw new Error(`RGB chunk count mismatch: ${rgbChunks.length} vs ${encodedFrameIndices.length}`);
    }
    if (isTransparent && alphaChunks.length !== encodedFrameIndices.length) {
      throw new Error(`Alpha chunk count mismatch: ${alphaChunks.length} vs ${encodedFrameIndices.length}`);
    }

    const finStart = performance.now();
    const decoderConfig = rgbDecoderConfig || {
      codec: VP9_CODEC_STRING,
      codedWidth: width,
      codedHeight: height
    };

    let chunkCursor = 0;
    for (let i = 0; i < framePlan.length; i++) {
      if (aborted) {
        try { packetSource.close(); } catch (_e) { /* ignore */ }
        self.postMessage({
          type: 'canceled',
          metrics: {
            engine: 'webcodecs-worker-sef',
            totalFrames: framePlan.length,
            renderedFrames,
            reusedFrames,
            totalMs: Number((performance.now() - totalStart).toFixed(2))
          }
        });
        return true;
      }

      const item = framePlan[i];
      const meta = i === 0 ? { decoderConfig } : undefined;
      if (item.needsRedraw) {
        const rgb = rgbChunks[chunkCursor];
        const sideData = isTransparent ? { alpha: alphaChunks[chunkCursor].bytes } : undefined;
        chunkCursor++;
        const packet = new mb.EncodedPacket(
          rgb.bytes,
          rgb.type,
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

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Fast show_existing_frame export produced empty buffer');
    }

    self.postMessage({
      type: 'progress',
      pct: 100,
      current: snapshot.totalDuration,
      total: snapshot.totalDuration
    });

    const suffix = isTransparent ? 'alpha' : 'black';
    const filename = `${snapshot.title}_${suffix}.webm`;
    const metrics = {
      engine: 'webcodecs-worker-sef',
      bgType,
      codec: 'vp9',
      latencyMode: 'realtime',
      hardwareAcceleration: 'no-preference',
      totalFrames: framePlan.length,
      renderedFrames,
      reusedFrames,
      renderMs: Number(renderMs.toFixed(2)),
      avgRenderMs: renderedFrames > 0 ? Number((renderMs / renderedFrames).toFixed(3)) : 0,
      encodeMs: Number(encodeMs.toFixed(2)),
      avgEncodeMs: renderedFrames > 0 ? Number((encodeMs / renderedFrames).toFixed(3)) : 0,
      finalizeMs: Number(finalizeMs.toFixed(2)),
      totalMs: Number(totalMs.toFixed(2)),
      byteLength: buffer.byteLength
    };

    self.postMessage(
      {
        type: 'complete',
        buffer,
        filename,
        metrics
      },
      [buffer]
    );
    return true;
  } catch (err) {
    if (rgbEncoder) {
      try { if (rgbEncoder.state !== 'closed') rgbEncoder.close(); } catch (_e) { /* ignore */ }
    }
    if (alphaEncoder) {
      try { if (alphaEncoder.state !== 'closed') alphaEncoder.close(); } catch (_e) { /* ignore */ }
    }
    try { packetSource.close(); } catch (_e) { /* ignore */ }
    throw err;
  }
}

async function runEncodePngSegment({ segmentIndex, slots, snapshot }) {
  aborted = false;
  const segStart = performance.now();

  if (typeof OffscreenCanvas !== 'function') {
    self.postMessage({
      type: 'png-segment-error',
      segmentIndex,
      reason: 'OffscreenCanvas unavailable in worker'
    });
    return;
  }

  const width = snapshot.width;
  const height = snapshot.height;
  const offCanvas = new OffscreenCanvas(width, height);
  const octx = offCanvas.getContext('2d', { alpha: true });
  if (!octx || typeof offCanvas.convertToBlob !== 'function') {
    self.postMessage({
      type: 'png-segment-error',
      segmentIndex,
      reason: 'OffscreenCanvas 2D context or convertToBlob unavailable in worker'
    });
    return;
  }

  let renderMs = 0;
  let encodeMs = 0;
  const results = [];
  const transferables = [];
  let lastProgressAt = performance.now();

  try {
    await ensureWorkerCustomFont(snapshot.customFont);

    for (let k = 0; k < slots.length; k++) {
      if (aborted) {
        self.postMessage({ type: 'png-segment-canceled', segmentIndex });
        return;
      }

      const slot = slots[k];
      const rStart = performance.now();
      octx.clearRect(0, 0, width, height);
      renderLyricCardToContext(octx, width, height, slot.time, 'transparent', snapshot);
      renderMs += performance.now() - rStart;

      const eStart = performance.now();
      const blob = await offCanvas.convertToBlob({ type: 'image/png' });
      if (!blob) {
        throw new Error('OffscreenCanvas.convertToBlob(image/png) returned null');
      }
      const buffer = await blob.arrayBuffer();
      encodeMs += performance.now() - eStart;

      results.push({ slotIndex: slot.slotIndex, buffer });
      transferables.push(buffer);

      const now = performance.now();
      if (k === slots.length - 1 || (now - lastProgressAt) >= 60) {
        lastProgressAt = now;
        self.postMessage({
          type: 'png-segment-progress',
          segmentIndex,
          done: k + 1,
          total: slots.length
        });
      }
    }

    if (aborted) {
      self.postMessage({ type: 'png-segment-canceled', segmentIndex });
      return;
    }

    self.postMessage(
      {
        type: 'png-segment-complete',
        segmentIndex,
        results,
        metrics: {
          renderMs: Number(renderMs.toFixed(2)),
          encodeMs: Number(encodeMs.toFixed(2)),
          totalMs: Number((performance.now() - segStart).toFixed(2))
        }
      },
      transferables
    );
  } catch (err) {
    if (aborted) {
      self.postMessage({ type: 'png-segment-canceled', segmentIndex });
      return;
    }
    self.postMessage({
      type: 'png-segment-error',
      segmentIndex,
      reason: err instanceof Error ? err.message : String(err)
    });
  } finally {
    clearRendererCaches();
  }
}

async function runWorkerOfflineExport({ snapshot, bgType, format = 'webm', mediabunnyUrl }) {
  aborted = false;
  const totalStart = performance.now();
  const isMp4 = format === 'mp4';
  const isTransparent = !isMp4 && bgType === 'transparent';
  const framePlan = buildExportFramePlan(snapshot.cues, snapshot.scrollMs, snapshot.totalDuration, 30);

  if (typeof OffscreenCanvas !== 'function' || typeof VideoEncoder === 'undefined') {
    self.postMessage({
      type: 'error',
      reason: 'OffscreenCanvas or VideoEncoder unavailable in worker',
      fallback: true
    });
    return;
  }

  const offCanvas = new OffscreenCanvas(snapshot.width, snapshot.height);
  const octx = offCanvas.getContext('2d', { alpha: isTransparent });
  if (!octx) {
    self.postMessage({
      type: 'error',
      reason: '2D OffscreenCanvas context unavailable in worker',
      fallback: true
    });
    return;
  }

  let source = null;
  let usedOptions = null;
  let renderMs = 0;
  let encodeMs = 0;
  let renderedFrames = 0;
  let reusedFrames = 0;

  try {
    await ensureWorkerCustomFont(snapshot.customFont);
    const mb = await loadMediabunnyInWorker(mediabunnyUrl);
    const hasFormatCtor = isMp4 ? Boolean(mb && mb.Mp4OutputFormat) : Boolean(mb && mb.WebMOutputFormat);
    if (!mb || !mb.Output || !mb.BufferTarget || !hasFormatCtor || !mb.CanvasSource) {
      self.postMessage({
        type: 'error',
        reason: `mediabunny ${format} exports unavailable in worker`,
        fallback: true
      });
      return;
    }

    // Fast path: VP9 show_existing_frame (WebM only; never used for H.264/MP4)
    if (!isMp4 && mb.EncodedVideoPacketSource && mb.EncodedPacket && typeof VideoFrame === 'function') {
      try {
        const handled = await runFastShowExistingExport({
          mb,
          offCanvas,
          octx,
          snapshot,
          bgType,
          framePlan,
          totalStart
        });
        if (handled) return;
      } catch (_fastErr) {
        if (aborted) throw _fastErr;
        // Fall through to standard CanvasSource worker path
      }
    }

    const encoderOpts = resolveExportEncoderOptions(mb, {
      isTransparent,
      codec: isMp4 ? 'avc' : 'vp9'
    });
    const started = await startOfflineOutputWithFallback(mb, offCanvas, encoderOpts, null, format);
    const { target, output } = started;
    source = started.source;
    usedOptions = started.usedOptions;

    let lastProgressAt = performance.now();
    for (let i = 0; i < framePlan.length; i++) {
      if (aborted) {
        try {
          source.close();
        } catch (_ignore) {
          // Ignore close error on cancel
        }
        self.postMessage({
          type: 'canceled',
          metrics: {
            engine: 'webcodecs-worker',
            frameIndex: i,
            totalFrames: framePlan.length,
            renderedFrames,
            reusedFrames,
            totalMs: Number((performance.now() - totalStart).toFixed(2))
          }
        });
        return;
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

      const now = performance.now();
      if (i === framePlan.length - 1 || i % 15 === 0 || (now - lastProgressAt) >= 100) {
        lastProgressAt = now;
        const pct = ((i + 1) / framePlan.length) * 100;
        self.postMessage({
          type: 'progress',
          pct,
          current: item.time,
          total: snapshot.totalDuration
        });
      }
    }

    const finStart = performance.now();
    source.close();
    await output.finalize();
    const finalizeMs = performance.now() - finStart;
    const totalMs = performance.now() - totalStart;

    if (aborted) {
      self.postMessage({
        type: 'canceled',
        metrics: {
          engine: 'webcodecs-worker',
          totalFrames: framePlan.length,
          renderedFrames,
          reusedFrames,
          totalMs: Number(totalMs.toFixed(2))
        }
      });
      return;
    }

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      self.postMessage({
        type: 'error',
        reason: 'Worker export produced empty buffer',
        fallback: true
      });
      return;
    }

    const suffix = isTransparent ? 'alpha' : 'black';
    const ext = isMp4 ? 'mp4' : 'webm';
    const mimeType = isMp4 ? 'video/mp4' : 'video/webm';
    const filename = `${snapshot.title}_${suffix}.${ext}`;
    const metrics = {
      engine: isMp4 ? 'webcodecs-worker-mp4' : 'webcodecs-worker',
      bgType,
      format,
      codec: usedOptions ? usedOptions.codec : null,
      latencyMode: usedOptions ? (usedOptions.latencyMode || 'default') : null,
      hardwareAcceleration: usedOptions ? (usedOptions.hardwareAcceleration || 'default') : null,
      totalFrames: framePlan.length,
      renderedFrames,
      reusedFrames,
      renderMs: Number(renderMs.toFixed(2)),
      avgRenderMs: renderedFrames > 0 ? Number((renderMs / renderedFrames).toFixed(3)) : 0,
      encodeMs: Number(encodeMs.toFixed(2)),
      avgEncodeMs: framePlan.length > 0 ? Number((encodeMs / framePlan.length).toFixed(3)) : 0,
      finalizeMs: Number(finalizeMs.toFixed(2)),
      totalMs: Number(totalMs.toFixed(2)),
      byteLength: buffer.byteLength
    };

    self.postMessage(
      {
        type: 'complete',
        buffer,
        filename,
        mimeType,
        metrics
      },
      [buffer]
    );
  } catch (err) {
    if (aborted) {
      self.postMessage({
        type: 'canceled',
        metrics: {
          engine: 'webcodecs-worker',
          totalFrames: framePlan.length,
          renderedFrames,
          reusedFrames,
          totalMs: Number((performance.now() - totalStart).toFixed(2))
        }
      });
      return;
    }
    self.postMessage({
      type: 'error',
      reason: err instanceof Error ? err.message : String(err),
      fallback: true
    });
  } finally {
    clearRendererCaches();
  }
}

async function runEncodeSegment({ segmentIndex, indices, framePlan, snapshot, bgType }) {
  aborted = false;
  const segStart = performance.now();
  await ensureWorkerCustomFont(snapshot.customFont);
  const isTransparent = bgType === 'transparent';
  const width = snapshot.width;
  const height = snapshot.height;

  if (typeof OffscreenCanvas !== 'function' || typeof VideoEncoder === 'undefined' || typeof VideoFrame !== 'function') {
    self.postMessage({ type: 'segment-error', segmentIndex, reason: 'WebCodecs/OffscreenCanvas unavailable' });
    return;
  }

  const offCanvas = new OffscreenCanvas(width, height);
  const octx = offCanvas.getContext('2d', { alpha: isTransparent });
  if (!octx) {
    self.postMessage({ type: 'segment-error', segmentIndex, reason: '2D context unavailable' });
    return;
  }

  const rgbChunks = [];
  const alphaChunks = [];
  let encoderError = null;
  let rgbDecoderConfig = null;
  let rgbEncoder = null;
  let alphaCanvas = null;
  let alphaCtx = null;
  let alphaEncoder = null;

  let renderMs = 0;
  let encodeMs = 0;
  let lastKeyFrameTime = -Infinity;

  try {
    rgbEncoder = new VideoEncoder({
      output(chunk, meta) {
        if (!rgbDecoderConfig && meta && meta.decoderConfig) {
          rgbDecoderConfig = meta.decoderConfig;
        }
        const bytes = new Uint8Array(chunk.byteLength);
        chunk.copyTo(bytes);
        rgbChunks.push({ bytes, type: chunk.type });
      },
      error(err) {
        encoderError = err;
      }
    });

    rgbEncoder.configure({
      codec: VP9_CODEC_STRING,
      width,
      height,
      bitrate: estimateTargetBitrate(width, height, false),
      framerate: 30,
      latencyMode: 'realtime',
      hardwareAcceleration: 'no-preference'
    });

    if (isTransparent) {
      alphaCanvas = new OffscreenCanvas(width, height);
      alphaCtx = alphaCanvas.getContext('2d', { alpha: true });
      if (!alphaCtx) {
        throw new Error('Alpha context unavailable');
      }
      alphaEncoder = new VideoEncoder({
        output(chunk) {
          const bytes = new Uint8Array(chunk.byteLength);
          chunk.copyTo(bytes);
          alphaChunks.push({ bytes, type: chunk.type });
        },
        error(err) {
          encoderError = err;
        }
      });
      alphaEncoder.configure({
        codec: VP9_CODEC_STRING,
        width,
        height,
        bitrate: estimateTargetBitrate(width, height, true),
        framerate: 30,
        latencyMode: 'realtime',
        hardwareAcceleration: 'no-preference'
      });
    }

    for (let k = 0; k < indices.length; k++) {
      if (aborted || encoderError) break;
      const frameIdx = indices[k];
      const item = framePlan[frameIdx];

      const rStart = performance.now();
      renderLyricCardToContext(octx, width, height, item.time, bgType, snapshot);
      if (isTransparent) {
        extractAlphaToOpaqueGrayscale(alphaCtx, offCanvas, width, height);
      }
      renderMs += performance.now() - rStart;

      const nextIsStatic = (frameIdx + 1 < framePlan.length) && !framePlan[frameIdx + 1].needsRedraw;
      const needPeriodicKey = (item.time - lastKeyFrameTime) >= 2.0;
      const keyFrame = (k === 0) || nextIsStatic || needPeriodicKey;
      if (keyFrame) {
        lastKeyFrameTime = item.time;
      }

      const eStart = performance.now();
      await waitForEncoderQueueRoom(rgbEncoder, 6);
      if (alphaEncoder) {
        await waitForEncoderQueueRoom(alphaEncoder, 6);
      }
      if (aborted || encoderError) break;

      const tsUs = Math.round(item.time * 1e6);
      const durUs = Math.round(item.duration * 1e6);

      const rgbFrame = new VideoFrame(offCanvas, { timestamp: tsUs, duration: durUs });
      try {
        rgbEncoder.encode(rgbFrame, { keyFrame });
      } finally {
        rgbFrame.close();
      }

      if (alphaEncoder) {
        const alphaFrame = new VideoFrame(alphaCanvas, { timestamp: tsUs, duration: durUs });
        try {
          alphaEncoder.encode(alphaFrame, { keyFrame });
        } finally {
          alphaFrame.close();
        }
      }
      encodeMs += performance.now() - eStart;

      if (k === indices.length - 1 || k % 4 === 0) {
        self.postMessage({
          type: 'segment-progress',
          segmentIndex,
          done: k + 1,
          total: indices.length
        });
      }
    }

    if (aborted) {
      try { if (rgbEncoder.state !== 'closed') rgbEncoder.close(); } catch (_e) { /* ignore */ }
      if (alphaEncoder) { try { if (alphaEncoder.state !== 'closed') alphaEncoder.close(); } catch (_e) { /* ignore */ } }
      self.postMessage({ type: 'segment-canceled', segmentIndex });
      return;
    }

    if (encoderError) throw encoderError;

    const flushStart = performance.now();
    await rgbEncoder.flush();
    if (alphaEncoder) {
      await alphaEncoder.flush();
    }
    encodeMs += performance.now() - flushStart;
    rgbEncoder.close();
    if (alphaEncoder) alphaEncoder.close();

    if (encoderError) throw encoderError;
    if (rgbChunks.length !== indices.length) {
      throw new Error(`Segment ${segmentIndex} RGB chunk mismatch`);
    }
    if (isTransparent && alphaChunks.length !== indices.length) {
      throw new Error(`Segment ${segmentIndex} Alpha chunk mismatch`);
    }

    const transferables = [];
    const results = new Array(indices.length);
    for (let k = 0; k < indices.length; k++) {
      const rgbBytes = rgbChunks[k].bytes;
      transferables.push(rgbBytes.buffer);
      let alphaBytes = null;
      if (isTransparent) {
        alphaBytes = alphaChunks[k].bytes;
        transferables.push(alphaBytes.buffer);
      }
      results[k] = {
        frameIndex: indices[k],
        type: rgbChunks[k].type,
        rgbBytes,
        alphaBytes
      };
    }

    self.postMessage(
      {
        type: 'segment-complete',
        segmentIndex,
        results,
        decoderConfig: rgbDecoderConfig,
        metrics: {
          renderMs: Number(renderMs.toFixed(2)),
          encodeMs: Number(encodeMs.toFixed(2)),
          totalMs: Number((performance.now() - segStart).toFixed(2))
        }
      },
      transferables
    );
  } catch (err) {
    if (rgbEncoder) { try { if (rgbEncoder.state !== 'closed') rgbEncoder.close(); } catch (_e) { /* ignore */ } }
    if (alphaEncoder) { try { if (alphaEncoder.state !== 'closed') alphaEncoder.close(); } catch (_e) { /* ignore */ } }
    self.postMessage({
      type: 'segment-error',
      segmentIndex,
      reason: err instanceof Error ? err.message : String(err)
    });
  } finally {
    clearRendererCaches();
  }
}

self.onmessage = (ev) => {
  const msg = ev && ev.data ? ev.data : null;
  if (!msg) return;
  if (msg.type === 'cancel') {
    aborted = true;
    return;
  }
  if (msg.type === 'encode-segment') {
    runEncodeSegment(msg).catch((err) => {
      self.postMessage({
        type: 'segment-error',
        segmentIndex: msg.segmentIndex,
        reason: err instanceof Error ? err.message : String(err)
      });
    });
    return;
  }
  if (msg.type === 'encode-png-segment') {
    runEncodePngSegment(msg).catch((err) => {
      self.postMessage({
        type: 'png-segment-error',
        segmentIndex: msg.segmentIndex,
        reason: err instanceof Error ? err.message : String(err)
      });
    });
    return;
  }
  if (msg.type === 'start') {
    runWorkerOfflineExport(msg).catch((err) => {
      self.postMessage({
        type: 'error',
        reason: err instanceof Error ? err.message : String(err),
        fallback: true
      });
    });
  }
};
