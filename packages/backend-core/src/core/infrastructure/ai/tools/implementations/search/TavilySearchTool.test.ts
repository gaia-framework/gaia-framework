import { expect } from "chai";
import sinon from "sinon";
import { TavilySearchService } from "./TavilySearchService.js";
import { TavilySearchTool } from "./TavilySearchTool.js";

describe("TavilySearchTool", () => {
  it("owns the stable tavily_search function independently", () => {
    const service = sinon.createStubInstance(TavilySearchService);
    service.hasCredentials.returns(true);
    const tool = new TavilySearchTool(service);

    expect(tool.id).to.equal("tavily");
    expect(tool.getSchemas().map(schema => schema.name)).to.deep.equal(["tavily_search"]);
    expect(tool.getEnabledOverride()).to.be.undefined;
  });

  it("normalizes arguments and forwards transient cancellation", async () => {
    const service = sinon.createStubInstance(TavilySearchService);
    service.hasCredentials.returns(true);
    service.search.resolves({ query: "GAIA", results: [] });
    const tool = new TavilySearchTool(service);
    const abortController = new AbortController();

    await tool.handle(
      "tavily_search",
      { query: "  GAIA  " },
      "user-1",
      "conversation-1",
      { userId: "user-1", abortSignal: abortController.signal },
    );

    sinon.assert.calledOnceWithExactly(service.search, {
      query: "GAIA",
      searchDepth: "basic",
      abortSignal: abortController.signal,
    });
  });

  it("rejects blank, oversized, invalid-depth, and extra arguments", async () => {
    const service = sinon.createStubInstance(TavilySearchService);
    service.hasCredentials.returns(true);
    const tool = new TavilySearchTool(service);

    for (const args of [
      { query: "   " },
      { query: "x".repeat(401) },
      { query: "GAIA", search_depth: "max" },
      { query: "GAIA", extra: true },
    ]) {
      await expect(tool.handle("tavily_search", args, "user-1")).to.be.rejected;
    }
    sinon.assert.notCalled(service.search);
  });

  it("hides schemas when no Tavily credential is configured", () => {
    const service = sinon.createStubInstance(TavilySearchService);
    service.hasCredentials.returns(false);

    expect(new TavilySearchTool(service).getEnabledOverride()).to.equal(false);
  });
});
