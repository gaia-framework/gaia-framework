import { expect } from "chai";
import sinon from "sinon";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import { RunEngine } from "../../domain/services/runs/RunEngine.js";
import { RunProcessingLeaseService } from "../../domain/services/runs/RunProcessingLeaseService.js";
import { InMemoryRunOrchestrator } from "./InMemoryRunOrchestrator.js";

describe("InMemoryRunOrchestrator", () => {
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
