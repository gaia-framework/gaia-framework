import type { CodeSpeechClient } from '@gaia-framework/code-preview-client';

type Frame = Parameters<CodeSpeechClient['exchange']>[0];

// The capture queue holds eight seconds. Leave time to start draining it
// after a short network interruption, including the time spent on fetch.
const budgetMs = 6500;
const delays = [180, 420, 900, 1500, 2200];

function transient(error: unknown) {
  if (error instanceof TypeError) return true; // Browser fetch network failure.
  if (error instanceof DOMException) return ['NetworkError', 'TimeoutError'].includes(error.name);
  if (!error || typeof error !== 'object' || !('status' in error)) return false;
  return typeof error.status === 'number' && [408, 502, 503, 504].includes(error.status);
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }

    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

function retryDelay(error: unknown, signal: AbortSignal, retry: number, deadline: number) {
  if (signal.aborted || !transient(error)) return undefined;
  const delay = delays.at(retry);
  if (delay === undefined || performance.now() + delay >= deadline) return undefined;
  return delay;
}

function exchangeTimeout(deadline: number) {
  const remaining = Math.ceil(deadline - performance.now());
  if (remaining <= 0) throw new DOMException('Voice exchange timed out', 'TimeoutError');
  return AbortSignal.timeout(Math.min(3500, remaining));
}

// Only exchange has a replayable acknowledgement. Never retry starting a
// call, or advance the sequence or dequeue more audio until it succeeds.
export async function exchangeFrame(
  api: Pick<CodeSpeechClient, 'exchange'>,
  frame: Frame,
  signal: AbortSignal,
  recovering?: (value: boolean) => void,
  currentInput?: () => boolean,
) {
  const deadline = performance.now() + budgetMs;
  let retry = 0;
  while (true) {
    signal.throwIfAborted();
    // The server may have accepted the last frame before the link failed.
    // Never send stale microphone data after a mute or source replacement.
    if (retry && frame.pcm && currentInput && !currentInput())
      throw new DOMException('Microphone changed during recovery', 'AbortError');
    const timeout = exchangeTimeout(deadline);
    try {
      const result = await api.exchange(frame, AbortSignal.any([signal, timeout]));
      if (retry && !signal.aborted) recovering?.(false);
      return result;
    } catch (error) {
      const delay = retryDelay(error, signal, retry, deadline);
      if (delay === undefined) throw error;
      if (!retry) recovering?.(true);
      retry++;
      await pause(delay, signal);
    }
  }
}
