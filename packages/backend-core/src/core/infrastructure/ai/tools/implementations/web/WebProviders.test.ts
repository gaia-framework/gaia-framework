import { expect } from "chai";
import { rejects } from "node:assert/strict";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { OperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";
import { TavilyWebProvider } from "./TavilyWebProvider.js";
import { FirecrawlWebProvider } from "./FirecrawlWebProvider.js";
import { WebProviderError } from "./WebProviderHttp.js";

describe("managed web providers", () => {
  afterEach(() => sinon.restore());

  function config() {
    const value = sinon.createStubInstance(ConfigService);

    value.getOptionalString.withArgs("integrations.tavily.apiKey").returns("test-tavily-secret");
    value.getOptionalString.withArgs("integrations.firecrawl.apiKey").returns("test-firecrawl-secret");

    return value;
  }

  it("sends supported search filters with bounded options and omits unsafe results", async () => {
    const fetch = sinon.stub(globalThis, "fetch").resolves(Response.json({ results: [
        { url: "https://example.com/article", title: "Article", content: "Evidence", published_date: "Tue, 20 Oct 2026 15:00:00 GMT" },
        { url: "http://127.0.0.1/", title: "Private", content: "Hidden" },
      ] }));
    const result = await new TavilyWebProvider(config()).search({
      query: "current news", topic: "news", searchDepth: "basic", maxResults: 5,
      includeDomains: ["example.com"], excludeDomains: ["excluded.com"], startDate: "2026-10-01", endDate: "2026-10-20",
      language: "es", filterByLanguage: true, filterByPublishedDate: true,
    });
    const [url, init] = fetch.firstCall.args as [string, RequestInit];

    expect(url).to.equal("https://api.tavily.com/search");
    expect(init.redirect).to.equal("error");
    expect(JSON.parse(String(init.body))).to.include({ search_depth: "basic", max_results: 5, topic: "news", start_date: "2026-10-01", end_date: "2026-10-20", language: "es", filter_by_language: true, filter_by_published_date: true, include_answer: false, auto_parameters: false });
    expect(JSON.parse(String(init.body))).to.have.property("include_published_date", true);
    expect(JSON.parse(String(init.body))).to.have.property("include_favicon", true);
    expect(result).to.deep.equal([{ url: "https://example.com/article", title: "Article", content: "Evidence", providerReportedDate: "Tue, 20 Oct 2026 15:00:00 GMT" }]);
  });

  it("preserves source text and omits unavailable provider date estimates", async () => {
    sinon.stub(globalThis, "fetch").resolves(Response.json({ results: [
        { url: "https://example.com/unknown", content: "Unknown date", published_date: null },
        { url: "https://example.com/missing", content: "Missing date" },
      ] }));

    const result = await new TavilyWebProvider(config()).search({ query: "news", topic: "news", searchDepth: "basic", maxResults: 2 });

    expect(result.map(document => document.content)).to.deep.equal(["Unknown date", "Missing date"]);
    expect(result.every(document => !("providerReportedDate" in document))).to.equal(true);
  });

  it('retains provider-supplied search icons and ignores bad optional metadata without losing pages', async () => {
    sinon.stub(globalThis, 'fetch').resolves(Response.json({ results: [
        { url: 'https://example.com/docs/page', content: 'Valid', favicon: '/favicon.ico' },
        { url: 'https://example.com/no-icon', content: 'Missing' },
        { url: 'https://example.com/private-icon', content: 'Unsafe', favicon: 'https://127.0.0.1/icon' },
        { url: 'https://example.com/bad-icon', content: 'Malformed', favicon: { url: 'not a string' } },
      ] }));

    const result = await new TavilyWebProvider(config()).search({ query: 'test', topic: 'general', searchDepth: 'basic', maxResults: 4 });

    expect(result).to.have.length(4);
    expect(result[0]).to.have.property('faviconUrl', 'https://example.com/favicon.ico');
    expect(result.slice(1).every(document => !('faviconUrl' in document))).to.equal(true);
  });

  it('preserves an extraction icon when Tavily supplies one without requiring it', async () => {
    sinon.stub(globalThis, 'fetch').resolves(Response.json({ results: [
        { url: 'https://example.com/', raw_content: 'Page', favicon: 'https://cdn.example.com/icon.png' },
      ] }));

    expect(await new TavilyWebProvider(config()).extract('https://example.com/'))
      .to.deep.equal({ url: 'https://example.com/', content: 'Page', faviconUrl: 'https://cdn.example.com/icon.png' });
  });

  it('honors optional Firecrawl icons without extra scraping formats or requests', async () => {
    const fetch = sinon.stub(globalThis, 'fetch').resolves(Response.json({ success: true, data: {
        markdown: 'Page', metadata: { title: 'Page title', favicon: '/site.png' },
      } }));

    expect(await new FirecrawlWebProvider(config()).extract('https://example.com/docs/page'))
      .to.deep.equal({ url: 'https://example.com/docs/page', title: 'Page title', content: 'Page', faviconUrl: 'https://example.com/site.png' });
    expect(fetch.callCount).to.equal(1);
    expect(JSON.parse(String(fetch.firstCall.args[1]?.body)).formats).to.deep.equal(['markdown']);
  });

  for (const favicon of [null, {}, 'https://example.com/icon?token=secret', 'http://example.com/icon']) {
    it(`keeps Firecrawl evidence when its optional icon is ${JSON.stringify(favicon)}`, async () => {
      sinon.stub(globalThis, 'fetch').resolves(Response.json({ success: true, data: { markdown: 'Page', metadata: { favicon } } }));

      expect(await new FirecrawlWebProvider(config()).extract('https://example.com/'))
        .to.deep.equal({ url: 'https://example.com/', title: undefined, content: 'Page' });
    });
  }

  it("preserves unrestricted search defaults when language and strict date filtering are omitted", async () => {
    const fetch = sinon.stub(globalThis, "fetch").resolves(Response.json({ results: [] }));

    await new TavilyWebProvider(config()).search({ query: "test", topic: "general", searchDepth: "basic", maxResults: 1 });

    const body = JSON.parse(String(fetch.firstCall.args[1]?.body));

    for (const field of ["language", "filter_by_language", "filter_by_published_date"]) {
      expect(body).not.to.have.property(field);
    }
  });

  it("checks successful extraction content and exact requested URL in HTTP 200 responses", async () => {
    const fetch = sinon.stub(globalThis, "fetch");

    fetch.onFirstCall().resolves(Response.json({ results: [], failed_results: [{ url: "https://example.com/", error: "Unavailable" }] }));

    const provider = new TavilyWebProvider(config());

    try {
      await provider.extract("https://example.com/");
      expect.fail("Expected extraction failure");
    } catch (error) {
      expect(error).to.be.instanceOf(WebProviderError);
      expect((error as WebProviderError).fallbackEligible).to.equal(true);
    }

    fetch.onSecondCall().resolves(Response.json({ results: [{ url: "https://example.com/", raw_content: "Valid" }], failed_results: [] }));

    expect(await provider.extract("https://example.com/")).to.deep.equal({ url: "https://example.com/", content: "Valid" });
  });

  it("reports provider-adapter snippet truncation without splitting Unicode characters", async () => {
    sinon.stub(globalThis, "fetch").resolves(Response.json({ results: [
        { url: "https://example.com/article", content: "🌍".repeat(4001) },
      ] }));

    const result = await new TavilyWebProvider(config()).search({ query: "test", topic: "general", searchDepth: "basic", maxResults: 1 });

    expect(Array.from(result[0].content)).to.have.length(4000);
    expect(result[0]).to.have.property("contentTruncated", true);
  });

  it("bounds decompressed responses and sanitizes provider errors", async () => {
    sinon.stub(globalThis, "fetch").resolves(new Response("secret".repeat(400000)));
    await rejects(new TavilyWebProvider(config()).extract("https://example.com/"), /web_provider_response_too_large/);
  });

  it("propagates cancellation and never turns it into fallback eligibility", async () => {
    const controller = new AbortController();

    sinon.stub(globalThis, "fetch").callsFake(async () => {
      controller.abort();

      throw new Error("private provider detail");
    });
    await rejects(new TavilyWebProvider(config()).extract("https://example.com/", controller.signal), OperationCancelledError);
  });

  it("uses Firecrawl v2 single-page extraction with no browser actions or crawl", async () => {
    const fetch = sinon.stub(globalThis, "fetch").resolves(Response.json({ success: true, data: { markdown: "Page", metadata: { title: "Title", sourceURL: "https://example.com/" } } }));

    expect(await new FirecrawlWebProvider(config()).extract("https://example.com/"))
      .to.deep.equal({ url: "https://example.com/", title: "Title", content: "Page" });

    const [url, init] = fetch.firstCall.args as [string, RequestInit];

    expect(url).to.equal("https://api.firecrawl.dev/v2/scrape");
    expect(JSON.parse(String(init.body))).to.deep.equal({ url: "https://example.com/", formats: ["markdown"], onlyMainContent: true, timeout: 30000, storeInCache: false });
  });
});
