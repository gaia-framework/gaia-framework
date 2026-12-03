import { parseCombinedWorkerRoles } from "./combinedWorkerRoles.js";
import { expect } from "chai";
import sinon from "sinon";
import { createCombinedWorkerHostStarter } from "./startCombinedWorkerHost.js";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";

function stubWorkerHosts() {
  return {
    startRunsWorkerHost: sinon.stub().resolves(null),
    startSchedulerWorkerHost: sinon.stub().resolves(null),
    startUserEventsWorkerHost: sinon.stub().resolves(null),
    startWebhookWorkerHost: sinon.stub().resolves(null),
    startMaintenanceWorkerHost: sinon.stub().resolves(null),
    startMemoryIndexingWorkerHost: sinon.stub().resolves(null),
    startEmbeddingIndexingWorkerHost: sinon.stub().resolves(null),
    startConversationRecallIndexingWorkerHost: sinon.stub().resolves(null),
    startCodeReviewWorkerHost: sinon.stub().resolves(null),
    startConnectedDeviceEventEvaluationHost: sinon.stub().resolves(null),
    startConnectedDeviceLivenessHost: sinon.stub().resolves(null),
  };
}

describe("startCombinedWorkerHost", () => {
  it("returns null when no worker hosts are started", async () => {
    const start = createCombinedWorkerHostStarter(stubWorkerHosts());

    const result = await start();

    expect(result).to.be.null;
  });

  it("starts only assigned roles and reports their configured startup state", async () => {
    const dependencies = stubWorkerHosts();
    const embeddingHost = { stop: sinon.stub().resolves() };
    dependencies.startEmbeddingIndexingWorkerHost.resolves(embeddingHost);
    const start = createCombinedWorkerHostStarter(dependencies);
    const host = await start(parseCombinedWorkerRoles("embedding-indexing, memory-indexing"));

    expect(host?.roleStatus).to.deep.equal({ "embedding-indexing": "started", "memory-indexing": "disabled" });
    sinon.assert.notCalled(dependencies.startRunsWorkerHost);
    await host!.stop();
    sinon.assert.calledOnce(embeddingHost.stop);
  });

  it("keeps a disabled group observable and rejects malformed role assignments before startup", async () => {
    const dependencies = stubWorkerHosts();
    const start = createCombinedWorkerHostStarter(dependencies);
    const idle = await start(["code-review"]);
    expect(idle?.roleStatus).to.deep.equal({ "code-review": "disabled" });
    await idle!.stop();

    for (const invalid of ["", "runs,runs", "runs,", "runs,constructor", "missing"]) {
      expect(() => parseCombinedWorkerRoles(invalid)).to.throw("GAIA_WORKER_ROLES");
    }
    sinon.assert.notCalled(dependencies.startRunsWorkerHost);
  });

  it("stops all started worker hosts on shutdown", async () => {
    const runsHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const schedulerHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const webhookHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const maintenanceHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const codeReviewHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const livenessHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const start = createCombinedWorkerHostStarter({
      startRunsWorkerHost: sinon.stub().resolves(runsHost),
      startSchedulerWorkerHost: sinon.stub().resolves(schedulerHost),
      startUserEventsWorkerHost: sinon.stub().resolves(null),
      startWebhookWorkerHost: sinon.stub().resolves(webhookHost),
      startMaintenanceWorkerHost: sinon.stub().resolves(maintenanceHost),
      startMemoryIndexingWorkerHost: sinon.stub().resolves(null),
      startEmbeddingIndexingWorkerHost: sinon.stub().resolves(null),
      startConversationRecallIndexingWorkerHost: sinon.stub().resolves(null),
      startCodeReviewWorkerHost: sinon.stub().resolves(codeReviewHost),
      startConnectedDeviceEventEvaluationHost: sinon.stub().resolves(null),
      startConnectedDeviceLivenessHost: sinon.stub().resolves(livenessHost),
    });

    const host = await start();

    expect(host).to.not.be.null;
    await host!.stop();

    sinon.assert.calledOnce(runsHost.stop as sinon.SinonStub);
    sinon.assert.calledOnce(schedulerHost.stop as sinon.SinonStub);
    sinon.assert.calledOnce(webhookHost.stop as sinon.SinonStub);
    sinon.assert.calledOnce(maintenanceHost.stop as sinon.SinonStub);
    sinon.assert.calledOnce(codeReviewHost.stop as sinon.SinonStub);
    sinon.assert.calledOnce(livenessHost.stop as sinon.SinonStub);
  });

  it("stops already-started hosts if later startup fails", async () => {
    const runsHost: WorkerHostHandle = { stop: sinon.stub().resolves() };
    const failure = new Error("webhook boom");
    const start = createCombinedWorkerHostStarter({
      startRunsWorkerHost: sinon.stub().resolves(runsHost),
      startSchedulerWorkerHost: sinon.stub().resolves(null),
      startUserEventsWorkerHost: sinon.stub().resolves(null),
      startWebhookWorkerHost: sinon.stub().rejects(failure),
      startMaintenanceWorkerHost: sinon.stub().resolves(null),
      startMemoryIndexingWorkerHost: sinon.stub().resolves(null),
      startEmbeddingIndexingWorkerHost: sinon.stub().resolves(null),
      startConversationRecallIndexingWorkerHost: sinon.stub().resolves(null),
      startCodeReviewWorkerHost: sinon.stub().resolves(null),
      startConnectedDeviceEventEvaluationHost: sinon.stub().resolves(null),
      startConnectedDeviceLivenessHost: sinon.stub().resolves(null),
    });

    try {
      await start();
      expect.fail("Expected combined worker startup to fail");
    } catch (error: any) {
      expect(error).to.equal(failure);
    }

    sinon.assert.calledOnce(runsHost.stop as sinon.SinonStub);
  });

  it("waits for every worker host to settle when one shutdown fails", async () => {
    let finishSchedulerStop!: () => void;
    const runsHost: WorkerHostHandle = {
      stop: sinon.stub().rejects(new Error("runs stop failed")),
    };
    const schedulerHost: WorkerHostHandle = {
      stop: sinon.stub().returns(new Promise<void>(resolve => {
        finishSchedulerStop = resolve;
      })),
    };
    const start = createCombinedWorkerHostStarter({
      startRunsWorkerHost: sinon.stub().resolves(runsHost),
      startSchedulerWorkerHost: sinon.stub().resolves(schedulerHost),
      startUserEventsWorkerHost: sinon.stub().resolves(null),
      startWebhookWorkerHost: sinon.stub().resolves(null),
      startMaintenanceWorkerHost: sinon.stub().resolves(null),
      startMemoryIndexingWorkerHost: sinon.stub().resolves(null),
      startEmbeddingIndexingWorkerHost: sinon.stub().resolves(null),
      startConversationRecallIndexingWorkerHost: sinon.stub().resolves(null),
      startCodeReviewWorkerHost: sinon.stub().resolves(null),
      startConnectedDeviceEventEvaluationHost: sinon.stub().resolves(null),
      startConnectedDeviceLivenessHost: sinon.stub().resolves(null),
    });
    const host = await start();
    let stopped = false;
    const stopping = host!.stop().then(() => {
      stopped = true;
    });

    await Promise.resolve();
    expect(stopped).to.equal(false);
    finishSchedulerStop();
    await stopping;

    expect(stopped).to.equal(true);
    sinon.assert.calledOnce(runsHost.stop as sinon.SinonStub);
    sinon.assert.calledOnce(schedulerHost.stop as sinon.SinonStub);
  });
});
