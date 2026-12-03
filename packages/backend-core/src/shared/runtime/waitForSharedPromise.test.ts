import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { waitForSharedPromise } from './waitForSharedPromise.js';

describe('waitForSharedPromise', () => {
  it('returns the original promise when no cancellation signal is supplied', async () => {
    const promise = Promise.resolve({ value: 42 });

    assert.equal(waitForSharedPromise(promise), promise);
    assert.deepEqual(await promise, { value: 42 });
  });

  it('lets cancellation win before an already settled promise is observed', async () => {
    const controller = new AbortController();
    const reason = new Error('Caller cancelled before promise reaction');
    const waiting = waitForSharedPromise(Promise.resolve(42), controller.signal);

    controller.abort(reason);

    await assert.rejects(waiting, error => error === reason);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });

  it('observes a shared rejection even when this caller was already aborted', async () => {
    const controller = new AbortController();
    controller.abort('caller cancelled');
    let rejectShared!: (reason: Error) => void;
    const shared = new Promise<number>((_resolve, reject) => { rejectShared = reject; });
    const waiting = waitForSharedPromise(shared, controller.signal);

    await assert.rejects(waiting, error => error === controller.signal.reason);
    rejectShared(new Error('Shared operation failed later'));
    await new Promise<void>(resolve => setImmediate(resolve));

    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });
});
