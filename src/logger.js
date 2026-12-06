export function normalizeError(error) {
  if (error instanceof Error) {
    return {
      name: error.name || 'Error',
      message: error.message || '',
      stack: error.stack
    };
  }
  if (error && typeof error === 'object') {
    return {
      name: typeof error.name === 'string' ? error.name : 'Error',
      message: typeof error.message === 'string' ? error.message : String(error),
      stack: typeof error.stack === 'string' ? error.stack : undefined
    };
  }
  return {
    name: 'Error',
    message: String(error)
  };
}

export function createLogger(scope = 'app', sink = console) {
  const safeScope = String(scope || 'app');
  const prefix = `[lcm][${safeScope}]`;

  const emit = (method, tag, label, payload) => {
    const receiver = sink && typeof sink[method] === 'function' ? sink : console;
    const fn = receiver[method];
    if (typeof fn !== 'function') return;
    if (payload !== undefined) {
      fn.call(receiver, `${prefix} ${tag} ${label}`, payload);
    } else {
      fn.call(receiver, `${prefix} ${tag} ${label}`);
    }
  };

  return {
    scope: safeScope,
    enter(action, detail) {
      emit('info', 'ENTER', action, detail);
    },
    success(action, detail) {
      emit('info', 'SUCCESS', action, detail);
    },
    failure(action, error, detail) {
      const payload = {
        ...(detail && typeof detail === 'object' ? detail : detail !== undefined ? { detail } : {}),
        error: normalizeError(error)
      };
      emit('error', 'FAILURE', action, payload);
    },
    info(message, detail) {
      emit('info', 'INFO', message, detail);
    },
    warn(message, detail) {
      emit('warn', 'WARN', message, detail);
    }
  };
}

export const logger = createLogger('app');
