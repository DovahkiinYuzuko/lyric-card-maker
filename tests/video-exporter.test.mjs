import test from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_STYLE } from '../src/layout-engine.js';
import { APP_STATES, createLifecycleFsm } from '../src/state-machine.js';
import {
  buildExportFramePlan,
  resolveExportEncoderOptions,
  exportVideo
} from '../src/video-exporter.js';
import { inspectMovContainer } from '../src/mov-muxer.js';

function createStubCanvasFactory() {
  return (w, h) => ({
    width: w,
    height: h,
    getContext() {
      return {
        globalAlpha: 1,
        font: '',
        fillStyle: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        shadowColor: '',
        shadowBlur: 0,
        shadowOffsetX: 0,
        shadowOffsetY: 0,
        clearRect() {},
        fillRect() {},
        createLinearGradient() {
          return { addColorStop() {} };
        },
        measureText(str) {
          return { width: [...String(str)].length * 20 };
        },
        save() {},
        restore() {},
        translate() {},
        fillText() {}
      };
    }
  });
}

function createFakeMediabunny({ onAdd } = {}) {
  const addedFrames = [];
  const createdConfigs = [];

  class BufferTarget {
    constructor() {
      this.buffer = null;
    }
  }
  class WebMOutputFormat {}
  class CanvasSource {
    constructor(canvas, config) {
      this.canvas = canvas;
      this.config = config;
      this.closed = false;
      createdConfigs.push(config);
    }
    async add(time, duration) {
      addedFrames.push({ time, duration });
      if (typeof onAdd === 'function') {
        await onAdd(addedFrames.length - 1, { time, duration });
      }
    }
    close() {
      this.closed = true;
    }
  }
  class Output {
    constructor({ target }) {
      this.target = target;
    }
    addVideoTrack(source) {
      this.source = source;
    }
    async start() {}
    async finalize() {
      this.target.buffer = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]).buffer;
    }
  }

  return {
    mb: {
      QUALITY_HIGH: 'QUALITY_HIGH',
      QUALITY_MEDIUM: 'QUALITY_MEDIUM',
      BufferTarget,
      WebMOutputFormat,
      CanvasSource,
      Output
    },
    addedFrames,
    createdConfigs
  };
}

test('buildExportFramePlan generates CFR 30fps frames and skips redraws during static holds including post-end fadeout', () => {
  const cues = [
    { id: 1, start: 0.0, end: 2.0, text: 'First line' },
    { id: 2, start: 4.0, end: 6.0, text: 'Second line' }
  ];
  const plan = buildExportFramePlan(cues, 400, 6.0, 30);

  // 6 seconds at 30fps -> 180 frames
  assert.equal(plan.length, 180);
  const totalCovered = plan.reduce((sum, item) => sum + item.duration, 0);
  assert.ok(Math.abs(totalCovered - 6.0) < 0.001);

  // Every interior frame has CFR 1/30 duration
  for (let i = 0; i < plan.length - 1; i++) {
    assert.ok(Math.abs(plan[i].duration - (1 / 30)) < 1e-6);
  }

  // Frame 0 is always drawn
  assert.equal(plan[0].needsRedraw, true);

  // Inside static hold of cue 1 (t = 1.2s -> index 36) should skip redraw
  assert.equal(plan[36].needsRedraw, false);

  // Immediately after cue 1 explicit end (t = 2.1s -> index 63) is fading out, so must redraw
  assert.equal(plan[63].needsRedraw, true);

  // Inside settled instrumental break (t = 3.2s -> index 96) should skip redraw
  assert.equal(plan[96].needsRedraw, false);

  // Cue 2 scroll transition (t = 4.1s -> index 123) must redraw
  assert.equal(plan[123].needsRedraw, true);

  // Most frames should be reused rather than redrawn
  const reusedCount = plan.filter((f) => !f.needsRedraw).length;
  assert.ok(reusedCount > plan.length * 0.5);
});

