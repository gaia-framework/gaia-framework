import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { ConversationRecallIndexingWorker } from "../../../core/application/services/conversation-recall/ConversationRecallIndexingWorker.js";
import { ConversationRecallIndexingWorkerImpl } from "../../../core/application/services/conversation-recall/ConversationRecallIndexingWorkerImpl.js";
import type { ConversationRecallSearchAppService } from "../../../core/application/services/conversation-recall/ConversationRecallSearchAppService.js";
import { ConversationRecallSearchAppServiceImpl } from "../../../core/application/services/conversation-recall/ConversationRecallSearchAppServiceImpl.js";
import type { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import {
  createConversationRecallIndexingWorkerHostStarter,
  type ConversationRecallIndexingWorkerHostDependencies,
} from "./startConversationRecallIndexingWorkerHost.js";

describe("startConversationRecallIndexingWorkerHost", () => {
  let sandbox: sinon.SinonSandbox;
  let clock: sinon.SinonFakeTimers;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let worker: sinon.SinonStubbedInstance<ConversationRecallIndexingWorker>;
  let search: sinon.SinonStubbedInstance<ConversationRecallSearchAppService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    clock = sandbox.useFakeTimers({ now: new Date("2026-01-01T00:00:00Z") });
    config = sandbox.createStubInstance(ConfigService);
    logger = sandbox.createStubInstance(WinstonLoggerService);
    worker = sandbox.createStubInstance(ConversationRecallIndexingWorkerImpl);
    search = sandbox.createStubInstance(ConversationRecallSearchAppServiceImpl);
    config.getOptionalBoolean.withArgs("conversationRecall.enabled").returns(true);
    config.getOptionalBoolean.withArgs("conversationRecall.indexing.enabled").returns(true);
    config.getOptional.withArgs("conversationRecall.indexing.hostMode").returns("inline");
    config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns("auto");
    config.getOptionalNumber.withArgs("conversationRecall.indexing.pollIntervalMs").returns(5_000);
    worker.runCycle.resolves({ reconciled: 0, conversationsClaimed: 0, lexicalPublished: 0, embeddingProjectionsReconciled: 0, embeddingsClaimed: 0, embeddingsCompleted: 0, semanticPublished: 0, failed: 0, staleCompletions: 0 });
    search.validateSemanticConfiguration.resolves(true);
  });

  afterEach(() => sandbox.restore());

  function dependencies(): ConversationRecallIndexingWorkerHostDependencies {
    return {
      initializeRuntime: sandbox.stub().resolves(),
      getConfigService: () => config,
      getLoggerService: () => logger,
      getWorker: () => worker,
      getSearchService: () => search,
    };
  }

  it("does not start when the feature, indexing, or selected host mode disables this host", async () => {
    const start = createConversationRecallIndexingWorkerHostStarter(dependencies());
    config.getOptionalBoolean.withArgs("conversationRecall.enabled").returns(false);
    expect(await start({ initializeRuntime: false, mode: "inline" })).to.be.null;
    config.getOptionalBoolean.withArgs("conversationRecall.enabled").returns(true);
    config.getOptional.withArgs("conversationRecall.indexing.hostMode").returns("disabled");
    expect(await start({ initializeRuntime: false, mode: "inline" })).to.be.null;
    sinon.assert.notCalled(worker.runCycle);
    sinon.assert.notCalled(search.validateSemanticConfiguration);
  });

  it("continues lexical indexing when semantic retrieval is unavailable in automatic mode", async () => {
    search.validateSemanticConfiguration.resolves(false);
    const start = createConversationRecallIndexingWorkerHostStarter(dependencies());

    const host = await start({ initializeRuntime: false, mode: "inline" });

    sinon.assert.calledOnce(search.validateSemanticConfiguration);
    sinon.assert.calledOnce(worker.runCycle);
    await host?.stop();
  });

  it("continues lexical indexing when semantic validation throws in automatic mode", async () => {
    search.validateSemanticConfiguration.rejects(new Error("provider unavailable"));
    const start = createConversationRecallIndexingWorkerHostStarter(dependencies());

    const host = await start({ initializeRuntime: false, mode: "inline" });

    sinon.assert.calledOnce(search.validateSemanticConfiguration);
    sinon.assert.calledOnce(worker.runCycle);
    sinon.assert.calledWith(logger.warn, sinon.match("lexical indexing will continue"), { errorType: "Error" });
    await host?.stop();
  });

  it("fails startup when required semantic configuration is invalid", async () => {
    config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns("required");
    search.validateSemanticConfiguration.rejects(new Error("embedding model unavailable"));
    const start = createConversationRecallIndexingWorkerHostStarter(dependencies());

    let failure: unknown;
    try {
      await start({ initializeRuntime: false, mode: "inline" });
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error).and.have.property("message", "embedding model unavailable");
    sinon.assert.notCalled(worker.runCycle);
  });

  it("runs immediately, polls without overlap, and stops cleanly", async () => {
    const start = createConversationRecallIndexingWorkerHostStarter(dependencies());
    const host = await start({ initializeRuntime: false, mode: "inline" });
    sinon.assert.calledOnce(worker.runCycle);
    await clock.tickAsync(5_000);
    sinon.assert.calledTwice(worker.runCycle);
    await host?.stop();
  });
});
