import { expect } from "chai";
import sinon from "sinon";
import type { FunctionToolParameters } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { createToolExecutionContext } from "../../../../../domain/services/tools/ToolExecutionContextPolicy.js";
import { FirecrawlService } from "./FirecrawlService.js";
import { FirecrawlTool } from "./FirecrawlTool.js";

describe("FirecrawlTool v2 compatibility", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it("preserves the installed tool id and function names, with an optional bounded crawl limit", () => {
    const tool = new FirecrawlTool(sandbox.createStubInstance(FirecrawlService));

    expect(tool.id).to.equal("firecrawl");

    const schemas = tool.getSchemas();

    expect(schemas.map(schema => schema.name)).to.deep.equal(["scrape_url", "crawl_url"]);

    const crawl = schemas.find(schema => schema.name === "crawl_url")!;

    expect(crawl.parameters).not.to.be.undefined;

    const parameters = crawl.parameters as FunctionToolParameters;

    expect(parameters.required).to.deep.equal(["url"]);
    expect(parameters.properties.limit).to.include({ type: "integer", minimum: 1, maximum: 1000 });
    expect(Object.keys(parameters.properties)).not.to.include("abortSignal");
  });

  for (const name of ["scrape_url", "crawl_url"] as const) {
    it(`forwards ${name} arguments and the trusted transient Run abort signal`, async () => {
      const service = sandbox.createStubInstance(FirecrawlService);

      service.scrapeUrl.resolves(JSON.stringify("markdown"));
      service.crawlUrl.resolves(JSON.stringify([{ markdown: "markdown" }]));

      const tool = new FirecrawlTool(service);
      const controller = new AbortController();
      const context = createToolExecutionContext({ userId: "user", conversationId: "conversation", abortSignal: controller.signal });
      const args = name === "crawl_url" ? { url: "https://example.com", limit: 2 } : { url: "https://example.com" };
      const result = await tool.handle(name, args, "user", "conversation", context);
      const handler = name === "crawl_url" ? service.crawlUrl : service.scrapeUrl;

      sinon.assert.calledOnce(handler);
      expect(handler.firstCall.args[0]).to.deep.include(args);
      expect(handler.firstCall.args[0]).to.have.property("abortSignal", controller.signal);
      expect(JSON.parse(result)).to.deep.equal(name === "crawl_url" ? [{ markdown: "markdown" }] : "markdown");
    });
  }
});
