import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { Page } from 'puppeteer';
import test from 'node:test';
import { measureSamples, runDesktopTiming, verifyWheelRecovery } from './desktop-input-recovery.ts';

test('closes the browser and preserves a failed page launch even when no page exists', async () => {
  const launch = new Error('page creation failed');
  let closes = 0;
  const browser = {
    newPage: async () => {
      throw launch;
    },
    close: async () => {
      closes++;
    },
  };
  await assert.rejects(
    runDesktopTiming(browser, true, () => assert.fail('unreachable')),
    (error) => error === launch,
  );
  assert.equal(closes, 1);
});

test('keeps the measurement, handback, and close errors in order when all three fail', async () => {
  const original = new Error('measurement failed'),
    handback = new Error('handback failed'),
    close = new Error('close failed');
  const calls: string[] = [];
  const page = {
    waitForFunction: async () => {
      calls.push('handback');
      throw handback;
    },
    evaluate: async () => {
      calls.push('trace');
      throw new Error('tab closed');
    },
  };
  const browser = {
    newPage: async () => page as unknown as Page,
    close: async () => {
      calls.push('close');
      throw close;
    },
  };
  await assert.rejects(
    runDesktopTiming(browser, true, (_, markClaimed) => {
      markClaimed();
      throw original;
    }),
    (error) => {
      assert(error instanceof AggregateError);
      assert.equal(error.cause, original);
      assert.deepEqual(error.errors, [original, handback, close]);
      return true;
    },
  );
  assert.deepEqual(calls, ['handback', 'trace', 'close']);
});

test('reports the original handback failure when timing and browser close succeed', async () => {
  const handback = new Error('handback failed');
  const browser = {
    newPage: async () =>
      ({
        waitForFunction: async () => {
          throw handback;
        },
      }) as unknown as Page,
    close: async () => {},
  };
  await assert.rejects(
    runDesktopTiming(browser, false, (_, markClaimed) => markClaimed()),
    (error) => error === handback,
  );
});

async function assertFailedWheelRecovery(request: object) {
  const session = Object.assign(new EventEmitter(), {
    async send(_method: string) {},
    async detach() {},
  });
  const interceptError = new Error('interception lost'),
    restoreError = new Error('offline reset failed');
  const calls: string[] = [];
  let waitSignal: AbortSignal | undefined;
  session.send = async (method) => {
    if (method === 'Fetch.failRequest') throw interceptError;
  };
  session.detach = async () => {
    calls.push('detach');
  };
  const page = {
    createCDPSession: async () => session,
    setOfflineMode: async (offline: boolean) => {
      calls.push(offline ? 'offline' : 'online');
      if (!offline) throw restoreError;
    },
    waitForResponse: (_: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise((resolve, reject) => {
        waitSignal = signal;
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      }),
    mouse: {
      wheel: async () => {
        calls.push('wheel');
        session.emit('Fetch.requestPaused', {
          requestId: 'wheel-1',
          request,
        });
      },
    },
  };
  await assert.rejects(verifyWheelRecovery(page as unknown as Page, 'offline'), (error) => {
    assert(error instanceof AggregateError);
    assert.deepEqual(error.errors, [interceptError, restoreError]);
    assert.equal(error.cause, interceptError);
    return true;
  });
  assert.equal(waitSignal?.aborted, true);
  assert.equal(session.listenerCount('Fetch.requestPaused'), 0);
  assert.deepEqual(calls, ['wheel', 'offline', 'online', 'detach']);
}

const wheelBody = JSON.stringify({ marker: '\u00e9', input: { action: 'gui_scroll' } });
const wheelBytes = Buffer.from(wheelBody);
const split = wheelBytes.indexOf(0xc3) + 1;
const wheelEntries = [wheelBytes.subarray(0, split), wheelBytes.subarray(split)].map((part) => ({
  bytes: part.toString('base64'),
}));
test('chunked wheel fixture splits a UTF-8 character between CDP entries', () => {
  assert.equal(wheelBytes[split - 1], 0xc3);
  assert.equal(wheelBytes[split], 0xa9);
});

for (const [representation, request] of Object.entries({
  inline: { postData: wheelBody },
  entries: { postDataEntries: wheelEntries },
  incomplete: { postDataEntries: [{}], postData: wheelBody },
})) {
  test(`a failed wheel interception with ${representation} restores the network and detaches once`, () =>
    assertFailedWheelRecovery(request),
  );
}

test('desktop samples wait for the preceding gesture and stop at its original failure', async () => {
  const gate = Promise.withResolvers<void>();
  const failure = new Error('display acknowledgement unavailable');
  const started: number[] = [];
  const run = measureSamples(3, async (index) => {
    started.push(index);
    if (index === 0) await gate.promise;
    if (index === 1) throw failure;
  });
  assert.deepEqual(started, [0]);
  gate.resolve();
  await assert.rejects(run, (error) => error === failure);
  assert.deepEqual(started, [0, 1]);
});
