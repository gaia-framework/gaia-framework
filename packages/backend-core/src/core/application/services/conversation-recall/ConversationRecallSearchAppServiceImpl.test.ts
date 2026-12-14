import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { EmbeddingServiceImpl } from "../../../domain/services/memory/EmbeddingServiceImpl.js";
import { KnexConversationRecallCanonicalRepository } from "../../../infrastructure/persistence/repositories/conversation-recall/KnexConversationRecallCanonicalRepository.js";
import { KnexConversationRecallSearchRepository } from "../../../infrastructure/persistence/repositories/conversation-recall/KnexConversationRecallSearchRepository.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { ConversationRecallPreferenceAppServiceImpl } from "./ConversationRecallPreferenceAppServiceImpl.js";
import { ConversationRecallSearchAppServiceImpl } from "./ConversationRecallSearchAppServiceImpl.js";
import type { ConversationRecallChunk, ConversationRecallResult } from "../../../domain/models/conversation-recall/ConversationRecall.js";

use(chaiAsPromised);

describe("ConversationRecallSearchAppServiceImpl", () => {
  const sandbox = sinon.createSandbox();
  const tokens = {
    count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
    truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
  };

  afterEach(() => sandbox.restore());

  for (const mode of ["auto", "required"] as const) {
    it(`keeps lexical-only searches local even when semantic mode is ${mode}`, async () => {
      const search = sandbox.createStubInstance(KnexConversationRecallSearchRepository);
      const preferences = sandbox.createStubInstance(ConversationRecallPreferenceAppServiceImpl);
      const embeddings = sandbox.createStubInstance(EmbeddingServiceImpl);
      const config = sandbox.createStubInstance(ConfigService);
      preferences.isEnabled.resolves(true);
      config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns(mode);
      search.searchLexical.onFirstCall().resolves([]);
      search.searchLexical.onSecondCall().rejects(new Error("database unavailable"));
      const service = new ConversationRecallSearchAppServiceImpl(
        search,
        sandbox.createStubInstance(KnexConversationRecallCanonicalRepository),
        preferences,
        embeddings,
        config,
        sandbox.createStubInstance(WinstonLoggerService),
        sandbox.createStubInstance(TelemetryMetricsService),
        tokens,
      );
      const input = {
        userId: "user-1",
        query: "private checklist",
        dateFrom: new Date("2026-01-02T00:00:00Z"),
        identityAssistantId: "assistant-1",
        lexicalOnly: true,
      };

      expect((await service.search(input)).mode).to.equal("lexical");
      sinon.assert.calledOnceWithMatch(search.searchLexical, {
        userId: input.userId,
        identityAssistantId: input.identityAssistantId,
        dateFrom: input.dateFrom,
        query: input.query,
      });
      await expect(service.search(input)).to.be.rejectedWith("Conversation recall search is temporarily unavailable");
      sinon.assert.notCalled(embeddings.createEmbedding);
      sinon.assert.notCalled(embeddings.embedInSpace);
      sinon.assert.notCalled(search.searchSemantic);
    });
  }

  it("reports an outage when lexical search fails and semantic search is disabled", async () => {
    const searchRepository = sandbox.createStubInstance(KnexConversationRecallSearchRepository);
    const canonicalRepository = sandbox.createStubInstance(KnexConversationRecallCanonicalRepository);
    const preferences = sandbox.createStubInstance(ConversationRecallPreferenceAppServiceImpl);
    const embeddings = sandbox.createStubInstance(EmbeddingServiceImpl);
    const config = sandbox.createStubInstance(ConfigService);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const metrics = sandbox.createStubInstance(TelemetryMetricsService);
    preferences.isEnabled.resolves(true);
    config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns("disabled");
    searchRepository.searchLexical.rejects(new Error("database unavailable"));
    const service = new ConversationRecallSearchAppServiceImpl(
      searchRepository,
      canonicalRepository,
      preferences,
      embeddings,
      config,
      logger,
      metrics,
      tokens,
    );

    await expect(service.search({ userId: "user-1", query: "deployment decision" }))
      .to.be.rejectedWith("Conversation recall search is temporarily unavailable");
    sinon.assert.notCalled(embeddings.createEmbedding);
    sinon.assert.notCalled(canonicalRepository.hydrateCandidate);
  });

  it("passes the active conversation exclusion to candidate retrieval", async () => {
    const searchRepository = sandbox.createStubInstance(KnexConversationRecallSearchRepository);
    const canonicalRepository = sandbox.createStubInstance(KnexConversationRecallCanonicalRepository);
    const preferences = sandbox.createStubInstance(ConversationRecallPreferenceAppServiceImpl);
    const embeddings = sandbox.createStubInstance(EmbeddingServiceImpl);
    const config = sandbox.createStubInstance(ConfigService);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const metrics = sandbox.createStubInstance(TelemetryMetricsService);
    preferences.isEnabled.resolves(true);
    config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns("disabled");
    searchRepository.searchLexical.resolves([]);
    const service = new ConversationRecallSearchAppServiceImpl(
      searchRepository,
      canonicalRepository,
      preferences,
      embeddings,
      config,
      logger,
      metrics,
      tokens,
    );

    await service.search({
      userId: "user-1",
      query: "redis hostname",
      activeContext: { conversationId: "current-conversation" },
    });

    sinon.assert.calledOnceWithMatch(searchRepository.searchLexical, {
      userId: "user-1",
      query: "redis hostname",
      activeContext: { conversationId: "current-conversation" },
    });
  });

  it("keeps separate ranked excerpts while removing only duplicated source spans", async () => {
    const searchRepository = sandbox.createStubInstance(KnexConversationRecallSearchRepository);
    const canonicalRepository = sandbox.createStubInstance(KnexConversationRecallCanonicalRepository);
    const preferences = sandbox.createStubInstance(ConversationRecallPreferenceAppServiceImpl);
    const embeddings = sandbox.createStubInstance(EmbeddingServiceImpl);
    const config = sandbox.createStubInstance(ConfigService);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const metrics = sandbox.createStubInstance(TelemetryMetricsService);
    preferences.isEnabled.resolves(true);
    config.getOptional.withArgs("conversationRecall.search.semantic.mode").returns("disabled");
    const chunk = (id: string, startOffset: number, endOffset: number): ConversationRecallChunk => ({
      id,
      conversationId: "conversation-1",
      title: "Overlap",
      body: "body",
      embeddingText: "embedding",
      startSequence: 1,
      endSequence: 1,
      timestamp: new Date("2026-01-01T00:00:00Z"),
      tokenCount: 10,
      contentHash: id.padEnd(64, "0").slice(0, 64),
      sources: [{
        messageId: "message-1",
        conversationId: "conversation-1",
        sequence: 1,
        role: "assistant",
        text: "",
        timestamp: new Date("2026-01-01T00:00:00Z"),
        contentHash: "a".repeat(64),
        startOffset,
        endOffset,
      }],
      chunkerVersion: 2,
      projectionSchemaVersion: 2,
      extractionPolicyVersion: 1,
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    searchRepository.searchLexical.resolves([
      { chunk: chunk("chunk-1", 0, 20), rank: 1, score: 1, source: "lexical" },
      { chunk: chunk("chunk-2", 10, 33), rank: 2, score: 0.9, source: "lexical" },
    ]);
    const result = (text: string, start: number, end: number, excerpted: boolean): ConversationRecallResult => ({
      conversationId: "conversation-1",
      title: "Overlap",
      startSequence: 1,
      endSequence: 1,
      startedAt: new Date("2026-01-01T00:00:00Z"),
      endedAt: new Date("2026-01-01T00:00:00Z"),
      messages: [{
        messageId: "message-1",
        sequence: 1,
        role: "assistant",
        text,
        createdAt: new Date("2026-01-01T00:00:00Z"),
        excerpted,
        sourceStartOffset: start,
        sourceEndOffset: end,
      }],
      tokenCount: 5,
    });
    canonicalRepository.hydrateCandidate.onFirstCall().resolves(result("0123456789ABCDEFGHIJ", 0, 20, false));
    canonicalRepository.hydrateCandidate.onSecondCall().resolves(result("ABCDEFGHIJ   abcdefghij", 10, 33, true));
    const service = new ConversationRecallSearchAppServiceImpl(
      searchRepository, canonicalRepository, preferences, embeddings, config, logger, metrics, tokens,
    );

    const output = await service.search({ userId: "user-1", query: "overlap" });
    expect(output.results).to.have.length(2);
    expect(output.results[0].messages[0]).to.include({ text: "0123456789ABCDEFGHIJ", excerpted: false });
    expect(output.results[1].messages[0]).to.include({ text: "abcdefghij", excerpted: true, sourceStartOffset: 23, sourceEndOffset: 33 });
  });
});