test('resolveExportEncoderOptions configures realtime VP9 and uses no-preference hardwareAcceleration for opaque black exports', () => {
  const mb = { QUALITY_MEDIUM: 'QUALITY_MEDIUM', QUALITY_HIGH: 'QUALITY_HIGH' };

  const transparentOpts = resolveExportEncoderOptions(mb, { isTransparent: true });
  assert.equal(transparentOpts.codec, 'vp9');
  assert.equal(transparentOpts.alpha, 'keep');
  assert.equal(transparentOpts.latencyMode, 'realtime');
  assert.equal(transparentOpts.hardwareAcceleration, undefined);

  const blackOpts = resolveExportEncoderOptions(mb, { isTransparent: false });
  assert.equal(blackOpts.codec, 'vp9');
  assert.equal(blackOpts.alpha, 'discard');
  assert.equal(blackOpts.latencyMode, 'realtime');
  assert.equal(blackOpts.hardwareAcceleration, 'no-preference');
});

test('exportVideo falls back to main-thread WebCodecs when Worker is unavailable, emits profiling metrics, and supports cancel', async () => {
  const OriginalVideoEncoder = globalThis.VideoEncoder;
  globalThis.VideoEncoder = function FakeVideoEncoder() {};

  try {
    const fsm = createLifecycleFsm(APP_STATES.IDLE);
    const snapshot = {
      ...DEFAULT_STYLE,
      title: 'sample',
      totalDuration: 2.0,
      scrollMs: 300,
      cues: [{ id: 1, start: 0.0, end: 2.0, text: 'Hello world' }]
    };

    const { mb, addedFrames, createdConfigs } = createFakeMediabunny();
    let completed = null;
    const progressEvents = [];
    const logged = [];
    const stubLogger = {
      enter(op, data) { logged.push({ level: 'enter', op, data }); },
      info(msg, data) { logged.push({ level: 'info', msg, data }); },
      warn(msg, data) { logged.push({ level: 'warn', msg, data }); },
      success(op, data) { logged.push({ level: 'success', op, data }); },
      failure(op, err, data) { logged.push({ level: 'failure', op, err, data }); }
    };

    await exportVideo({
      snapshot,
      bgType: 'black',
      fsm,
      onProgress: (ev) => progressEvents.push(ev),
      onCancelReady: () => {},
      onComplete: (res) => { completed = res; },
      onCanceled: () => { throw new Error('Should not cancel'); },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      logger: stubLogger,
      mediabunnyLoader: async () => mb,
      canvasFactory: createStubCanvasFactory()
    });

    assert.ok(completed);
    assert.equal(completed.filename, 'sample_black.webm');
    assert.equal(addedFrames.length, 60);
    assert.equal(createdConfigs[0].latencyMode, 'realtime');
    assert.equal(createdConfigs[0].hardwareAcceleration, 'no-preference');
    assert.equal(completed.metrics.engine, 'webcodecs-main');
    assert.equal(completed.metrics.totalFrames, 60);
    assert.ok(completed.metrics.reusedFrames > 0);
    assert.ok(completed.metrics.renderedFrames < completed.metrics.totalFrames);
    assert.equal(fsm.getState(), APP_STATES.IDLE);
    assert.ok(progressEvents.length > 0);
    assert.ok(logged.some((l) => l.level === 'success' && l.data && l.data.engine === 'webcodecs-main'));

    // Verify immediate cancellation resets FSM to IDLE
    const cancelFsm = createLifecycleFsm(APP_STATES.IDLE);
    let cancelFn = null;
    let canceled = false;
    const { mb: cancelMb } = createFakeMediabunny({
      onAdd(idx) {
        if (idx === 2 && cancelFn) {
          cancelFn();
        }
      }
    });

    await exportVideo({
      snapshot,
      bgType: 'transparent',
      fsm: cancelFsm,
      onProgress: () => {},
      onCancelReady: (fn) => { cancelFn = fn; },
      onComplete: () => { throw new Error('Should not complete after cancel'); },
      onCanceled: () => { canceled = true; },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      logger: stubLogger,
      mediabunnyLoader: async () => cancelMb,
      canvasFactory: createStubCanvasFactory()
    });

    assert.equal(canceled, true);
    assert.equal(cancelFsm.getState(), APP_STATES.IDLE);
  } finally {
    if (OriginalVideoEncoder === undefined) {
      delete globalThis.VideoEncoder;
    } else {
      globalThis.VideoEncoder = OriginalVideoEncoder;
    }
  }
});

