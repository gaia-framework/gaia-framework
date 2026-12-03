import { expect } from 'chai';
import sinon from 'sinon';
import { DelayedError } from 'bullmq';
import { deferRunJobUntilTransportReady } from './startRunWorker.js';

describe('Run worker execution transport readiness', () => {
  it('admits work when the Run event transport is ready', async () => {
    const job = { moveToDelayed: sinon.stub().resolves() };

    await deferRunJobUntilTransportReady(job, 'lock-token', () => true);

    sinon.assert.notCalled(job.moveToDelayed);
  });

  it('defers unready delivery with its lock token using BullMQ neutral delayed control flow', async () => {
    const clock = sinon.useFakeTimers({ now: 5_000 });

    try {
      const job = { moveToDelayed: sinon.stub().resolves() };
      let failure: unknown;

      try { await deferRunJobUntilTransportReady(job, 'lock-token', () => false); }
      catch (error) { failure = error; }

      expect(failure).to.be.instanceOf(DelayedError);
      sinon.assert.calledOnceWithExactly(job.moveToDelayed, 6_000, 'lock-token');
      await deferRunJobUntilTransportReady(job, 'next-lock-token', () => true);

      sinon.assert.calledOnce(job.moveToDelayed);
    } finally { clock.restore(); }
  });

  it('does not swallow a lost queue lock or pretend an unavailable job was deferred', async () => {
    const lostLock = new Error('Missing key for job');
    const job = { moveToDelayed: sinon.stub().rejects(lostLock) };
    let failure: unknown;

    try { await deferRunJobUntilTransportReady(job, 'expired-token', () => false); }
    catch (error) { failure = error; }

    expect(failure).to.equal(lostLock);
  });
});
