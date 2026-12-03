import type { ToolExecutionContext } from '../../../../domain/models/tools/ToolExecutionContext.js';
import { RunContextManagementError } from '../../../../domain/errors/RunContextManagementError.js';
import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';

/** Only a rejected admission is retryable here; never replay an accepted stream or tools. */
export async function withContextOverflowRecovery<T>(
  context: ToolExecutionContext | undefined,
  request: () => Promise<T>,
  replaceInput: (items: readonly unknown[]) => void,
): Promise<T> {
  try {
    return await request();
  } catch (error) {
    context?.abortSignal?.throwIfAborted();

    if (!isContextSizeRejection(error) || !context?.executionSession?.recoverRejectedContext
      || context.execution?.context?.mode !== 'auto') throw error;

    // Missing rejected-request usage stays unknown rather than being fabricated as zero.
    await context.onModelUsage?.({});

    const reduced = await context.executionSession.recoverRejectedContext();

    replaceInput(reduced);
    await context.beforeModelContinuation?.();

    try {
      return await request();
    } catch (retryError) {
      if (isContextSizeRejection(retryError)) throw new RunContextManagementError('input_too_large');

      throw retryError;
    }
  }
}

export function isContextSizeRejection(error: unknown): boolean {
  if (error instanceof AIExecutionFailure && error.code === 'llm_context_window_exceeded') return true;
  if (!error || typeof error !== 'object') return false;

  const value = error as { status?: unknown; code?: unknown; error?: { code?: unknown }; message?: unknown };

  if (value.status !== 400 && value.status !== 413) return false;

  const code = value.code ?? value.error?.code;

  if (code === 'context_length_exceeded' || code === 'input_too_long') return true;

  return typeof value.message === 'string' && /prompt is too long|input token count.*exceeds|maximum context length.*exceeded/i.test(value.message);
}

/** Open and consume the first event before exposing the stream to the application. */
export async function openContextManagedStream<T>(
  context: ToolExecutionContext | undefined,
  request: () => Promise<AsyncIterable<T>>,
  replaceInput: (items: readonly unknown[]) => void,
): Promise<AsyncGenerator<T>> {
  return withContextOverflowRecovery(context, async () => {
    const stream = await request();
    const iterator = stream[Symbol.asyncIterator]();
    let first: IteratorResult<T>;

    try {
      first = await iterator.next();
    } catch (error) {
      await iterator.return?.();

      throw error;
    }

    return prefetchedStream(iterator, first);
  }, replaceInput);
}

function prefetchedStream<T>(iterator: AsyncIterator<T>, first: IteratorResult<T>): AsyncGenerator<T> {
  let closing: Promise<unknown> | undefined;
  const close = () => closing ??= Promise.resolve().then(() => iterator.return?.());
  const events = (async function* () {
    try {
      if (first.done) return;

      yield first.value;

      while (true) {
        const next = await iterator.next();

        if (next.done) return;

        yield next.value;
      }
    } finally {
      await close();
    }
  })();

  // An unopened async generator skips its body/finally on return or throw.
  // The provider iterator is already open, so those paths must close it too.
  const returnEvents = events.return.bind(events);
  const throwEvents = events.throw.bind(events);

  events.return = async value => {
    try {
      return await returnEvents(value);
    } finally {
      await close();
    }
  };
  events.throw = async error => {
    try {
      return await throwEvents(error);
    } finally {
      await close();
    }
  };

  return events;
}
