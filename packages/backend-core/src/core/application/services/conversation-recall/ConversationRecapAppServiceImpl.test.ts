import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import {
  ConversationRecapInvalidOutputError,
  ConversationRecapValidationError,
} from "../../../domain/models/conversation-recall/ConversationRecap.js";
import { KnexConversationRecallCanonicalRepository } from "../../../infrastructure/persistence/repositories/conversation-recall/KnexConversationRecallCanonicalRepository.js";
import { OpenAIConversationRecapGenerator } from "../../../infrastructure/ai/llm/providers/openai/responses/recap/OpenAIConversationRecapGenerator.js";
import { TelemetryMetricsService } from "../../../infrastructure/services/telemetry/TelemetryMetricsService.js";
import { ConversationRecallPreferenceAppServiceImpl } from "./ConversationRecallPreferenceAppServiceImpl.js";
import { ConversationRecapAppServiceImpl } from "./ConversationRecapAppServiceImpl.js";
import { hashConversationRecallText } from "../../../domain/services/conversation-recall/ConversationRecallPolicy.js";

describe("ConversationRecapAppServiceImpl", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const tokens = {
    count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
    truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
  };
  let repository: sinon.SinonStubbedInstance<KnexConversationRecallCanonicalRepository>;
  let preferences: sinon.SinonStubbedInstance<ConversationRecallPreferenceAppServiceImpl>;
  let generator: sinon.SinonStubbedInstance<OpenAIConversationRecapGenerator>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let metrics: sinon.SinonStubbedInstance<TelemetryMetricsService>;

  beforeEach(() => {
    repository = sinon.createStubInstance(KnexConversationRecallCanonicalRepository);
    preferences = sinon.createStubInstance(ConversationRecallPreferenceAppServiceImpl);
    generator = sinon.createStubInstance(OpenAIConversationRecapGenerator);
    config = sinon.createStubInstance(ConfigService);
    metrics = sinon.createStubInstance(TelemetryMetricsService);
    config.getOptionalBoolean.withArgs("conversationRecall.enabled").returns(true);
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(true);
    config.getOptionalBoolean.withArgs("conversationRecall.userDefaultEnabled").returns(true);
    config.getOptionalString.withArgs("conversationRecall.recap.model").returns("openai/gpt-5.6-terra");
    config.getOptionalNumber.withArgs("conversationRecall.recap.maximumConversations").returns(10);
    config.getOptionalNumber.withArgs("conversationRecall.recap.maximumInputTokens").returns(24_000);
    config.getOptionalNumber.withArgs("conversationRecall.recap.maximumOutputTokens").returns(4_000);
    config.getOptionalNumber.withArgs("conversationRecall.recap.maximumSerializedResultTokens").returns(6_000);
    preferences.isEnabled.resolves(true);
    generator.validateConfiguration.returns(undefined);
  });

  function createService() {
    return new ConversationRecapAppServiceImpl(
      repository,
      preferences,
      generator,
      tokens,
      { defaultSystemMessage: "System", memoryMessagePrefix: "Memory", conversationRecapInstructions: "Trusted recap policy" },
      config,
      metrics,
    );
  }

  function sourcePage(text = "Use redis-primary for Redis") {
    return {
      conversationId: "c1", title: "Redis fix", createdAt: now, lastActivityAt: now,
      messages: [{
        messageId: "m1", conversationId: "c1", sequence: 1, role: "user" as const,
        text, createdAt: now, contentHash: hashConversationRecallText(text),
      }],
    };
  }

  it("rejects missing and conflicting selection modes before source loading", async () => {
    await expect(createService().summarize({ userId: "u1" })).to.be.rejectedWith("exactly one");
    await expect(createService().summarize({ userId: "u1", recentCount: 1, conversationIds: ["c1"] })).to.be.rejectedWith("exactly one");
    sinon.assert.notCalled(repository.getRecapSourcePage);
  });

  it("does no source or provider work when deployment or user recall is disabled", async () => {
    config.getOptionalBoolean.withArgs("conversationRecall.enabled").returns(false);
    await expect(createService().summarize({ userId: "u1", recentCount: 1 })).to.be.rejected;
    config.getOptionalBoolean.withArgs("conversationRecall.enabled").returns(true);
    preferences.isEnabled.resolves(false);
    await expect(createService().summarize({ userId: "u1", recentCount: 1 })).to.be.rejected;
    sinon.assert.notCalled(repository.getRecentConversations);
    sinon.assert.notCalled(generator.generate);
  });

  it("returns an empty grounded result without a provider call", async () => {
    repository.getRecapSourcePage.resolves({ ...sourcePage(), messages: [] });
    const result = await createService().summarize({ userId: "u1", conversationIds: ["c1"] });
    expect(result).to.include({ truncated: false });
    expect(result.claims).to.deep.equal([]);
    sinon.assert.notCalled(generator.generate);
  });

  it("generates, validates, reauthorizes, and returns exact canonical citations", async () => {
    const source = sourcePage();
    repository.getRecapSourcePage.resolves(source);
    generator.generate.resolves({
      envelope: { claims: [{ text: "Redis used redis-primary.", citations: [{ messageId: "m1", quote: "redis-primary" }] }], conflicts: [] },
    });
    repository.revalidateRecapSources.resolves([{ ...source, messages: source.messages }]);
    const result = await createService().summarize({ userId: "u1", conversationIds: ["c1"], focus: " Redis hostname " });
    expect(result.claims[0].citations[0]).to.include({ conversationId: "c1", conversationTitle: "Redis fix", quote: "redis-primary" });
    sinon.assert.calledOnce(repository.revalidateRecapSources);
    expect(generator.generate.firstCall.args[0].evidence).to.include('"focus":"Redis hostname"');
    const evidence = generator.generate.firstCall.args[0].evidence;
    sinon.assert.calledWith(
      metrics.recordHistogram,
      "gaia.conversation_recap.input_tokens",
      tokens.count(`Trusted recap policy\n\n${evidence}`),
    );
  });

  it("applies one normalized source date range to selection, evidence, and revalidation", async () => {
    const source = sourcePage();
    const dateFrom = new Date("2026-01-01T00:00:00Z");
    const dateTo = new Date("2026-01-01T23:59:59Z");
    repository.getRecapSourcePage.resolves(source);
    generator.generate.resolves({
      envelope: { claims: [{ text: "Redis used redis-primary.", citations: [{ messageId: "m1", quote: "redis-primary" }] }], conflicts: [] },
    });
    repository.revalidateRecapSources.resolves([{ ...source, messages: source.messages }]);

    const result = await createService().summarize({
      userId: "u1",
      conversationIds: ["c1"],
      dateFrom,
      dateTo,
    });

    sinon.assert.calledWithMatch(repository.getRecapSourcePage, { dateFrom, dateTo });
    sinon.assert.calledWithMatch(repository.revalidateRecapSources, { dateFrom, dateTo });
    expect(generator.generate.firstCall.args[0].evidence).to.include(
      '"sourceDateRange":{"dateFrom":"2026-01-01T00:00:00.000Z","dateTo":"2026-01-01T23:59:59.000Z"}',
    );
    expect(result.sourceDateRange).to.deep.equal({ dateFrom, dateTo });
  });

  it("rejects invalid or reversed date ranges before canonical source loading", async () => {
    await expect(createService().summarize({
      userId: "u1",
      conversationIds: ["c1"],
      dateFrom: new Date("invalid"),
    })).to.be.rejectedWith(ConversationRecapValidationError, "dateFrom must be a valid date");
    await expect(createService().summarize({
      userId: "u1",
      conversationIds: ["c1"],
      dateFrom: new Date("2026-01-02T00:00:00Z"),
      dateTo: new Date("2026-01-01T00:00:00Z"),
    })).to.be.rejectedWith(ConversationRecapValidationError, "dateFrom must not be after dateTo");
    sinon.assert.notCalled(repository.getRecapSourcePage);
    sinon.assert.notCalled(generator.generate);
  });

  it("retries one deterministically invalid proposal and fails closed on stale evidence", async () => {
    const source = sourcePage();
    repository.getRecapSourcePage.resolves(source);
    generator.generate.onFirstCall().resolves({
      envelope: { claims: [{ text: "Bad", citations: [{ messageId: "m1", quote: "fabricated" }] }], conflicts: [] },
    });
    generator.generate.onSecondCall().resolves({
      envelope: { claims: [{ text: "Good", citations: [{ messageId: "m1", quote: "redis-primary" }] }], conflicts: [] },
    });
    repository.revalidateRecapSources.resolves(null);
    await expect(createService().summarize({ userId: "u1", conversationIds: ["c1"] })).to.be.rejected;
    sinon.assert.calledTwice(generator.generate);
    expect(generator.generate.secondCall.args[0].correction).to.include("exact quotes");
  });

  it("uses the same single correction retry for malformed structured output", async () => {
    const source = sourcePage();
    repository.getRecapSourcePage.resolves(source);
    generator.generate.onFirstCall().rejects(new ConversationRecapInvalidOutputError());
    generator.generate.onSecondCall().resolves({ envelope: { claims: [], conflicts: [] } });
    repository.revalidateRecapSources.resolves([{ ...source, messages: [] }]);

    await createService().summarize({ userId: "u1", conversationIds: ["c1"] });

    sinon.assert.calledTwice(generator.generate);
    expect(generator.generate.secondCall.args[0].correction).to.equal("Use only supplied message IDs and exact quotes copied from their evidence text.");
    const retryEvidence = generator.generate.secondCall.args[0].evidence;
    sinon.assert.calledWith(
      metrics.recordHistogram,
      "gaia.conversation_recap.input_tokens",
      tokens.count(`Trusted recap policy\n\nCorrection for this retry: Use only supplied message IDs and exact quotes copied from their evidence text.\n\n${retryEvidence}`),
    );
  });

  it("fails the whole explicit request when one conversation is unavailable", async () => {
    repository.getRecapSourcePage.onFirstCall().resolves(sourcePage());
    repository.getRecapSourcePage.onSecondCall().resolves(null);
    await expect(createService().summarize({ userId: "u1", conversationIds: ["c1", "foreign"] })).to.be.rejected;
    sinon.assert.notCalled(generator.generate);
  });

  it("deduplicates explicit IDs while preserving their first-seen order", async () => {
    repository.getRecapSourcePage.callsFake(async input => ({
      ...sourcePage(),
      conversationId: input.conversationId,
      title: input.conversationId,
      messages: [],
    }));

    await createService().summarize({ userId: "u1", conversationIds: [" c2 ", "c1", "c2"] });

    expect(repository.getRecapSourcePage.callCount).to.equal(2);
    expect(repository.getRecapSourcePage.firstCall.args[0].conversationId).to.equal("c2");
    expect(repository.getRecapSourcePage.secondCall.args[0].conversationId).to.equal("c1");
  });

  it("uses recent conversations in deterministic repository order", async () => {
    repository.getRecentConversations.resolves({ conversations: [
      { conversationId: "c2", title: "Two", createdAt: now, lastActivityAt: now },
      { conversationId: "c1", title: "One", createdAt: now, lastActivityAt: now },
    ] });
    repository.getRecapSourcePage.callsFake(async input => ({ ...sourcePage(), conversationId: input.conversationId, title: input.conversationId, messages: [] }));
    await createService().summarize({ userId: "u1", recentCount: 2 });
    expect(repository.getRecapSourcePage.firstCall.args[0].conversationId).to.equal("c2");
    expect(repository.getRecapSourcePage.secondCall.args[0].conversationId).to.equal("c1");
  });

  it("preserves actionable validation errors", async () => {
    await expect(createService().summarize({ userId: "u1", conversationIds: ["c1"], focus: "\u0000" }))
      .to.be.rejectedWith(ConversationRecapValidationError);
  });
});
