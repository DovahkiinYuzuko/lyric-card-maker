export const APP_STATES = Object.freeze({
  IDLE: 'IDLE',
  PLAYING: 'PLAYING',
  EXPORTING_OFFLINE: 'EXPORTING_OFFLINE',
  EXPORTING_REALTIME: 'EXPORTING_REALTIME',
  CANCELLING: 'CANCELLING'
});

export const ALLOWED_TRANSITIONS = Object.freeze({
  [APP_STATES.IDLE]: Object.freeze([
    APP_STATES.PLAYING,
    APP_STATES.EXPORTING_OFFLINE,
    APP_STATES.EXPORTING_REALTIME
  ]),
  [APP_STATES.PLAYING]: Object.freeze([
    APP_STATES.IDLE,
    APP_STATES.EXPORTING_OFFLINE,
    APP_STATES.EXPORTING_REALTIME
  ]),
  [APP_STATES.EXPORTING_OFFLINE]: Object.freeze([
    APP_STATES.CANCELLING,
    APP_STATES.EXPORTING_REALTIME,
    APP_STATES.IDLE
  ]),
  [APP_STATES.EXPORTING_REALTIME]: Object.freeze([
    APP_STATES.CANCELLING,
    APP_STATES.IDLE
  ]),
  [APP_STATES.CANCELLING]: Object.freeze([
    APP_STATES.IDLE
  ])
});

const VALID_STATE_SET = new Set(Object.values(APP_STATES));

export function createLifecycleFsm(initialState = APP_STATES.IDLE) {
  if (!VALID_STATE_SET.has(initialState)) {
    throw new Error(`Invalid initial state: ${String(initialState)}`);
  }

  let current = initialState;
  const listeners = new Set();

  const notify = (prev, next, reason) => {
    const event = { prev, next, reason: reason || '' };
    for (const listener of [...listeners]) {
      listener(event);
    }
  };

  return {
    getState() {
      return current;
    },
    canTransition(nextState) {
      const allowed = ALLOWED_TRANSITIONS[current];
      return Boolean(allowed && allowed.includes(nextState));
    },
    transition(nextState, reason = '') {
      if (!this.canTransition(nextState)) {
        throw new Error(
          `Invalid state transition: ${current} -> ${String(nextState)}${reason ? ` (${reason})` : ''}`
        );
      }
      const prev = current;
      current = nextState;
      notify(prev, nextState, reason);
      return current;
    },
    resetToIdle(reason = 'reset') {
      if (current === APP_STATES.IDLE) {
        return current;
      }
      const prev = current;
      current = APP_STATES.IDLE;
      notify(prev, current, reason);
      return current;
    },
    isPlaying() {
      return current === APP_STATES.PLAYING;
    },
    isExporting() {
      return (
        current === APP_STATES.EXPORTING_OFFLINE ||
        current === APP_STATES.EXPORTING_REALTIME ||
        current === APP_STATES.CANCELLING
      );
    },
    isLocked() {
      return this.isExporting();
    },
    subscribe(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('FSM subscriber must be a function');
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}
