import { Response } from 'express';

export type ResponseLifecycleReason = 'finish' | 'close';

export interface ResponseLifecycleEvent {
  reason: ResponseLifecycleReason;
  statusCode: number;
}

type ResponseLifecycleCallback = (event: ResponseLifecycleEvent) => void;

interface ResponseLifecycleState {
  callbacks: ResponseLifecycleCallback[];
  finalized: boolean;
}

const responseLifecycleState = Symbol('gaia.responseLifecycleState');

type ResponseWithLifecycleState = Response & {
  [responseLifecycleState]?: ResponseLifecycleState;
};

export function onResponseLifecycleComplete(
  res: Response,
  callback: ResponseLifecycleCallback,
): void {
  const carrier = res as ResponseWithLifecycleState;

  let state = carrier[responseLifecycleState];

  if (!state) {
    const lifecycleState: ResponseLifecycleState = {
      callbacks: [],
      finalized: false,
    };
    state = lifecycleState;
    carrier[responseLifecycleState] = state;

    // Use one shared close listener per response. Node emits close after normal
    // completion and after client aborts, so this avoids adding finish listeners
    // while still giving logging and metrics one cleanup point.
    const complete = () => {
      if (lifecycleState.finalized) {
        return;
      }

      lifecycleState.finalized = true;
      res.removeListener('close', onClose);

      const callbacks = [...lifecycleState.callbacks];
      lifecycleState.callbacks.length = 0;
      delete carrier[responseLifecycleState];

      const event: ResponseLifecycleEvent = {
        reason: res.writableEnded ? 'finish' : 'close',
        statusCode: res.statusCode,
      };

      for (const registeredCallback of callbacks) {
        registeredCallback(event);
      }
    };

    const onClose = () => complete();

    res.once('close', onClose);
  }

  state.callbacks.push(callback);
}
