import { personalContextScopes } from '../../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { ToolInvocationUpsertInput } from "../../../../../domain/models/tools/ToolInvocation.js";
import type { ToolInvocationDisplayValue } from "../../../../../domain/models/messages/Message.js";
import { WebRetrievalService } from "../../../../../application/services/web/WebRetrievalService.js";
import { DefaultToolInvocationService } from "../../../../services/tools/DefaultToolInvocationService.js";
import { ToolRegistry } from "../../registry/ToolRegistry.js";
import { WebTool } from "./WebTool.js";
import { projectWebResultDisplay } from "./WebResultDisplay.js";
import { presentOpenedPage } from "../../../../../domain/services/web/retrieval/WebCapturePolicy.js";

describe("managed web persisted activity display", () => {
  afterEach(() => sinon.restore());

  it('keeps a no-match find suggestion private while retaining compact source identity and empty match lines', () => {
    const display = projectWebResultDisplay({ sourceRef: 'source', url: 'https://example.com/', observedKind: 'extracted_page',
      matches: [], suggestedNextAction: { tool: 'web_find', arguments: { sourceRef: 'source', text: 'PRIVATE_QUERY_TOKEN' } } });

    expect(display).to.deep.equal({ sourceRef: 'source', url: 'https://example.com/', observedKind: 'extracted_page', matchLines: [] });
  });

  it('keeps discovery identity while omitting snippets and suggested actions from persisted activity', () => {
    const display = projectWebResultDisplay({ resultType: 'search_discovery', completionGuidance: 'TRUSTED_CONDITIONAL_GUIDANCE', results: [{
        sourceRef: 'source', url: 'https://example.com/', observedKind: 'search_result', observedAt: '2026-10-21T00:00:00Z',
        snippet: 'PRIVATE_SEARCH_PASSAGE', pageOpened: false, suggestedNextAction: { tool: 'web_open', arguments: { sourceRef: 'source' } },
      }] });

    expect(display).to.deep.equal({ results: [{ sourceRef: 'source', url: 'https://example.com/', observedKind: 'search_result',
        observedAt: '2026-10-21T00:00:00Z' }] });
    expect(JSON.stringify(display)).not.to.include('PRIVATE_');
    expect(JSON.stringify(display)).not.to.include('suggestedNextAction');
  });

  it('keeps compact opened identity while omitting page content and appended citation guidance from activity', () => {
    const opened = presentOpenedPage({ sourceRef: 'source', url: 'https://example.com/opened', observedKind: 'extracted_page',
      observedAt: '2026-10-21T00:00:00Z', content: 'PRIVATE_OPENED_PASSAGE', startLine: 1, endLine: 1, totalLines: 1,
      links: [{ id: 'link_1', url: 'https://example.com/outgoing', text: 'PRIVATE_LINK_TEXT' }] });
    const display = projectWebResultDisplay(opened);

    expect(display).to.deep.equal({ sourceRef: 'source', url: 'https://example.com/opened', observedKind: 'extracted_page',
      observedAt: '2026-10-21T00:00:00Z', startLine: 1, endLine: 1, totalLines: 1,
      links: [{ id: 'link_1', url: 'https://example.com/outgoing' }] });
    expect(JSON.stringify(display)).not.to.include('PRIVATE_');
    expect(JSON.stringify(display)).not.to.include('citation');
    expect(JSON.stringify(display)).not.to.include('pageOpened');
  });

  for (const enabled of [true, false]) it(`persists compact activity without passages when web enabled=${enabled}`, async () => {
    const config = sinon.createStubInstance(ConfigService);

    config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(true);
    config.getOptionalString.withArgs("integrations.tavily.apiKey").returns("fixture-key");

    const web = new WebTool(config, sinon.createStubInstance(WebRetrievalService));
    const functions = web.getFunctions().map(fn => ({ ...fn, isEnabled: enabled }));

    sinon.stub(web, "getFunctions").returns(functions);

    const registry = new ToolRegistry(config,
      [web],
      personalContextScopes);

    config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(enabled);
    config.getOptionalString.withArgs("integrations.tavily.apiKey").returns(enabled ? "fixture-key" : undefined);

    expect(Boolean(registry.findToolForFunction("web_open"))).to.equal(enabled);
    expect(registry.getAllSchemas()).to.have.length(enabled ? 4 : 0);

    const repository = {
      upsert: sinon.stub().callsFake(async (input: ToolInvocationUpsertInput) => ({ ...input, createdAt: new Date(), updatedAt: new Date() })),
      getById: sinon.stub().resolves(null), getByRunId: sinon.stub().resolves([]), getCompletedResults: sinon.stub().resolves([]),
      linkToMessageByRunId: sinon.stub().resolves(0), pruneProviderRefsForTerminalRuns: sinon.stub().resolves(0),
    };
    const media = {
      storeContentMedia: sinon.stub().resolves([]), storeBinaryMedia: sinon.stub().resolves(), resolveContentMedia: sinon.stub().resolves([]),
      storeStructuredMedia: sinon.stub().resolves(), resolveStructuredMedia: sinon.stub().resolves(),
      storeDisplayMedia: sinon.stub().callsFake(async (value: ToolInvocationDisplayValue | undefined) => value),
      resolveDisplayMedia: sinon.stub().resolves(), assertDurableContent: sinon.stub(), assertDurableStructuredMedia: sinon.stub(),
    };
    const service = new DefaultToolInvocationService(repository, registry, media);
    const call = { runId: "run", userId: "user", conversationId: "conversation", provider: "openai_responses", providerToolCallId: "call", functionName: "web_open", status: "completed" as const };
    const eventContent = await service.updateProviderToolInvocation({ ...call, rawResult: {
        sourceRef: "source", url: "https://example.com/", title: "Source", startLine: 1, endLine: 80,
        content: "PRIVATE_CAPTURE_PASSAGE", links: [{ id: "link_1", url: "https://example.com/next", text: "PRIVATE_LINK_PASSAGE" }],
      } });
    const findContent = await service.updateProviderToolInvocation({ ...call, functionName: "web_find", rawResult: {
        sourceRef: "source", matches: [{ line: 12, text: "PRIVATE_FIND_PASSAGE" }],
      } });

    expect(eventContent.displayResult?.value).to.deep.equal({
      sourceRef: "source", url: "https://example.com/", title: "Source", startLine: 1, endLine: 80,
      links: [{ id: "link_1", url: "https://example.com/next" }],
    });
    expect(findContent.displayResult?.value).to.deep.equal({ sourceRef: "source", matchLines: [12] });
    expect(JSON.stringify(repository.upsert.getCalls().map(call => call.args))).not.to.contain("PRIVATE_");
    expect(JSON.stringify([eventContent, findContent])).not.to.contain("PRIVATE_");
  });
});
