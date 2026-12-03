import { ServerResponse } from 'node:http';
import { LoggerService } from '../../core/domain/ports/services/LoggerService.js';
import { sanitizeRequestPathForObservability } from '../../shared/http/sanitizeRequestPathForObservability.js';

type ListenerMethodName = 'on' | 'once' | 'addListener' | 'prependListener' | 'prependOnceListener';

const installKey = Symbol.for('gaia.responseFinishListenerDiagnostics.installed');
const responseDiagnosticStateKey = Symbol('gaia.responseFinishListenerDiagnostics.state');

interface ResponseFinishListenerDiagnosticState {
  thresholdLogged: boolean;
}

type DiagnosticPrototype = typeof ServerResponse.prototype & {
  [installKey]?: boolean;
};

type DiagnosticResponse = ServerResponse & {
  req?: { method?: string; originalUrl?: string; url?: string };
  [responseDiagnosticStateKey]?: ResponseFinishListenerDiagnosticState;
};

export interface ResponseFinishListenerDiagnosticsOptions {
  threshold?: number;
}

export function installResponseFinishListenerDiagnostics(
  loggerService: LoggerService,
  options: ResponseFinishListenerDiagnosticsOptions = {},
): void {
  const prototype = ServerResponse.prototype as DiagnosticPrototype;

  if (prototype[installKey]) {
    return;
  }

  prototype[installKey] = true;
  const threshold = options.threshold ?? 10;
  let registrationDepth = 0;

  for (const methodName of ['on', 'once', 'addListener', 'prependListener', 'prependOnceListener'] as ListenerMethodName[]) {
    const original = prototype[methodName];

    prototype[methodName] = function instrumentedResponseListenerRegistration(
      this: ServerResponse,
      eventName: string | symbol,
      listener: (...args: any[]) => void,
    ): ServerResponse {
      registrationDepth += 1;
      let result: ServerResponse;

      try {
        result = original.call(this, eventName, listener);
      } finally {
        registrationDepth -= 1;
      }

      if (registrationDepth === 0 && eventName === 'finish') {
        const listenerCount = this.listenerCount('finish');
        const response = this as DiagnosticResponse;
        const state = response[responseDiagnosticStateKey] ?? { thresholdLogged: false };
        response[responseDiagnosticStateKey] = state;

        if (listenerCount >= threshold && !state.thresholdLogged) {
          state.thresholdLogged = true;
          const request = response.req;

          loggerService.warn('[ResponseFinishListenerDiagnostics] ServerResponse finish listener threshold reached', {
            method: methodName,
            listenerCount,
            requestMethod: request?.method ?? null,
            requestUrl: sanitizeOptionalRequestUrl(request?.originalUrl ?? request?.url),
            stack: new Error().stack,
          });
        }
      }

      return result;
    } as typeof original;
  }
}

function sanitizeOptionalRequestUrl(value: string | undefined): string | null {
  return value ? sanitizeRequestPathForObservability(value) : null;
}
