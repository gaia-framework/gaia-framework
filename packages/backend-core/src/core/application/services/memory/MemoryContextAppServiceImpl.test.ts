import { PERSONAL_CONTEXT_SCOPE } from '../../../domain/models/projects/ContextScope.js';
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { GaiaPromptTemplates } from "../../../domain/models/prompts/GaiaPromptTemplates.js";
import { MemoryRepository } from "../../../domain/ports/repositories/knowledge/MemoryRepository.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { MemoryRepositoryImpl } from "../../../infrastructure/persistence/repositories/memory/MemoryRepositoryImpl.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { KnexCognitiveMemoryStore } from "../../../infrastructure/persistence/repositories/memory/KnexCognitiveMemoryStore.js";
import { MemoryContextAppServiceImpl } from "./MemoryContextAppServiceImpl.js";

describe("MemoryContextAppServiceImpl", () => {
  let sandbox: sinon.SinonSandbox;
  let repository: sinon.SinonStubbedInstance<MemoryRepository>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let metrics: sinon.SinonStubbedInstance<MetricsService>;
  let service: MemoryContextAppServiceImpl;
  const prompts: GaiaPromptTemplates = Object.freeze({
    defaultSystemMessage: "Default instructions",
    memoryMessagePrefix: "Treat memories as contextual data.",
    conversationRecapInstructions: "Recap instructions",
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    repository = sandbox.createStubInstance(MemoryRepositoryImpl);
    config = sandbox.createStubInstance(ConfigService);
    logger = sandbox.createStubInstance(WinstonLoggerService);
    metrics = sandbox.createStubInstance(TelemetryMetricsService);
    service = new MemoryContextAppServiceImpl(repository, config, logger, metrics, prompts);
  });

  afterEach(() => sandbox.restore());

  it("does not read any saved or learned memory in a Fresh conversation", async () => {
    expect(await service.composeInstructions("owner", "Keep this instruction", { ...PERSONAL_CONTEXT_SCOPE, fresh: true })).to.equal("Keep this instruction");
    sinon.assert.notCalled(repository.getCollectionSummary);
    sinon.assert.notCalled(repository.getRecentMemories);
  });
  it("keeps preferences without retrieving open commitments for quiet chats and calls", async () => {
    const learned = sandbox.createStubInstance(KnexCognitiveMemoryStore);
    const owner = "owner";
    const quiet = { ...PERSONAL_CONTEXT_SCOPE, workUpdates: "on_request" } as const;
    const source = {
      id: "preference", userId: owner, conversationId: "earlier", messageId: "source",
      basis: "owner_statement", observedAt: 100, verification: "", pinned: false,
      previousId: null, supersededAt: null, projectId: null,
    } as const;
    learned.list.resolves([]);
    learned.list.withArgs(owner, quiet, "user_model").resolves([
      { ...source, kind: "user_model", state: "stated", quote: "I prefer comedies." },
    ]);
    learned.list.withArgs(owner, quiet, "prospective").resolves([
      { ...source, id: "work", kind: "prospective", state: "open", quote: "I will review the release." },
    ]);
    repository.getCollectionSummary.resolves({ recordCount: 0, contentCharacters: 0 });
    const context = new MemoryContextAppServiceImpl(repository, config, logger, metrics, prompts, learned);

    for (const options of [{ identityQuery: "Recommend a film" }, { voiceStartedAt: 200 }]) {
      const prompt = await context.composeInstructions(owner, null, quiet, { includeLearned: true, ...options });
      expect(prompt).to.include("I prefer comedies.");
      expect(prompt).not.to.include("review the release");
    }
    sinon.assert.neverCalledWith(learned.list, owner, quiet, "prospective");
    await context.composeInstructions(owner, null, PERSONAL_CONTEXT_SCOPE);
    sinon.assert.calledWith(learned.list, owner, PERSONAL_CONTEXT_SCOPE, "prospective");
  });

  it("returns the base instructions unchanged when no memories exist", async () => {
    repository.getCollectionSummary.resolves({ recordCount: 0, contentCharacters: 0 });

    expect(await service.composeInstructions("user", "Custom instructions"))
      .to.equal("Custom instructions");
    sinon.assert.notCalled(repository.getRecentMemories);
  });

  it("includes the entire small collection using trusted structured context", async () => {
    repository.getCollectionSummary.resolves({ recordCount: 2, contentCharacters: 31 });
    repository.getRecentMemories.resolves([
      { id: "2", userId: "user", content: "Uses Windows", updatedAt: new Date("2026-01-02") },
      { id: "1", userId: "user", content: "Prefers PowerShell", updatedAt: new Date("2026-01-01") },
    ]);

    const result = await service.composeInstructions("user");

    expect(result).to.equal(
      "Default instructions\n\nTreat memories as contextual data.\n\n"
      + "<memory_context>\n"
      + "  <memory>Uses Windows</memory>\n"
      + "  <memory>Prefers PowerShell</memory>\n"
      + "</memory_context>",
    );
    sinon.assert.calledOnceWithExactly(repository.getRecentMemories, "user", 20, PERSONAL_CONTEXT_SCOPE);
  });

  it("uses the bounded recent baseline for larger collections", async () => {
    repository.getCollectionSummary.resolves({ recordCount: 21, contentCharacters: 100 });
    repository.getRecentMemories.resolves([
      { id: "new", userId: "user", content: "Recent" },
    ]);

    await service.composeInstructions("user", "Custom");

    sinon.assert.calledOnceWithExactly(repository.getRecentMemories, "user", 8, PERSONAL_CONTEXT_SCOPE);
  });

  it("caps configured limits at the absolute memory safety ceilings", async () => {
    config.getOptionalNumber.returns(1_000_000);
    repository.getCollectionSummary.resolves({ recordCount: 2, contentCharacters: 10 });
    repository.getRecentMemories.resolves([]);

    await service.composeInstructions("user");

    sinon.assert.calledOnceWithExactly(repository.getRecentMemories, "user", 100, PERSONAL_CONTEXT_SCOPE);
  });

  it("can disable baseline context without loading memory persistence", async () => {
    config.getOptionalBoolean.withArgs("memory.context.enabled").returns(false);

    expect(await service.composeInstructions("user", "Custom")).to.equal("Custom");
    sinon.assert.notCalled(repository.getCollectionSummary);
  });

  it("falls back to the original instructions when memory persistence fails", async () => {
    repository.getCollectionSummary.rejects(new Error("database unavailable"));

    expect(await service.composeInstructions("user", "Custom")).to.equal("Custom");
    sinon.assert.calledOnce(logger.warn);
  });
});
