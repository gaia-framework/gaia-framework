import { expect } from "chai";
import sinon from "sinon";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import { RunEngine } from "../../domain/services/runs/RunEngine.js";
import { RunProcessingLeaseService } from "../../domain/services/runs/RunProcessingLeaseService.js";
import { InMemoryRunOrchestrator } from "./InMemoryRunOrchestrator.js";

describe("InMemoryRunOrchestrator", () => {
  function approvalFixture() {
    const input = {
      runId: 'run', userId: 'owner', conversationId: 'conversation', triggerMessageId: 'message',
      model: 'fixture', instructions: '', trimmedMessageHistory: [],
    };
    const startRun = sinon.stub().resolves();
    const lease = {
      durable: true, getLeaseDurationMs: () => 3_000, tryAcquire: sinon.stub().resolves(true),
      renew: sinon.stub().resolves(true), release: sinon.stub().resolves(),
    } satisfies RunProcessingLeaseService;
    const orchestrator = new InMemoryRunOrchestrator(
      { startRun, cancelRun: sinon.stub() },
      { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() },
      lease,
    );
    return { input, startRun, lease, orchestrator };
  }

  it("delivers a fast decision after the parking execution releases its lease", async () => {
    const { input, startRun, lease, orchestrator } = approvalFixture();
    let release!: () => void;
    startRun.onFirstCall().returns(new Promise<void>(resolve => { release = resolve; }));
    await orchestrator.dispatchRun(input);
    await orchestrator.dispatchRun(input, { approvalRequestId: 'decision' });
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledOnce(lease.tryAcquire);
    sinon.assert.calledOnce(startRun);

    release();
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledTwice(startRun);
    sinon.assert.calledTwice(lease.release);
    expect(lease.release.firstCall.calledBefore(lease.tryAcquire.secondCall)).to.equal(true);
    expect(startRun.secondCall.args[0].executionControl.approvalRequestId).to.equal('decision');
  });

  it("hands off once per decision after lease loss even if the old worker remains stuck", async () => {
    const { input, startRun, lease, orchestrator } = approvalFixture();
    const clock = sinon.useFakeTimers();
    let finishOriginal!: () => void;
    let finishDecision!: () => void;
    startRun.onFirstCall().returns(new Promise<void>(resolve => { finishOriginal = resolve; }));
    startRun.onSecondCall().returns(new Promise<void>(resolve => { finishDecision = resolve; }));
    lease.renew.onFirstCall().resolves(false);
    const dispatch = (approvalRequestId: string) => orchestrator.dispatchRun(input, { approvalRequestId });

    try {
      await orchestrator.dispatchRun(input);
      await dispatch('first');
      await dispatch('first');
      sinon.assert.calledOnce(lease.tryAcquire);
      await clock.tickAsync(1_000);

      expect(startRun.firstCall.args[0].executionControl.abortSignal.aborted).to.equal(true);
      sinon.assert.notCalled(lease.release);
      sinon.assert.calledTwice(lease.tryAcquire);
      sinon.assert.calledTwice(startRun);
      expect(startRun.secondCall.args[0].executionControl.approvalRequestId).to.equal('first');

      // The stale owner's late completion cannot clear its successor's slot.
      finishOriginal();
      await clock.tickAsync(0);
      await dispatch('first');
      await dispatch('second');
      await dispatch('second');
      await clock.tickAsync(0);
      sinon.assert.calledTwice(lease.tryAcquire);

      finishDecision();
      await clock.tickAsync(0);
      sinon.assert.calledThrice(lease.tryAcquire);
      sinon.assert.calledThrice(startRun);
      expect(startRun.thirdCall.args[0].executionControl.approvalRequestId).to.equal('second');
      expect(lease.release.secondCall.calledBefore(lease.tryAcquire.thirdCall)).to.equal(true);
    } finally {
      finishOriginal();
      finishDecision();
      await clock.tickAsync(0);
      clock.restore();
    }
  });

  it("allows recovery to retry a decision after another owner won the lease", async () => {
    const { input, startRun, lease, orchestrator } = approvalFixture();
    lease.tryAcquire.onFirstCall().resolves(false);
    const decision = { approvalRequestId: 'decision' };
    await orchestrator.dispatchRun(input, decision);
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.notCalled(startRun);
    sinon.assert.notCalled(lease.release);

    await orchestrator.dispatchRun(input, decision);
    await new Promise(resolve => setImmediate(resolve));
    sinon.assert.calledTwice(lease.tryAcquire);
    sinon.assert.calledOnce(startRun);
    sinon.assert.calledOnce(lease.release);
    expect(startRun.firstCall.args[0].executionControl.approvalRequestId).to.equal('decision');
  });

  it("logs only classified failure metadata when background execution fails", async () => {
    const runEngine = {
      startRun: sinon.stub().rejects(new Error("private provider response payload")),
    } as unknown as RunEngine;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } satisfies LoggerService;
    const leaseService = {
      getLeaseDurationMs: sinon.stub().returns(30_000),
      tryAcquire: sinon.stub().resolves(true),
      renew: sinon.stub().resolves(true),
      release: sinon.stub().resolves(),
    } satisfies RunProcessingLeaseService;
    const orchestrator = new InMemoryRunOrchestrator(
      runEngine,
      loggerService,
      leaseService,
    );

    await orchestrator.dispatchRun({
      runId: "run-1",
      userId: "user-1",
      conversationId: "conversation-1",
      triggerMessageId: "message-1",
      model: "openai/test",
      instructions: "Be helpful",
      trimmedMessageHistory: [],
    });
    await new Promise((resolve) => setImmediate(resolve));

    sinon.assert.calledOnce(loggerService.error);
    expect(loggerService.error.firstCall.args[1]).to.deep.equal({
      runId: "run-1",
      code: "ai_execution_failed",
      category: "unknown",
    });
    expect(JSON.stringify(loggerService.error.args)).not.to.contain(
      "private provider response payload",
    );
  });
});
