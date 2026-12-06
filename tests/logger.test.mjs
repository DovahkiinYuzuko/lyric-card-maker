import test from 'node:test';
import assert from 'node:assert/strict';

import { createLogger, normalizeError } from '../src/logger.js';

test('normalizeError extracts name, message, and stack from Error instances and handles non-Error values', () => {
  const err = new TypeError('broken stream');
  const norm = normalizeError(err);
  assert.equal(norm.name, 'TypeError');
  assert.equal(norm.message, 'broken stream');
  assert.equal(typeof norm.stack, 'string');

  const strNorm = normalizeError('raw failure');
  assert.equal(strNorm.name, 'Error');
  assert.equal(strNorm.message, 'raw failure');
});

test('createLogger emits structured ENTER, SUCCESS, WARN, INFO, and FAILURE entries to custom sink', () => {
  const calls = [];
  const sink = {
    info: (...args) => calls.push({ level: 'info', args }),
    warn: (...args) => calls.push({ level: 'warn', args }),
    error: (...args) => calls.push({ level: 'error', args })
  };

  const log = createLogger('video-exporter', sink);
  log.enter('exportVideo', { bgType: 'transparent' });
  log.success('exportVideo', { byteLength: 1024 });
  log.warn('mediabunny unavailable', { fallback: 'MediaRecorder' });
  log.failure('exportVideo', new Error('encode failed'), { frameIndex: 12 });

  assert.equal(calls.length, 4);
  assert.equal(calls[0].level, 'info');
  assert.match(calls[0].args[0], /^\[lcm\]\[video-exporter\] ENTER exportVideo$/);
  assert.deepEqual(calls[0].args[1], { bgType: 'transparent' });

  assert.equal(calls[1].level, 'info');
  assert.match(calls[1].args[0], /^\[lcm\]\[video-exporter\] SUCCESS exportVideo$/);
  assert.deepEqual(calls[1].args[1], { byteLength: 1024 });

  assert.equal(calls[2].level, 'warn');
  assert.match(calls[2].args[0], /^\[lcm\]\[video-exporter\] WARN mediabunny unavailable$/);

  assert.equal(calls[3].level, 'error');
  assert.match(calls[3].args[0], /^\[lcm\]\[video-exporter\] FAILURE exportVideo$/);
  assert.equal(calls[3].args[1].error.message, 'encode failed');
  assert.equal(calls[3].args[1].frameIndex, 12);
});

test('createLogger binds console as receiver when falling back from partial sink', () => {
  const originalWarn = console.warn;
  let capturedThis = null;
  console.warn = function () {
    capturedThis = this;
  };
  try {
    const partialSink = { info() {} };
    const log = createLogger('test', partialSink);
    log.warn('fallback check');
    assert.equal(capturedThis, console);
  } finally {
    console.warn = originalWarn;
  }
});