test('exportVideo prefers worker pipeline when workerFactory is available and transfers result metrics', async () => {
  const OriginalVideoEncoder = globalThis.VideoEncoder;
  const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.VideoEncoder = function FakeVideoEncoder() {};
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {};

  try {
    const fsm = createLifecycleFsm(APP_STATES.IDLE);
    const snapshot = {
      ...DEFAULT_STYLE,
      title: 'worker-song',
      totalDuration: 1.0,
      scrollMs: 300,
      cues: [{ id: 1, start: 0.0, end: 1.0, text: 'Worker line' }]
    };

    const posted = [];
    let terminated = false;
    const fakeWorkerFactory = () => {
      const worker = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          posted.push(msg);
          if (msg.type === 'start') {
            queueMicrotask(() => {
              worker.onmessage?.({ data: { type: 'progress', pct: 50, current: 0.5, total: 1.0 } });
              const buf = new Uint8Array([1, 2, 3, 4]).buffer;
              worker.onmessage?.({
                data: {
                  type: 'complete',
                  buffer: buf,
                  filename: 'worker-song_alpha.webm',
                  metrics: {
                    engine: 'webcodecs-worker',
                    totalFrames: 30,
                    renderedFrames: 12,
                    reusedFrames: 18,
                    totalMs: 42
                  }
                }
              });
            });
          }
        },
        terminate() {
          terminated = true;
        }
      };
      return worker;
    };

    let completed = null;
    await exportVideo({
      snapshot,
      bgType: 'transparent',
      fsm,
      onProgress: () => {},
      onCancelReady: () => {},
      onComplete: (res) => { completed = res; },
      onCanceled: () => { throw new Error('Should not cancel'); },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      workerFactory: fakeWorkerFactory,
      canvasFactory: createStubCanvasFactory()
    });

    assert.equal(posted[0].type, 'start');
    assert.ok(Array.isArray(posted[0].snapshot.precomputedBlocks));
    assert.equal(terminated, true);
    assert.ok(completed);
    assert.equal(completed.filename, 'worker-song_alpha.webm');
    assert.equal(completed.metrics.engine, 'webcodecs-worker');
    assert.equal(fsm.getState(), APP_STATES.IDLE);
  } finally {
    if (OriginalVideoEncoder === undefined) {
      delete globalThis.VideoEncoder;
    } else {
      globalThis.VideoEncoder = OriginalVideoEncoder;
    }
    if (OriginalOffscreenCanvas === undefined) {
      delete globalThis.OffscreenCanvas;
    } else {
      globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
    }
  }
});

