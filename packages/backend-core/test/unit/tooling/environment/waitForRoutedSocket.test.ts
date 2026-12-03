import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import sinon from 'sinon';
import { waitForRoutedSocket } from '../../../../src/shared/runtime/waitForRoutedSocket.js';

function deferredLookup() {
  let resolve!: (connected: boolean) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<boolean>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });

  return { promise, resolve, reject };
}

describe('waitForRoutedSocket', () => {
  it('bounds registration waits without dispatching any commands', async () => {
    const started = Date.now();

    await assert.rejects(waitForRoutedSocket({ isConnected: async () => false }, 'workspace', 10), /did not register/);
    assert(Date.now() - started >= 10);
  });

  it('rejects an already cancelled wait before consulting routing state', async () => {
    const reason = new Error('cancelled');
    const signal = AbortSignal.abort(reason);
    let reads = 0;

    await assert.rejects(waitForRoutedSocket({ isConnected: async () => {
      reads++;
      return true;
    } }, 'workspace', 100, signal),
      error => error === reason);
    assert.equal(reads, 0);
  });

  describe('connection lookup bounds', () => {
    let clock: sinon.SinonFakeTimers;
    let scheduled: sinon.SinonSpy<Parameters<typeof setTimeout>, ReturnType<typeof setTimeout>>;
    let cleared: sinon.SinonSpy<Parameters<typeof clearTimeout>, void>;
    let deadlineTimer: ReturnType<typeof setTimeout>;

    beforeEach(() => {
      clock = sinon.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      scheduled = sinon.spy(globalThis, 'setTimeout');
      cleared = sinon.spy(globalThis, 'clearTimeout');
    });

    afterEach(() => sinon.restore());

    function waitForLookup(router: Parameters<typeof waitForRoutedSocket>[0], signal: AbortSignal) {
      const waiting = waitForRoutedSocket(router, 'workspace', 100, signal);

      // The deadline is installed synchronously before the router lookup yields.
      deadlineTimer = scheduled.lastCall.returnValue;

      return waiting;
    }

    function assertClean(signal: AbortSignal) {
      assert(cleared.calledWith(deadlineTimer), 'the owned lookup deadline timer must be removed');
      assert.equal(getEventListeners(signal, 'abort').length, 0, 'the caller abort listener must be removed');
    }

    it('aborts a pending lookup immediately and ignores a late connected result', async () => {
      const lookup = deferredLookup();
      const controller = new AbortController();
      const reason = new Error('cancelled during lookup');
      const waiting = waitForLookup({ isConnected: () => lookup.promise }, controller.signal);
      const rejected = assert.rejects(waiting, error => error === reason);

      controller.abort(reason);
      await rejected;
      assertClean(controller.signal);
      lookup.resolve(true);
      await clock.tickAsync(0);
      assertClean(controller.signal);
    });

    it('times out an unresolved lookup and observes its late rejection', async () => {
      const lookup = deferredLookup();
      const controller = new AbortController();
      const waiting = waitForLookup({ isConnected: () => lookup.promise }, controller.signal);
      const rejected = assert.rejects(waiting, /did not register/);

      await clock.tickAsync(100);
      await rejected;
      assertClean(controller.signal);
      lookup.reject(new Error('late routing failure'));
      await clock.tickAsync(0);
      assertClean(controller.signal);
    });

    it('checks its own deadline cleanup while an unrelated background timer remains', async () => {
      const lookup = deferredLookup();
      const controller = new AbortController();
      const waiting = waitForLookup({ isConnected: () => lookup.promise }, controller.signal);
      const rejected = assert.rejects(waiting, /did not register/);
      const background = sinon.spy();
      const backgroundTimer = setTimeout(background, 1000);

      await clock.tickAsync(100);
      await rejected;
      assertClean(controller.signal);

      assert(!cleared.calledWith(backgroundTimer), 'Lookup cleanup must not cancel unrelated work');
      await clock.tickAsync(900);

      sinon.assert.calledOnce(background);
      lookup.reject(new Error('late routing failure'));
      await clock.tickAsync(0);
      assertClean(controller.signal);
    });

    it('rejects a true result delivered after the absolute deadline before the timer runs', async () => {
      const lookup = deferredLookup();
      const controller = new AbortController();
      const waiting = waitForLookup({ isConnected: () => lookup.promise }, controller.signal);
      const rejected = assert.rejects(waiting, /did not register/);

      clock.setSystemTime(100);
      lookup.resolve(true);
      await rejected;
      assertClean(controller.signal);
    });

    it('rejects cancellation concurrent with a true lookup result', async () => {
      const lookup = deferredLookup();
      const controller = new AbortController();
      const reason = new Error('cancelled alongside registration');
      const waiting = waitForLookup({ isConnected: () => lookup.promise }, controller.signal);
      const rejected = assert.rejects(waiting, error => error === reason);

      lookup.resolve(true);
      controller.abort(reason);
      await rejected;
      assertClean(controller.signal);
    });

    it('removes the deadline and caller listener after successful registration', async () => {
      const controller = new AbortController();

      await waitForLookup({ isConnected: async () => true }, controller.signal);
      assertClean(controller.signal);
    });

    it('removes the deadline and caller listener after a lookup rejection', async () => {
      const controller = new AbortController();
      const reason = new Error('routing unavailable');

      await assert.rejects(waitForLookup({ isConnected: async () => { throw reason; } },
        controller.signal), error => error === reason);
      assertClean(controller.signal);
    });

    it('clears the deadline when a router throws synchronously', async () => {
      const controller = new AbortController();
      const reason = new Error('routing threw');

      await assert.rejects(waitForLookup({ isConnected: () => { throw reason; } },
        controller.signal), error => error === reason);
      assertClean(controller.signal);
    });
  });
});
