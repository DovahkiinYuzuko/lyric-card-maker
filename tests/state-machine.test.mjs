import test from 'node:test';
import assert from 'node:assert/strict';

import { APP_STATES, ALLOWED_TRANSITIONS, createLifecycleFsm } from '../src/state-machine.js';

test('lifecycle FSM starts in IDLE and exposes expected state flags', () => {
  const fsm = createLifecycleFsm();
  assert.equal(fsm.getState(), APP_STATES.IDLE);
  assert.equal(fsm.isPlaying(), false);
  assert.equal(fsm.isExporting(), false);
  assert.equal(fsm.isLocked(), false);
});

test('lifecycle FSM supports valid playback and export transitions including fallback and cancel recovery', () => {
  const fsm = createLifecycleFsm();
  const history = [];
  const unsubscribe = fsm.subscribe((ev) => history.push(ev));

  fsm.transition(APP_STATES.PLAYING, 'user play');
  assert.equal(fsm.getState(), APP_STATES.PLAYING);
  assert.equal(fsm.isPlaying(), true);
  assert.equal(fsm.isLocked(), false);

  fsm.transition(APP_STATES.EXPORTING_OFFLINE, 'start offline export');
  assert.equal(fsm.getState(), APP_STATES.EXPORTING_OFFLINE);
  assert.equal(fsm.isExporting(), true);
  assert.equal(fsm.isLocked(), true);

  fsm.transition(APP_STATES.EXPORTING_REALTIME, 'fallback to MediaRecorder');
  assert.equal(fsm.getState(), APP_STATES.EXPORTING_REALTIME);
  assert.equal(fsm.isLocked(), true);

  fsm.transition(APP_STATES.CANCELLING, 'user cancel');
  assert.equal(fsm.getState(), APP_STATES.CANCELLING);
  assert.equal(fsm.isExporting(), true);
  assert.equal(fsm.isLocked(), true);

  fsm.transition(APP_STATES.IDLE, 'cancel completed');
  assert.equal(fsm.getState(), APP_STATES.IDLE);
  assert.equal(fsm.isLocked(), false);

  unsubscribe();
  assert.equal(history.length, 5);
  assert.deepEqual(
    history.map((h) => `${h.prev}->${h.next}`),
    [
      'IDLE->PLAYING',
      'PLAYING->EXPORTING_OFFLINE',
      'EXPORTING_OFFLINE->EXPORTING_REALTIME',
      'EXPORTING_REALTIME->CANCELLING',
      'CANCELLING->IDLE'
    ]
  );
});

test('lifecycle FSM rejects disallowed transitions with an explicit error', () => {
  const fsm = createLifecycleFsm();
  assert.equal(fsm.canTransition(APP_STATES.CANCELLING), false);
  assert.throws(() => fsm.transition(APP_STATES.CANCELLING, 'invalid'), /Invalid state transition/i);

  fsm.transition(APP_STATES.EXPORTING_OFFLINE, 'export');
  assert.equal(fsm.canTransition(APP_STATES.PLAYING), false);
  assert.throws(() => fsm.transition(APP_STATES.PLAYING, 'play during export'), /Invalid state transition/i);

  fsm.transition(APP_STATES.CANCELLING, 'cancel');
  assert.equal(fsm.canTransition(APP_STATES.EXPORTING_REALTIME), false);
  assert.throws(() => fsm.transition(APP_STATES.EXPORTING_REALTIME, 'restart during cancel'), /Invalid state transition/i);
});

test('resetToIdle always returns FSM to IDLE and notifies subscribers once when not already IDLE', () => {
  const fsm = createLifecycleFsm(APP_STATES.EXPORTING_OFFLINE);
  const events = [];
  fsm.subscribe((ev) => events.push(ev));

  fsm.resetToIdle('fatal error recovery');
  assert.equal(fsm.getState(), APP_STATES.IDLE);
  assert.equal(events.length, 1);
  assert.equal(events[0].next, APP_STATES.IDLE);

  fsm.resetToIdle('already idle');
  assert.equal(events.length, 1);
});

test('ALLOWED_TRANSITIONS covers every state in APP_STATES', () => {
  for (const stateName of Object.values(APP_STATES)) {
    assert.ok(Array.isArray(ALLOWED_TRANSITIONS[stateName]), `Missing transition list for ${stateName}`);
  }
});