test('exportVideo retries without hardwareAcceleration when output.start() rejects hardwareAcceleration option', async () => {
  const OriginalVideoEncoder = globalThis.VideoEncoder;
  globalThis.VideoEncoder = function FakeVideoEncoder() {};

  try {
    const fsm = createLifecycleFsm(APP_STATES.IDLE);
    const snapshot = {
      ...DEFAULT_STYLE,
      title: 'hw-fallback',
      totalDuration: 1.0,
      scrollMs: 300,
      cues: [{ id: 1, start: 0.0, end: 1.0, text: 'Fallback test' }]
    };

    const attemptedConfigs = [];
    class BufferTarget {
      constructor() { this.buffer = null; }
    }
    class WebMOutputFormat {}
    class CanvasSource {
      constructor(_canvas, config) {
        this.config = config;
        attemptedConfigs.push(config);
      }
      async add() {}
      close() {}
    }
    class Output {
      constructor({ target }) { this.target = target; this.source = null; }
      addVideoTrack(source) { this.source = source; }
      async start() {
        if (this.source.config.hardwareAcceleration) {
          throw new Error('Hardware VP9 encoder unsupported');
        }
      }
      async finalize() {
        this.target.buffer = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]).buffer;
      }
    }

    const mb = {
      QUALITY_HIGH: 'QUALITY_HIGH',
      QUALITY_MEDIUM: 'QUALITY_MEDIUM',
      BufferTarget,
      WebMOutputFormat,
      CanvasSource,
      Output
    };

    let completed = null;
    await exportVideo({
      snapshot,
      bgType: 'black',
      fsm,
      onProgress: () => {},
      onCancelReady: () => {},
      onComplete: (res) => { completed = res; },
      onCanceled: () => { throw new Error('Should not cancel'); },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      mediabunnyLoader: async () => mb,
      canvasFactory: createStubCanvasFactory()
    });

    assert.equal(attemptedConfigs.length, 2);
    assert.equal(attemptedConfigs[0].hardwareAcceleration, 'no-preference');
    assert.equal(attemptedConfigs[1].hardwareAcceleration, undefined);
    assert.equal(attemptedConfigs[1].latencyMode, 'realtime');
    assert.ok(completed);
    assert.equal(completed.metrics.engine, 'webcodecs-main');
    assert.equal(completed.metrics.hardwareAcceleration, 'default');
    assert.equal(fsm.getState(), APP_STATES.IDLE);
  } finally {
    if (OriginalVideoEncoder === undefined) {
      delete globalThis.VideoEncoder;
    } else {
      globalThis.VideoEncoder = OriginalVideoEncoder;
    }
  }
});

function createMinimalPngBytes(markerByte = 0x01) {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x01, 0x49, 0x48, 0x44, 0x52, markerByte,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82
  ]);
}

test('issue-11: exportVideo format="mov" builds valid transparent QuickTime MOV (png , depth=32) with zero-copy static frame reuse', async () => {
  const fsm = createLifecycleFsm(APP_STATES.IDLE);
  const snapshot = {
    ...DEFAULT_STYLE,
    title: 'mov-song',
    width: 1920,
    height: 1080,
    bandWidthPct: 44,
    position: 'right',
    totalDuration: 2.0,
    scrollMs: 300,
    cues: [{ id: 1, start: 0.0, end: 2.0, text: 'MOV line' }]
  };

  let encodeCalls = 0;
  let completed = null;
  await exportVideo({
    snapshot,
    bgType: 'transparent',
    format: 'mov',
    fsm,
    onProgress: () => {},
    onCancelReady: () => {},
    onComplete: (res) => { completed = res; },
    onCanceled: () => { throw new Error('Should not cancel'); },
    onError: (_code, err) => { throw err || new Error('Unexpected error'); },
    canvasFactory: createStubCanvasFactory(),
    pngEncoder: async () => {
      encodeCalls++;
      return new Blob([createMinimalPngBytes(encodeCalls & 0xff)], { type: 'image/png' });
    }
  });

  assert.ok(completed);
  assert.equal(completed.filename, 'mov-song_alpha.mov');
  assert.equal(completed.blob.type, 'video/quicktime');
  assert.equal(completed.metrics.engine, 'png-mov-main');
  assert.equal(completed.metrics.totalFrames, 60);
  assert.ok(completed.metrics.renderedFrames < 60);
  assert.equal(encodeCalls, completed.metrics.renderedFrames);
  assert.equal(fsm.getState(), APP_STATES.IDLE);

  const raw = new Uint8Array(await completed.blob.arrayBuffer());
  const info = inspectMovContainer(raw);
  assert.equal(info.ftypBrand, 'qt  ');
  assert.equal(info.stsd.codec, 'png ');
  assert.equal(info.stsd.width, 1920);
  assert.equal(info.stsd.height, 1080);
  assert.equal(info.stsd.depth, 32);
  assert.equal(info.sampleCount, 60);
  assert.equal(info.uniqueOffsetsCount, encodeCalls);
  assert.equal(info.allSamplesValidPng, true);
  assert.ok(Math.abs(info.mdhd.durationSec - 2.0) < 0.002);
});

