import test from 'node:test';
import assert from 'node:assert/strict';

import { createSilentClockSource, createHtmlAudioSource } from '../src/media-source.js';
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

test('issue-10: createHtmlAudioSource detects video track metadata and notifies onFrameReady on loadeddata/seeked', () => {
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  const revokedUrls = [];
  URL.createObjectURL = () => 'blob:mock-video-1';
  URL.revokeObjectURL = (u) => revokedUrls.push(u);

  try {
    const fakeVideoEl = {
      src: '',
      duration: 42.5,
      videoWidth: 1920,
      videoHeight: 1080,
      volume: 1,
      muted: false,
      currentTime: 0,
      ended: false,
      pause() {},
      removeAttribute(name) {
        if (name === 'src') this.src = '';
      },
      load() {}
    };

    const metaEvents = [];
    let frameReadyCount = 0;
    const source = createHtmlAudioSource({
      audioEl: fakeVideoEl,
      onMetadataLoaded: (info) => metaEvents.push(info),
      onFrameReady: () => { frameReadyCount += 1; }
    });

    source.loadFile({ name: 'clip.mp4', size: 1234, type: 'video/mp4' }, 0.7, false);
    assert.equal(source.hasFile(), true);
    assert.equal(source.hasVideo(), true);
    assert.equal(source.getMediaElement(), fakeVideoEl);

    fakeVideoEl.onloadedmetadata();
    assert.deepEqual(metaEvents, [{ filename: 'clip.mp4', duration: 42.5, hasVideo: true }]);

    fakeVideoEl.onloadeddata();
    fakeVideoEl.onseeked();
    assert.equal(frameReadyCount, 2);

    source.clear();
    assert.equal(source.hasFile(), false);
    assert.equal(source.hasVideo(), false);
    assert.deepEqual(revokedUrls, ['blob:mock-video-1']);
  } finally {
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  }
});
