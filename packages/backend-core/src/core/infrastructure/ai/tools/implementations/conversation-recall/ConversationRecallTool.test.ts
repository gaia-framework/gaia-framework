import { personalContextScopes } from '../../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { ConversationHistoryQueryAppServiceImpl } from "../../../../../application/services/conversation-recall/ConversationHistoryQueryAppServiceImpl.js";
import { ConversationRecallSearchAppServiceImpl } from "../../../../../application/services/conversation-recall/ConversationRecallSearchAppServiceImpl.js";
import type { ConversationRecapAppService } from "../../../../../application/services/conversation-recall/ConversationRecapAppService.js";
import { ConversationRecallValidationError } from "../../../../../domain/models/conversation-recall/ConversationRecall.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { TelemetryMetricsService } from "../../../../services/telemetry/TelemetryMetricsService.js";
import { ConversationRecallTool } from "./ConversationRecallTool.js";
import { ConversationRecallToolService } from "./ConversationRecallToolService.js";

describe("ConversationRecallTool", () => {
  const makeRecapService = () => ({ summarize: sinon.stub() }) as unknown as ConversationRecapAppService;

  it("passes the active conversation to search as an exclusion", async () => {
    const search = sinon.stub().resolves({ results: [], resultCount: 0, mode: "lexical" });
    const service = { search } as unknown as ConversationRecallToolService;
    const tool = new ConversationRecallTool(service, sinon.createStubInstance(ConfigService));
    const searchFunction = tool.getFunctions().find(item => item.schema.name === "search_conversations");

    expect(searchFunction).to.not.be.undefined;
    await searchFunction!.handler({ query: "redis hostname" }, "user-1", "current-conversation");

    sinon.assert.calledOnceWithExactly(
      search,
      { query: "redis hostname" },
      "user-1",
      "current-conversation",
      undefined,
    );
  });

  it("exposes summarize_conversations only when recap is enabled", () => {
    const service = { summarize: sinon.stub() } as unknown as ConversationRecallToolService;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(false);
    const tool = new ConversationRecallTool(service, config);
    expect(tool.getSchemas().map(schema => schema.name)).to.not.include("summarize_conversations");
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(true);
    expect(tool.getSchemas().map(schema => schema.name)).to.include("summarize_conversations");
  });

  it("requires explicit conversation IDs in the recap tool schema", () => {
    const service = { summarize: sinon.stub() } as unknown as ConversationRecallToolService;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(true);
    const tool = new ConversationRecallTool(service, config);
    const schema = tool.getSchemas().find(candidate => candidate.name === "summarize_conversations");

    expect(schema?.parameters?.required).to.deep.equal(["conversationIds"]);
    expect(schema?.parameters?.properties).to.have.property("conversationIds");
    expect(schema?.parameters?.properties).to.not.have.property("recentCount");
    expect(schema?.parameters?.properties.conversationIds).to.include({ minItems: 1, maxItems: 10 });
    expect(schema?.parameters?.properties).to.have.property("dateFrom");
    expect(schema?.parameters?.properties).to.have.property("dateTo");
    expect(schema?.description).to.include("requested set exceeds 10");
    expect(schema?.description).to.include("Never combine multiple bounded recap calls");
  });

  it("forwards only supported recap arguments to the application service", async () => {
    const searchService = sinon.createStubInstance(ConversationRecallSearchAppServiceImpl);
    const historyService = sinon.createStubInstance(ConversationHistoryQueryAppServiceImpl);
    const recapService = makeRecapService();
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const config = sinon.createStubInstance(ConfigService);
    const metrics = sinon.createStubInstance(TelemetryMetricsService);
    const tokens = { count: (text: string) => text.length, truncate: (text: string, maximum: number) => text.slice(0, maximum) };
    (recapService.summarize as sinon.SinonStub).resolves({ claims: [], conflicts: [] });
    const service = new ConversationRecallToolService(searchService,
      historyService,
      recapService,
      logger,
      config,
      tokens,
      metrics,
      personalContextScopes);
    await service.summarize({
      conversationIds: ["c1"],
      focus: "Redis",
      dateFrom: "2026-07-15T00:00:00-04:00",
      dateTo: "2026-07-15T23:59:59.999-04:00",
      recentCount: 1,
    } as {
      conversationIds: readonly string[];
      focus?: string;
      dateFrom?: string;
      dateTo?: string;
    }, "user-1");
    sinon.assert.calledOnceWithExactly(recapService.summarize as sinon.SinonStub, {
      contextScope: { version: 1, mode: "default", projectId: null },
      userId: "user-1",
      conversationIds: ["c1"],
      focus: "Redis",
      dateFrom: new Date("2026-07-15T00:00:00-04:00"),
      dateTo: new Date("2026-07-15T23:59:59.999-04:00"),
    });
  });

  it("exposes deterministic date-window selection and preserves bounded-block guidance", () => {
    const service = { getRecent: sinon.stub() } as unknown as ConversationRecallToolService;
    const tool = new ConversationRecallTool(service, sinon.createStubInstance(ConfigService));
    const schema = tool.getSchemas().find(candidate => candidate.name === "get_recent_conversations");

    expect(schema?.parameters?.properties).to.have.property("dateFrom");
    expect(schema?.parameters?.properties).to.have.property("dateTo");
    expect(schema?.description).to.include("same date bounds");
    expect(schema?.description).to.include("nextCursor");
  });

  it("describes every recall date bound as a timezone-aware ISO-8601 instant", () => {
    const service = {} as ConversationRecallToolService;
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs("conversationRecall.recap.enabled").returns(true);
    const schemas = new ConversationRecallTool(service, config).getSchemas();

    for (const name of ["search_conversations", "get_recent_conversations", "summarize_conversations"]) {
      const schema = schemas.find(candidate => candidate.name === name);
      expect(schema, `${name} schema`).to.not.be.undefined;
      for (const field of ["dateFrom", "dateTo"]) {
        expect(schema?.parameters?.properties[field]?.description, `${name}.${field}`)
          .to.include("timezone-aware ISO-8601");
      }
    }
  });

  it("returns actionable date validation errors without calling application services", async () => {
    const searchService = sinon.createStubInstance(ConversationRecallSearchAppServiceImpl);
    const historyService = sinon.createStubInstance(ConversationHistoryQueryAppServiceImpl);
    const recapService = makeRecapService();
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const config = sinon.createStubInstance(ConfigService);
    const metrics = sinon.createStubInstance(TelemetryMetricsService);
    const tokens = { count: (text: string) => text.length, truncate: (text: string, maximum: number) => text.slice(0, maximum) };
    const service = new ConversationRecallToolService(searchService,
      historyService,
      recapService,
      logger,
      config,
      tokens,
      metrics,
      personalContextScopes);

    expect(await service.getRecent({ dateFrom: "2026-07-15" }, "user-1"))
      .to.deep.equal({ error: "dateFrom must be a timezone-aware ISO-8601 instant" });
    expect(await service.summarize({
      conversationIds: ["c1"],
      dateFrom: "2026-07-16T00:00:00Z",
      dateTo: "2026-07-15T00:00:00Z",
    }, "user-1")).to.deep.equal({ error: "dateFrom must not be after dateTo" });
    sinon.assert.notCalled(historyService.getRecent);
    sinon.assert.notCalled(recapService.summarize as sinon.SinonStub);
  });

  it("translates trusted working-context coverage into the recall application contract", async () => {
    const searchService = sinon.createStubInstance(ConversationRecallSearchAppServiceImpl);
    const historyService = sinon.createStubInstance(ConversationHistoryQueryAppServiceImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const config = sinon.createStubInstance(ConfigService);
    const metrics = sinon.createStubInstance(TelemetryMetricsService);
    const tokens = {
      count: (text: string) => text.length,
      truncate: (text: string, maximum: number) => text.slice(0, maximum),
    };
    searchService.search.resolves({ results: [], resultCount: 0, mode: "lexical" });
    const service = new ConversationRecallToolService(searchService,
      historyService,
      makeRecapService(),
      logger,
      config,
      tokens,
      metrics,
      personalContextScopes);

    await service.search(
      { query: "redis hostname" },
      "user-1",
      "conversation-1",
      {
        userId: "user-1",
        conversation: {
          id: "conversation-1",
          workingContext: { messageIds: ["message-9", "message-10"] },
        },
      },
    );

    sinon.assert.calledOnceWithMatch(searchService.search, {
      userId: "user-1",
      query: "redis hostname",
      activeContext: {
        conversationId: "conversation-1",
        workingContextMessageIds: ["message-9", "message-10"],
      },
    });
    sinon.assert.calledWith(metrics.incrementCounter, "gaia.conversation_recall.search.active_context.known");
  });

  it("serializes an explicit bounded result without internal projection metadata", async () => {
    const searchService = sinon.createStubInstance(ConversationRecallSearchAppServiceImpl);
    const historyService = sinon.createStubInstance(ConversationHistoryQueryAppServiceImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const config = sinon.createStubInstance(ConfigService);
    const metrics = sinon.createStubInstance(TelemetryMetricsService);
    const tokens = {
      count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
      truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
    };
    config.getOptionalNumber.withArgs("conversationRecall.search.maxSerializedResultTokens").returns(55);
    const makeResult = (id: string) => ({
      conversationId: id,
      title: `Conversation ${id}`,
      startSequence: 1,
      endSequence: 1,
      startedAt: new Date("2026-01-01T00:00:00Z"),
      endedAt: new Date("2026-01-01T00:00:00Z"),
      messages: [{
        messageId: `${id}-message`,
        sequence: 1,
        role: "assistant" as const,
        text: Array.from({ length: 30 }, (_, index) => `word${index}`).join(" "),
        createdAt: new Date("2026-01-01T00:00:00Z"),
        excerpted: true,
        sourceStartOffset: 100,
        sourceEndOffset: 300,
      }],
      tokenCount: 40,
    });
    searchService.search.resolves({ results: [makeResult("one"), makeResult("two")], resultCount: 2, mode: "hybrid" });
    const service = new ConversationRecallToolService(searchService,
      historyService,
      makeRecapService(),
      logger,
      config,
      tokens,
      metrics,
      personalContextScopes);

    const result = await service.search({ query: "What hostname fixed Redis?" }, "user-1");
    const unmatched = await service.search({ query: "Which account?", requiredTerms: ["personal"] }, "user-1");
    expect(unmatched).to.include({ decision: "no_evidence", resultCount: 0 });
    expect(JSON.stringify(unmatched)).not.to.contain("word1");
    const translated = await service.search({ query: "cuenta", translatedQuery: "account", scopeLiterals: ["personal"] }, "user-1");
    expect(translated).to.include({ decision: "no_evidence", resultCount: 0 });
    expect(await service.search({ query: "chat", translatedQuery: "a".repeat(257) }, "user-1")).to.have.property("error");
    const labeled = await service.search({ query: "word1 private design-42", requiredTerms: ["word1"] }, "user-1");
    expect(labeled).to.include({ decision: "no_evidence", resultCount: 0 });
    expect(JSON.stringify(labeled)).not.to.contain("word1");
    const serialized = JSON.stringify(result);
    expect(tokens.count(serialized)).to.be.at.most(55);
    expect(serialized).to.not.contain("tokenCount");
    expect(serialized).to.not.contain("sourceStartOffset");
    expect(result).to.include({ truncated: true, omittedResultCount: 1, resultCount: 1 });
  });

  it("returns sanitized cursor validation errors without reporting an infrastructure outage", async () => {
    const searchService = sinon.createStubInstance(ConversationRecallSearchAppServiceImpl);
    const historyService = sinon.createStubInstance(ConversationHistoryQueryAppServiceImpl);
    const logger = sinon.createStubInstance(WinstonLoggerService);
    const config = sinon.createStubInstance(ConfigService);
    const metrics = sinon.createStubInstance(TelemetryMetricsService);
    const tokens = {
      count: (text: string) => text.split(/\s+/u).filter(Boolean).length,
      truncate: (text: string, maximum: number) => text.split(/\s+/u).slice(0, maximum).join(" "),
    };
    historyService.getHistory.rejects(new ConversationRecallValidationError("Invalid conversation history cursor"));
    const service = new ConversationRecallToolService(searchService,
      historyService,
      makeRecapService(),
      logger,
      config,
      tokens,
      metrics,
      personalContextScopes);

    const result = await service.getHistory({ conversationId: "conversation-1", cursor: "tampered" }, "user-1");

    expect(result).to.deep.equal({ error: "Invalid conversation history cursor" });
  });
});