test('issue-11: exportVideo format="mov" uses parallel PNG workers when workerFactory is provided', async () => {
  const OriginalOffscreenCanvas = globalThis.OffscreenCanvas;
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {};

  try {
    const fsm = createLifecycleFsm(APP_STATES.IDLE);
    const snapshot = {
      ...DEFAULT_STYLE,
      title: 'parallel-mov',
      width: 1280,
      height: 720,
      totalDuration: 2.0,
      scrollMs: 300,
      cues: [{ id: 1, start: 0.0, end: 2.0, text: 'Parallel MOV line' }]
    };

    let spawnedWorkers = 0;
    let terminatedWorkers = 0;
    const fakeWorkerFactory = () => {
      spawnedWorkers++;
      const worker = {
        onmessage: null,
        onerror: null,
        postMessage(msg) {
          if (msg.type === 'encode-png-segment') {
            queueMicrotask(() => {
              const results = msg.slots.map((slot) => {
                const bytes = createMinimalPngBytes((slot.slotIndex + 1) & 0xff);
                return { slotIndex: slot.slotIndex, buffer: bytes.buffer };
              });
              worker.onmessage?.({
                data: {
                  type: 'png-segment-progress',
                  segmentIndex: msg.segmentIndex,
                  done: msg.slots.length,
                  total: msg.slots.length
                }
              });
              worker.onmessage?.({
                data: {
                  type: 'png-segment-complete',
                  segmentIndex: msg.segmentIndex,
                  results,
                  metrics: { renderMs: 5, encodeMs: 10, totalMs: 15 }
                }
              });
            });
          }
        },
        terminate() {
          terminatedWorkers++;
        }
      };
      return worker;
    };

    let completed = null;
    await exportVideo({
      snapshot,
      bgType: 'transparent',
      format: 'mov',
      fsm,
      onProgress: () => {},
      onCancelReady: () => {},
      onComplete: (res) => { completed = res; },
      onCanceled: () => { throw new Error('Should not cancel'); },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      workerFactory: fakeWorkerFactory,
      canvasFactory: createStubCanvasFactory()
    });

    assert.ok(spawnedWorkers >= 2);
    assert.ok(terminatedWorkers >= spawnedWorkers);
    assert.ok(completed);
    assert.equal(completed.filename, 'parallel-mov_alpha.mov');
    assert.equal(completed.blob.type, 'video/quicktime');
    assert.match(completed.metrics.engine, /^png-mov-parallel-x\d+$/);
    assert.equal(fsm.getState(), APP_STATES.IDLE);

    const raw = new Uint8Array(await completed.blob.arrayBuffer());
    const info = inspectMovContainer(raw);
    assert.equal(info.stsd.codec, 'png ');
    assert.equal(info.stsd.depth, 32);
    assert.equal(info.sampleCount, 60);
    assert.equal(info.allSamplesValidPng, true);
  } finally {
    if (OriginalOffscreenCanvas === undefined) {
      delete globalThis.OffscreenCanvas;
    } else {
      globalThis.OffscreenCanvas = OriginalOffscreenCanvas;
    }
  }
});

