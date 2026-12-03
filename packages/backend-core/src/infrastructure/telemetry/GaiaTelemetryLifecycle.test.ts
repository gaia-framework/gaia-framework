import assert from 'node:assert/strict';
import sinon from 'sinon';
import { GaiaTelemetryLifecycle } from './GaiaTelemetryLifecycle.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function sdk() {
  return { start: sinon.stub().resolves(), shutdown: sinon.stub().resolves() };
}

describe('GaiaTelemetryLifecycle', () => {
  it('shares asynchronous initialization and shutdown across concurrent callers', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const creation = deferred<ReturnType<typeof sdk>>();
    const creating = deferred<void>();
    const create = sinon.stub().callsFake(() => { creating.resolve(); return creation.promise; });
    const first = lifecycle.initialize(create);
    const second = lifecycle.initialize(create);
    await creating.promise;
    const instance = sdk();
    creation.resolve(instance);
    await Promise.all([first, second, lifecycle.initialize(create)]);
    assert.equal(create.callCount, 1);
    assert.equal(instance.start.callCount, 1);
    await Promise.all([lifecycle.shutdown(), lifecycle.shutdown()]);
    assert.equal(instance.shutdown.callCount, 1);
  });

  it('waits for loading and starting before draining an early shutdown', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const creation = deferred<ReturnType<typeof sdk>>();
    const creating = deferred<void>();
    const started = deferred<void>();
    const start = deferred<void>();
    const instance = sdk();
    instance.start.callsFake(() => { started.resolve(); return start.promise; });
    const initialization = lifecycle.initialize(() => { creating.resolve(); return creation.promise; });
    await creating.promise;
    const stop = lifecycle.shutdown();
    creation.resolve(instance);
    await started.promise;
    assert.equal(instance.shutdown.called, false);
    start.resolve();
    await Promise.all([initialization, stop]);
    assert.equal(instance.shutdown.callCount, 1);
    const replacement = sdk();
    await lifecycle.initialize(async () => replacement);
    await lifecycle.shutdown();
    assert.equal(replacement.start.callCount, 1);
    assert.equal(replacement.shutdown.callCount, 1);
  });

  it('waits for an existing shutdown before starting one replacement', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const stopping = deferred<void>();
    const stopped = deferred<void>();
    const first = sdk();
    first.shutdown.callsFake(() => { stopping.resolve(); return stopped.promise; });
    await lifecycle.initialize(async () => first);
    const shutdown = lifecycle.shutdown();
    await stopping.promise;
    const replacement = sdk();
    const create = sinon.stub().resolves(replacement);
    const restart = lifecycle.initialize(create);
    const concurrent = lifecycle.initialize(create);
    assert.equal(create.called, false);
    stopped.resolve();
    await Promise.all([shutdown, restart, concurrent]);
    assert.equal(create.callCount, 1);
    assert.equal(replacement.start.callCount, 1);
    await lifecycle.shutdown();
    assert.equal(replacement.shutdown.callCount, 1);
  });

  it('retries a failed SDK load without retaining a failed initialization promise', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const failure = new Error('SDK load failed');
    const create = sinon.stub().rejects(failure);
    const results = [lifecycle.initialize(create), lifecycle.initialize(create)];
    await Promise.all(results.map(result => assert.rejects(result, error => error === failure)));
    assert.equal(create.callCount, 1);
    const replacement = sdk();
    await lifecycle.initialize(async () => replacement);
    await lifecycle.shutdown();
    assert.equal(replacement.start.callCount, 1);
    assert.equal(replacement.shutdown.callCount, 1);
  });

  it('cleans a failed start before retrying and preserves the start error', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const failed = sdk();
    const failure = new Error('SDK start failed');
    failed.start.rejects(failure);
    await assert.rejects(lifecycle.initialize(async () => failed), error => error === failure);
    assert.equal(failed.shutdown.callCount, 1);
    const replacement = sdk();
    await lifecycle.initialize(async () => replacement);
    await lifecycle.shutdown();
    assert.equal(failed.shutdown.callCount, 1);
    assert.equal(replacement.start.callCount, 1);
    assert.equal(replacement.shutdown.callCount, 1);
  });

  it('retains a failed cleanup for retry before creating a replacement', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const failed = sdk();
    const startFailure = new Error('SDK start failed');
    const cleanupFailure = new Error('SDK cleanup failed');
    failed.start.rejects(startFailure);
    failed.shutdown.onFirstCall().rejects(cleanupFailure);
    failed.shutdown.onSecondCall().resolves();
    await assert.rejects(lifecycle.initialize(async () => failed), error =>
      error instanceof AggregateError && error.errors[0] === startFailure && error.errors[1] === cleanupFailure);
    const replacement = sdk();
    await lifecycle.initialize(async () => {
      assert.equal(failed.shutdown.callCount, 2);
      return replacement;
    });
    await lifecycle.shutdown();
    assert.equal(replacement.start.callCount, 1);
    assert.equal(replacement.shutdown.callCount, 1);
  });

  it('retries a failed shutdown instead of stranding the SDK or starting a second instance', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const first = sdk();
    const failure = new Error('SDK shutdown failed');
    first.shutdown.onFirstCall().rejects(failure);
    first.shutdown.onSecondCall().resolves();
    await lifecycle.initialize(async () => first);
    await assert.rejects(lifecycle.shutdown(), error => error === failure);
    const replacement = sdk();
    await lifecycle.initialize(async () => {
      assert.equal(first.shutdown.callCount, 2);
      return replacement;
    });
    await lifecycle.shutdown();
    assert.equal(replacement.start.callCount, 1);
    assert.equal(replacement.shutdown.callCount, 1);
  });

  it('settles an early shutdown when initialization fails', async () => {
    const lifecycle = new GaiaTelemetryLifecycle();
    const started = deferred<void>();
    const start = deferred<void>();
    const instance = sdk();
    instance.start.callsFake(() => { started.resolve(); return start.promise; });
    const initialization = lifecycle.initialize(async () => instance);
    await started.promise;
    const stop = lifecycle.shutdown();
    const failure = new Error('SDK start failed');
    const rejected = assert.rejects(initialization, error => error === failure);
    start.reject(failure);
    await Promise.all([rejected, stop]);
    assert.equal(instance.shutdown.callCount, 1);
  });
});
