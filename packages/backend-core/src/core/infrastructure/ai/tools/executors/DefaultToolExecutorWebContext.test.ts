import { personalContextScopes } from '../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import { expect } from "chai";
import { rejects } from "node:assert/strict";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { WebRetrievalService } from "../../../../application/services/web/WebRetrievalService.js";
import { DefaultToolExecutor } from "./DefaultToolExecutor.js";
import { FunctionToolExecutor } from "./FunctionToolExecutor.js";
import { ToolRegistry } from "../registry/ToolRegistry.js";
import { WebTool } from "../implementations/web/WebTool.js";
import { FirecrawlTool } from "../implementations/firecrawl/FirecrawlTool.js";
import { FirecrawlService } from "../implementations/firecrawl/FirecrawlService.js";
import { VideoGenerationTool } from "../implementations/videos/VideoGenerationTool.js";
import { VideoGenerationToolService } from "../implementations/videos/VideoGenerationToolService.js";
import { WinstonLoggerService } from "../../../services/logging/WinstonLoggerService.js";

const sourceRef = "abf7b3f3-9cd6-45d1-9347-5eddf05b9e18";
const imageData = "data:image/png;base64,SYNTHETIC";
const context = { userId: "owner", runId: "run", conversation: { id: "conversation" } };
const webCalls = [
  { name: "web_search", args: { query: "evidence" }, method: "search" },
  { name: "web_open", args: { sourceRef }, method: "open" },
  { name: "web_find", args: { sourceRef, text: "evidence" }, method: "find" },
  { name: "web_follow_link", args: { sourceRef, linkId: "link_1" }, method: "followLink" },
] as const;

/** Exercise the actual parsing, registry dispatch and strict handlers; no vendor I/O. */
describe("executor image context with strict web tools", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function fixture() {
    const config = sandbox.createStubInstance(ConfigService);

    config.getOptionalBoolean.withArgs("tools.capabilities.web.enabled").returns(true);
    config.getOptionalString.withArgs("integrations.tavily.apiKey").returns("fixture-key");
    config.getOptional.withArgs("tools.capabilities.firecrawl.enabled").returns(true);
    config.getOptional.withArgs("tools.capabilities.videoGeneration.enabled").returns(true);

    const web = sandbox.createStubInstance(WebRetrievalService);

    for (const method of [web.search, web.open, web.find, web.followLink]) method.resolves({ evidence: "saved" });

    const firecrawl = sandbox.createStubInstance(FirecrawlService);

    firecrawl.scrapeUrl.resolves(JSON.stringify("page"));
    firecrawl.crawlUrl.resolves(JSON.stringify([{ markdown: "page" }]));

    const video = sandbox.createStubInstance(VideoGenerationToolService);

    video.generateVideo.resolves({ videos: [{ type: "video", mediaId: "saved-video" }] });

    const registry = new ToolRegistry(config,
      [new WebTool(config, web), new FirecrawlTool(firecrawl), new VideoGenerationTool(video)],
      personalContextScopes);
    const executor = new DefaultToolExecutor(new FunctionToolExecutor(registry), sandbox.createStubInstance(WinstonLoggerService));

    return { executor, web, firecrawl, video };
  }

  for (const call of webCalls) {
    it(`executes ${call.name} in an image conversation without injecting undeclared arguments`, async () => {
      const test = fixture();

      expect(await test.executor.execute({ toolName: call.name, toolArguments: JSON.stringify(call.args),
        context, providerToolCallId: "call", invocationProvider: "openai", imageData })).to.deep.equal({ evidence: "saved" });
      sinon.assert.calledOnce(test.web[call.method]);

      const execution = test.web[call.method].firstCall.lastArg;

      expect(execution.invocation).to.include({ functionName: call.name, providerToolCallId: "call" });
      expect(execution.invocation.toolInvocationId).to.be.a("string");
    });
  }

  for (const name of ["scrape_url", "crawl_url"] as const) {
    it(`executes ${name} in an image conversation with its strict original model arguments`, async () => {
      const test = fixture();
      const abort = new AbortController();
      const args = name === "crawl_url" ? { url: "https://example.com/", limit: 1 } : { url: "https://example.com/" };

      await test.executor.execute({ toolName: name, toolArguments: JSON.stringify(args),
        context: { ...context, abortSignal: abort.signal }, imageData });

      const method = name === "crawl_url" ? test.firecrawl.crawlUrl : test.firecrawl.scrapeUrl;

      sinon.assert.calledOnce(method);
      expect(method.firstCall.args[0]).to.deep.equal({ ...args, abortSignal: abort.signal });
    });
  }

  for (const name of ["web_search", "scrape_url"]) {
    it(`still rejects model-supplied _context for ${name}`, async () => {
      const test = fixture();
      const args = name === "web_search" ? { query: "evidence" } : { url: "https://example.com/" };

      await rejects(test.executor.execute({ toolName: name,
        toolArguments: { ...args, _context: { imageData: "forged" } },
        context, providerToolCallId: "call", invocationProvider: "openai", imageData }));

      sinon.assert.notCalled(test.web.search);
      sinon.assert.notCalled(test.firecrawl.scrapeUrl);
    });
  }

  it("uses only trusted video attachment context when the tool arguments contain a forged value", async () => {
    const test = fixture();
    const trusted = { ...context, triggerImageIds: ['actual-frame'] };
    await test.executor.execute({ toolName: 'generate_video', context: trusted,
      toolArguments: { prompt: 'Animate', _context: { imageData: 'forged' } } });
    const call = test.video.generateVideo.firstCall;
    expect(call.args[0]).to.deep.equal({ prompt: 'Animate' });
    expect(call.args[2]?.triggerImageIds).to.deep.equal(['actual-frame']);
  });

  it("preserves the generate_video image fallback without mutating parsed provider arguments", async () => {
    const test = fixture();
    const args = Object.freeze({ prompt: "Animate the selected image" });

    expect(await test.executor.execute({ toolName: "generate_video", toolArguments: args, context, imageData }))
      .to.deep.equal({ videos: [{ type: "video", mediaId: "saved-video" }] });
    sinon.assert.calledOnce(test.video.generateVideo);
    expect(test.video.generateVideo.firstCall.args[0]).to.deep.equal({ ...args, _context: { imageData } });
    expect(args).not.to.have.property("_context");
  });
});
