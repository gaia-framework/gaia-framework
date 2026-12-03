import assert from 'node:assert/strict';

/** Consume an exact recovery high-water mark without waiting for a live Run to finish. */
export async function readSubagentEventSnapshot(response: Response, targetSequence: number,
  { maxBytes = 1_048_576, timeoutMs = 30_000 }: { maxBytes?: number; timeoutMs?: number } = {}): Promise<string> {
  assert(Number.isSafeInteger(targetSequence) && targetSequence >= 1);
  assert(Number.isSafeInteger(maxBytes) && maxBytes >= 1);
  assert(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 30_000);
  assert.equal(response.status, 200);
  assert(response.body);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, timeoutMs);
  let bytes = 0;
  let pending = '';
  let snapshot = '';

  try {
    while (true) {
      const chunk = await reader.read();

      if (chunk.done) throw new Error(timedOut ? 'Event snapshot deadline exceeded' : 'Event stream ended before snapshot sequence');

      bytes += chunk.value.byteLength;

      if (bytes > maxBytes) throw new Error('Event snapshot exceeded its byte limit');

      pending += decoder.decode(chunk.value, { stream: true });
      let boundary: RegExpExecArray | null;

      while ((boundary = /\r?\n\r?\n/.exec(pending))) {
        const length = boundary.index + boundary[0].length;
        const frame = pending.slice(0, length);

        pending = pending.slice(length);
        snapshot += frame;
        const id = /^id:\s*(\d+)\s*$/m.exec(frame);

        if (id && Number(id[1]) >= targetSequence) return snapshot;
      }
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
