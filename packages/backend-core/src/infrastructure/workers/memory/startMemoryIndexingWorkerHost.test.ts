import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { MemoryIndexingWorker } from "../../../core/application/services/memory/MemoryIndexingWorker.js";
import { MemoryIndexingWorkerImpl } from "../../../core/application/services/memory/MemoryIndexingWorkerImpl.js";
import { MemorySearchAppService } from "../../../core/application/services/memory/MemorySearchAppService.js";
import { MemorySearchAppServiceImpl } from "../../../core/application/services/memory/MemorySearchAppServiceImpl.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import {
  createMemoryIndexingWorkerHostStarter,
  MemoryIndexingWorkerHostDependencies,
} from "./startMemoryIndexingWorkerHost.js";

describe("startMemoryIndexingWorkerHost", () => {
  let sandbox: sinon.SinonSandbox;
  let clock: sinon.SinonFakeTimers;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let worker: sinon.SinonStubbedInstance<MemoryIndexingWorker>;
  let search: sinon.SinonStubbedInstance<MemorySearchAppService>;

  const dependencies = (): MemoryIndexingWorkerHostDependencies => ({
    initializeRuntime: sandbox.stub().resolves(),
    getConfigService: () => config,
    getLoggerService: () => logger,
    getWorker: () => worker,
    getSearchService: () => search,
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    clock = sandbox.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    config = sandbox.createStubInstance(ConfigService);
    logger = sandbox.createStubInstance(WinstonLoggerService);
    worker = sandbox.createStubInstance(MemoryIndexingWorkerImpl);
    search = sandbox.createStubInstance(MemorySearchAppServiceImpl);
    config.getOptionalBoolean.withArgs("memory.indexing.enabled").returns(true);
    config.getOptional.withArgs("memory.indexing.hostMode").returns("inline");
    config.getOptionalString.withArgs("memory.search.semantic.mode").returns("auto");
    config.getOptionalNumber.withArgs("memory.indexing.pollIntervalMs").returns(5_000);
    search.validateSemanticConfiguration.resolves(true);
    worker.runCycle.resolves({ reconciled: 0, claimed: 0, completed: 0, failed: 0, staleCompletions: 0 });
  });

  afterEach(() => sandbox.restore());

  it("does not start when indexing is disabled or another host mode owns it", async () => {
    const start = createMemoryIndexingWorkerHostStarter(dependencies());
    config.getOptionalBoolean.withArgs("memory.indexing.enabled").returns(false);
    expect(await start({ initializeRuntime: false, mode: "inline" })).to.be.null;
    sinon.assert.notCalled(search.validateSemanticConfiguration);

    config.getOptionalBoolean.withArgs("memory.indexing.enabled").returns(true);
    config.getOptional.withArgs("memory.indexing.hostMode").returns("dedicated-worker");
    expect(await start({ initializeRuntime: false, mode: "inline" })).to.be.null;
    sinon.assert.notCalled(search.validateSemanticConfiguration);
  });

  it("keeps auto-mode indexing stopped when the embedding model is unavailable", async () => {
    search.validateSemanticConfiguration.resolves(false);
    const start = createMemoryIndexingWorkerHostStarter(dependencies());

    expect(await start({ initializeRuntime: false, mode: "inline" })).to.be.null;
    sinon.assert.notCalled(worker.runCycle);
  });

  it("runs immediately, polls, and stops cleanly", async () => {
    const start = createMemoryIndexingWorkerHostStarter(dependencies());
    const host = await start({ initializeRuntime: false, mode: "inline" });

    sinon.assert.calledOnce(worker.runCycle);
    await clock.tickAsync(5_000);
    sinon.assert.calledTwice(worker.runCycle);
    await host?.stop();
  });

  it("propagates required semantic configuration failures during startup", async () => {
    search.validateSemanticConfiguration.rejects(new Error("model unavailable"));
    const start = createMemoryIndexingWorkerHostStarter(dependencies());

    let failure: unknown;
    try {
      await start({ initializeRuntime: false, mode: "inline" });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error).and.have.property("message", "model unavailable");
  });
});
