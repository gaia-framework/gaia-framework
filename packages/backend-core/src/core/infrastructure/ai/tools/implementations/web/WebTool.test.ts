import { rejects } from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { WebRetrievalService } from "../../../../../application/services/web/WebRetrievalService.js";
import { WebTool } from "./WebTool.js";

describe("WebTool", () => {
  const context = { userId: "user", runId: "run", conversation: { id: "conversation" }, invocation: { providerToolCallId: "call", toolInvocationId: "invocation", functionName: "web_search" } };
  const create = () => {
    const config = sinon.createStubInstance(ConfigService);
    const service = sinon.createStubInstance(WebRetrievalService);
    const tool = new WebTool(config, service);

    return { config, service, tool };
  };

  afterEach(() => sinon.restore());

  it('compacts only model navigation after the application service returns its full authorized result', async () => {
    const { tool, service } = create();
    const page = { resultType: 'opened_page', sourceRef: '00000000-0000-4000-8000-000000000001',
      url: 'https://example.org/read', content: 'Exact shown evidence.',
      links: [{ id: 'link_1', url: 'https://example.org/target', text: 'Target' }] };

    service.open.resolves(page);
    service.followLink.resolves(page);

    for (const [name, args] of [['web_open', { url: page.url }],
    ['web_follow_link', { sourceRef: page.sourceRef, linkId: 'link_1' }]] as const) {
      const result = await tool.handle(name, args, 'user', 'conversation', context) as typeof page;

      expect(result.content).to.equal(page.content);
      expect(result.url).to.equal(page.url);
      expect(result.links).to.deep.equal([{ id: 'link_1', text: 'Target' }]);
      expect(page.links[0].url).to.equal('https://example.org/target');
    }

    sinon.assert.calledWithExactly(service.followLink, page.sourceRef, 'link_1', context);
  });

  it("stays disabled despite the global tool default unless explicitly enabled and configured", () => {
    const { tool, config } = create();

    config.getOptionalBoolean.withArgs("tools.defaults.enabled").returns(true);

    expect(tool.getEnabledOverride()).to.equal(false);
    config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(true);

    expect(tool.getEnabledOverride()).to.equal(false);
    config.getOptionalString.withArgs("integrations.tavily.apiKey").returns("fixture-key");

    expect(tool.getEnabledOverride()).to.equal(true);
    expect(tool.getSchemas().map(schema => schema.name)).to.deep.equal(["web_search", "web_open", "web_find", "web_follow_link"]);
  });

  it("strictly validates search ranges and only passes normalized bounded arguments", async () => {
    const { tool, service } = create();

    await tool.handle("web_search", { query: " query ", includeDomains: ["EXAMPLE.COM"] }, "user", "conversation", context);

    sinon.assert.calledWith(service.search, { query: "query", topic: "general", searchDepth: "basic", maxResults: 5, includeDomains: ["example.com"] }, context);

    for (const argumentsValue of [
      { query: "q", extra: true }, { query: "q", maxResults: 11 }, { query: "q", startDate: "2026-02-30" },
      { query: "q", startDate: "2026-10-20", endDate: "2026-10-01" }, { query: "q", includeDomains: ["https://example.com"] },
      { query: "q", startDate: "2026-10-20", endDate: "2026-10-20" },
      { query: "q", filterByLanguage: true }, { query: "q", language: "" },
      { query: "q", language: "es/docs" }, { query: "q", language: "es", filterByLanguage: "true" },
      { query: "q", filterByPublishedDate: true },
    ]) await rejects(tool.handle("web_search", argumentsValue, "user", "conversation", context));

    sinon.assert.calledOnce(service.search);
  });

  it('accepts explicit parent-bound refinements without injecting defaults or permitting filter overrides', async () => {
    const { tool, service } = create();

    await tool.handle('web_search', { query: ' Array map ', basedOnInvocationId: 'ti_original-search' }, 'user', 'conversation', context);

    sinon.assert.calledWithExactly(service.search, { query: 'Array map', basedOnInvocationId: 'ti_original-search' }, context);

    for (const extra of [{ language: 'en' }, { filterByLanguage: false }, { topic: 'general' }, { maxResults: 5 },
    { includeDomains: [] }, { searchDepth: 'basic' }, { basedOnInvocationId: '' }]) {
      await rejects(tool.handle('web_search', { query: 'Array map', basedOnInvocationId: 'ti_original-search', ...extra }, 'user', 'conversation', context));
    }

    sinon.assert.calledOnce(service.search);
  });

  it('describes scoped recorded-link continuation without claiming linked targets were read', () => {
    const { tool } = create();

    for (const name of ['web_search', 'web_open', 'web_follow_link']) {
      const schema = tool.getSchemas().find(item => item.name === name)!;

      expect(schema.description).to.include('related');
      expect(schema.description).to.include('recorded link');
      expect(schema.description).to.include('target');
      expect(schema.description).to.include('snippet-only');
      expect(schema.description).to.include('Run limits');
    }
  });

  it('describes substantive search terms and separate domain constraints without rewriting queries or dispatching', () => {
    const { tool, service } = create();
    const schema = tool.getSchemas().find(item => item.name === 'web_search')!;
    const properties = schema.parameters!.properties!;

    expect(properties.query.description).to.include('substantive');
    expect(properties.query.description).to.include('preserving required filters');
    expect(properties.includeDomains.description).to.include('hostnames');
    expect(properties.includeDomains.description).to.include('content terms');
    sinon.assert.notCalled(service.search);
  });

  it('exposes independent-call and empty-result scope rules on the actual search schema and filter arguments', () => {
    const { tool, service } = create();
    const schema = tool.getSchemas().find(item => item.name === 'web_search')!;
    const properties = schema.parameters!.properties!;

    expect(schema.description).to.include('independent');
    expect(schema.description).to.include('omitting an optional filter removes it');
    expect(schema.description).to.include('searchConstraints');
    expect(schema.description).to.include('Empty results do not authorize');
    expect(properties.query.description).to.include('searchConstraints');
    expect(properties.filterByLanguage.description).to.include('every independent call');
    expect(properties.filterByPublishedDate.description).to.include('Parent-bound refinements omit');
    expect(properties.excludeDomains.description).to.include('Repeat');
    sinon.assert.notCalled(service.search);
  });

  it('accepts the published German-language example through the real argument handler', async () => {
    const { tool, service } = create();
    const schema = tool.getSchemas().find(item => item.name === 'web_search')!;
    const description = schema.parameters!.properties!.language.description!;
    const example = /Example: (\{[^}]+\})/u.exec(description);

    expect(example, 'tool schema must provide an executable source-language example').to.not.be.null;

    const args: unknown = JSON.parse(example![1]);

    await tool.handle('web_search', args, 'user', 'conversation', context);

    expect(service.search.firstCall.args[0]).to.include({ language: 'de', filterByLanguage: true });
    expect(service.search.firstCall.args[0].query).to.be.a('string').and.not.to.equal('');
  });

  it('preserves explicitly copied refinement constraints and does not silently inherit them for a different search', async () => {
    const { tool, service } = create();
    const constraints = { topic: 'news', searchDepth: 'basic', maxResults: 3, language: 'de', filterByLanguage: true,
      includeDomains: ['example.org'], excludeDomains: ['excluded.example.org'],
      startDate: '2026-10-23', endDate: '2026-10-24', filterByPublishedDate: false };

    service.search.resolves({ results: [], searchConstraints: constraints });

    const result = await tool.handle('web_search', { query: 'Ausführlicher Begriff', ...constraints }, 'user', 'conversation', context) as {
      searchConstraints: typeof constraints;
    };

    await tool.handle('web_search', { query: 'Begriff', ...result.searchConstraints }, 'user', 'conversation', context);

    expect(service.search.secondCall.args[0]).to.deep.equal({ query: 'Begriff', ...constraints });
    await tool.handle('web_search', { query: 'A different requested subject' }, 'user', 'conversation', context);

    expect(service.search.thirdCall.args[0]).to.deep.equal({ query: 'A different requested subject', topic: 'general', searchDepth: 'basic', maxResults: 5 });
  });

  it("passes explicit source-language and strict date filtering without inferring a locale from query paths", async () => {
    const { tool, service } = create();

    await tool.handle("web_search", {
      query: "site:developer.mozilla.org/es/docs método map", language: " ES ", filterByLanguage: true,
      startDate: "2026-10-20", endDate: "2026-10-21", filterByPublishedDate: true,
    }, "user", "conversation", context);

    expect(service.search.firstCall.args[0]).to.include({
      language: "es", filterByLanguage: true, filterByPublishedDate: true,
      startDate: "2026-10-20", endDate: "2026-10-21",
    });
  });

  it("accepts a one-day search using distinct adjacent dates", async () => {
    const { tool, service } = create();

    await tool.handle("web_search", { query: "today's science news", startDate: "2026-10-20", endDate: "2026-10-21" }, "user", "conversation", context);

    sinon.assert.calledOnce(service.search);
    expect(service.search.firstCall.args[0]).to.include({ startDate: "2026-10-20", endDate: "2026-10-21" });
  });

  it("rejects model-supplied identities, ambiguous open arguments and forged context", async () => {
    const { tool, service } = create();

    for (const args of [{}, { url: "https://example.com/", sourceRef: "aaaa0000-0000-4000-8000-000000000000" }, { url: "https://example.com/", toolInvocationId: "forged" }]) {
      await rejects(tool.handle("web_open", args, "user", "conversation", context));
    }

    await rejects(tool.handle("web_open", { url: "https://example.com/" }, "user", "conversation"), /web_requires_durable_run/);
    await rejects(tool.handle("web_open", { url: "https://example.com/" }, "other", "conversation", context), /web_requires_durable_run/);

    sinon.assert.notCalled(service.open);
  });
});
