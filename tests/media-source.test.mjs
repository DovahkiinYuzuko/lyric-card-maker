import test from 'node:test';
import assert from 'node:assert/strict';

import { createSilentClockSource } from '../src/media-source.js';
import { createRenderSnapshot, DEFAULT_STYLE } from '../src/layout-engine.js';

test('createSilentClockSource advances time, clamps to duration, and reports ended state', async () => {
  let duration = 10;
  const source = createSilentClockSource({ getDuration: () => duration });

  assert.equal(source.hasExternalClock(), false);
  assert.equal(source.getCurrentTime(), 0);
  assert.equal(source.getDuration(), 10);
  assert.equal(source.isEnded(), false);

  await source.play();
  source.advance(3.5);
  assert.equal(source.getCurrentTime(), 3.5);
  assert.equal(source.isEnded(), false);

  source.seek(12);
  assert.equal(source.getCurrentTime(), 10);
  assert.equal(source.isEnded(), true);

  source.seek(-5);
  assert.equal(source.getCurrentTime(), 0);
  assert.equal(source.isEnded(), false);

  source.pause();
  source.advance(2);
  assert.equal(source.getCurrentTime(), 0);
});

test('createRenderSnapshot isolates exported config and cues from later state mutations', () => {
  const liveState = {
    ...DEFAULT_STYLE,
    title: 'OriginalTitle',
    totalDuration: 20,
    cues: [
      { id: 1, start: 0, end: 5, text: 'Line 1' },
      { id: 2, start: 5, end: 10, text: 'Line 2' }
    ]
  };

  const snapshot = createRenderSnapshot(liveState);

  liveState.fontSize = 80;
  liveState.title = 'MutatedTitle';
  liveState.cues[0].text = 'Mutated Line';
  liveState.cues.push({ id: 3, start: 10, end: 15, text: 'Extra Line' });

  assert.equal(snapshot.fontSize, DEFAULT_STYLE.fontSize);
  assert.equal(snapshot.title, 'OriginalTitle');
  assert.equal(snapshot.cues.length, 2);
  assert.equal(snapshot.cues[0].text, 'Line 1');
});
