import { expect } from "chai";
import sinon from "sinon";
import { executeWithRunProcessingLease } from "./executeWithRunProcessingLease.js";

describe("executeWithRunProcessingLease", () => {
  let sandbox: sinon.SinonSandbox;
  let loggerService: any;
  let metricsService: any;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    };
    metricsService = {
      incrementCounter: sandbox.stub(),
    };
  });

  afterEach(() => {
    sandbox.restore();
  });

  it('uses a distinct trusted durable lease identity for every execution on the same host', async () => {
    const tryAcquire = sandbox.stub().resolves(true);
    const release = sandbox.stub().resolves();
    const identities: Array<string | undefined> = [];

    for (let attempt = 0; attempt < 2; attempt += 1) {
      await executeWithRunProcessingLease({
        runId: 'run-1', ownerId: 'host-1', loggerService, source: 'test',
        runProcessingLeaseService: {
          durable: true, getLeaseDurationMs: () => 3_000, tryAcquire,
          renew: sandbox.stub().resolves(true), release,
        },
        work: async control => { identities.push(control.leaseOwnerId); },
      });
    }

    expect(identities[0]).to.match(/^host-1:/);
    expect(identities[1]).not.to.equal(identities[0]);
    sinon.assert.calledWith(tryAcquire, 'run-1', identities[0]);
    sinon.assert.calledWith(release, 'run-1', identities[0]);
  });

  it("skips work when the lease cannot be acquired", async () => {
    const work = sandbox.stub().resolves();
    const release = sandbox.stub().resolves();

    const executed = await executeWithRunProcessingLease({
      runId: "run-1",
      ownerId: "owner-1",
      loggerService,
      metricsService,
      source: "test",
      runProcessingLeaseService: {
        getLeaseDurationMs: () => 3_000,
        tryAcquire: sandbox.stub().resolves(false),
        renew: sandbox.stub().resolves(true),
        release,
      },
      work,
    });

    expect(executed).to.equal(false);
    sinon.assert.notCalled(work);
    sinon.assert.notCalled(release);
    sinon.assert.calledWith(metricsService.incrementCounter, "run_lease_acquire_failed_total", 1, sinon.match.object);
  });

  it('stops renewing a lost lease even when the previous worker has not returned', async () => {
    const clock = sandbox.useFakeTimers();
    const renew = sandbox.stub().resolves(true);
    renew.onFirstCall().rejects(new Error('database unavailable'));
    await executeWithRunProcessingLease({
      runId: 'blocked', ownerId: 'worker', loggerService, source: 'test',
      runProcessingLeaseService: {
        getLeaseDurationMs: () => 3_000, tryAcquire: sandbox.stub().resolves(true),
        renew, release: sandbox.stub().resolves(),
      },
      work: async control => {
        await clock.tickAsync(5_000);
        expect(control.abortSignal?.aborted).to.equal(true);
        sinon.assert.calledOnce(renew);
      },
    });
  });

  it("renews while running, exposes lease loss to work, and releases in finally", async () => {
    const clock = sandbox.useFakeTimers({ now: new Date("2026-03-23T00:00:00Z") });
    const renew = sandbox.stub();

    renew.onCall(0).resolves(true);
    renew.onCall(1).resolves(false);
    renew.resolves(false);

    const release = sandbox.stub().resolves();
    const observations: Array<boolean | string | null> = [];

    const executed = await executeWithRunProcessingLease({
      runId: "run-1",
      ownerId: "owner-1",
      loggerService,
      metricsService,
      source: "test",
      runProcessingLeaseService: {
        getLeaseDurationMs: () => 3_000,
        tryAcquire: sandbox.stub().resolves(true),
        renew,
        release,
      },
      work: async (executionControl) => {
        expect(executionControl.abortSignal?.aborted).to.equal(false);
        observations.push(executionControl.shouldContinue());
        await clock.tickAsync(1_000);
        observations.push(executionControl.shouldContinue());
        await clock.tickAsync(1_000);
        observations.push(executionControl.shouldContinue());
        observations.push(executionControl.getStopReason());

        expect(executionControl.abortSignal?.aborted).to.equal(true);
        expect(executionControl.abortSignal?.reason).to.equal('lease_lost');
      },
    });

    expect(executed).to.equal(true);
    expect(observations).to.deep.equal([true, true, false, "lease_lost"]);
    sinon.assert.calledTwice(renew);
    sinon.assert.calledOnce(release);
    sinon.assert.calledWith(metricsService.incrementCounter, "run_lease_lost_total", 1, sinon.match.object);
  });
});
