import { NextFunction, Request, Response } from 'express';

export interface ResponseListenerBudgetOptions {
  maxListeners: number;
}

interface ResponseListenerBudgetState {
  originalMaxListeners: number;
  appliedMaxListeners: number;
  restored: boolean;
}

const responseListenerBudgetState = Symbol('gaia.responseListenerBudgetState');

type ResponseWithListenerBudgetState = Response & {
  [responseListenerBudgetState]?: ResponseListenerBudgetState;
};

export function responseListenerBudget(options: ResponseListenerBudgetOptions) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const carrier = res as ResponseWithListenerBudgetState;
    const currentMaxListeners = res.getMaxListeners();
    const existingState = carrier[responseListenerBudgetState];

    if (existingState) {
      if (options.maxListeners > currentMaxListeners) {
        res.setMaxListeners(options.maxListeners);
        existingState.appliedMaxListeners = options.maxListeners;
      }

      next();
      return;
    }

    if (options.maxListeners > currentMaxListeners) {
      const state: ResponseListenerBudgetState = {
        originalMaxListeners: currentMaxListeners,
        appliedMaxListeners: options.maxListeners,
        restored: false,
      };

      carrier[responseListenerBudgetState] = state;
      res.setMaxListeners(options.maxListeners);

      // OpenTelemetry router instrumentation creates one finish listener per
      // matched Express 5 router layer. Keep the higher budget scoped to this
      // response and restore it when the response lifecycle ends.
      res.once('close', () => {
        if (state.restored) {
          return;
        }

        state.restored = true;
        delete carrier[responseListenerBudgetState];

        if (res.getMaxListeners() <= state.appliedMaxListeners) {
          res.setMaxListeners(state.originalMaxListeners);
        }
      });
    }

    next();
  };
}