test('issue-11: exportVideo format="mp4" encodes AVC MP4 and falls back to WebM with fellBackToWebm=true when AVC fails', async () => {
  const OriginalVideoEncoder = globalThis.VideoEncoder;
  globalThis.VideoEncoder = function FakeVideoEncoder() {};

  try {
    const snapshot = {
      ...DEFAULT_STYLE,
      title: 'mp4-song',
      totalDuration: 1.0,
      scrollMs: 300,
      cues: [{ id: 1, start: 0.0, end: 1.0, text: 'MP4 test' }]
    };

    // Case 1: MP4 succeeds
    const usedFormats = [];
    const usedCodecs = [];
    class BufferTarget { constructor() { this.buffer = null; } }
    class Mp4OutputFormat { constructor() { this.kind = 'mp4'; } }
    class WebMOutputFormat { constructor() { this.kind = 'webm'; } }
    class CanvasSource {
      constructor(_canvas, config) {
        this.config = config;
        usedCodecs.push(config.codec);
      }
      async add() {}
      close() {}
    }
    class Output {
      constructor({ format, target }) {
        this.format = format;
        this.target = target;
        usedFormats.push(format.kind);
      }
      addVideoTrack(source) { this.source = source; }
      async start() {}
      async finalize() {
        this.target.buffer = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]).buffer;
      }
    }

    const fsm1 = createLifecycleFsm(APP_STATES.IDLE);
    let mp4Result = null;
    await exportVideo({
      snapshot,
      bgType: 'black',
      format: 'mp4',
      fsm: fsm1,
      onProgress: () => {},
      onCancelReady: () => {},
      onComplete: (res) => { mp4Result = res; },
      onCanceled: () => { throw new Error('Should not cancel'); },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      mediabunnyLoader: async () => ({
        QUALITY_MEDIUM: 'QUALITY_MEDIUM',
        BufferTarget,
        Mp4OutputFormat,
        WebMOutputFormat,
        CanvasSource,
        Output
      }),
      canvasFactory: createStubCanvasFactory()
    });

    assert.ok(mp4Result);
    assert.equal(mp4Result.filename, 'mp4-song_black.mp4');
    assert.equal(mp4Result.blob.type, 'video/mp4');
    assert.equal(mp4Result.fellBackToWebm, undefined);
    assert.equal(usedFormats[0], 'mp4');
    assert.equal(usedCodecs[0], 'avc');
    assert.equal(fsm1.getState(), APP_STATES.IDLE);

    // Case 2: MP4 start fails -> auto fallback to WebM with fellBackToWebm=true
    class FailingMp4Output extends Output {
      async start() {
        if (this.format.kind === 'mp4') {
          throw new Error('AVC encoder unavailable');
        }
      }
    }
    const fsm2 = createLifecycleFsm(APP_STATES.IDLE);
    let fallbackResult = null;
    await exportVideo({
      snapshot,
      bgType: 'black',
      format: 'mp4',
      fsm: fsm2,
      onProgress: () => {},
      onCancelReady: () => {},
      onComplete: (res) => { fallbackResult = res; },
      onCanceled: () => { throw new Error('Should not cancel'); },
      onError: (_code, err) => { throw err || new Error('Unexpected error'); },
      mediabunnyLoader: async () => ({
        QUALITY_MEDIUM: 'QUALITY_MEDIUM',
        BufferTarget,
        Mp4OutputFormat,
        WebMOutputFormat,
        CanvasSource,
        Output: FailingMp4Output
      }),
      canvasFactory: createStubCanvasFactory()
    });

    assert.ok(fallbackResult);
    assert.equal(fallbackResult.filename, 'mp4-song_black.webm');
    assert.equal(fallbackResult.blob.type, 'video/webm');
    assert.equal(fallbackResult.fellBackToWebm, true);
    assert.equal(fsm2.getState(), APP_STATES.IDLE);
  } finally {
    if (OriginalVideoEncoder === undefined) {
      delete globalThis.VideoEncoder;
    } else {
      globalThis.VideoEncoder = OriginalVideoEncoder;
    }
  }
});
