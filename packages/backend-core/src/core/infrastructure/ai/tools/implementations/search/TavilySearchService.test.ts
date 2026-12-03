import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { OperationCancelledError } from "../../../../../domain/errors/OperationCancelledError.js";
import { TavilySearchError, TavilySearchService } from "./TavilySearchService.js";
import { toModelVisibleToolFailure } from "../../executors/ToolExecutionFailure.js";

describe("TavilySearchService", () => {
  const secret = "replacement-test-secret";
  let fetchStub: sinon.SinonStub;
  let logger: LoggerService;

  beforeEach(() => {
    fetchStub = sinon.stub(globalThis, "fetch");
    logger = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    };
  });

  afterEach(() => sinon.restore());

  function createService(options: { apiKey?: string; timeoutMs?: number } = {}): TavilySearchService {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalString.withArgs("integrations.tavily.apiKey").returns(options.apiKey ?? secret);
    config.getOptionalNumber.withArgs("integrations.tavily.requestTimeoutMs").returns(options.timeoutMs ?? 30_000);
    return new TavilySearchService(config, logger);
  }

  it("uses the fixed endpoint and bearer authentication with bounded request options", async () => {
    fetchStub.resolves(jsonResponse({
      query: "GAIA framework",
      answer: "must not escape",
      images: ["must not escape"],
      results: [{
        title: "Result",
        url: "https://example.com/page",
        content: "A useful snippet",
        raw_content: "must not escape",
        score: 0.9,
      }],
    }));

    const result = await createService().search({ query: "GAIA framework" });
    const [url, request] = fetchStub.firstCall.args as [string, RequestInit];
    const body = JSON.parse(String(request.body));

    expect(url).to.equal("https://api.tavily.com/search");
    expect(request.headers).to.deep.include({ Authorization: `Bearer ${secret}` });
    expect(body).to.deep.equal({
      query: "GAIA framework",
      search_depth: "basic",
      max_results: 5,
      include_answer: false,
      include_images: false,
      include_raw_content: false,
    });
    expect(JSON.stringify(body)).not.to.contain(secret);
    expect(result).to.deep.equal({
      query: "GAIA framework",
      results: [{
        title: "Result",
        url: "https://example.com/page",
        snippet: "A useful snippet",
        score: 0.9,
      }],
    });
    expect(result).not.to.have.keys("answer", "images");
  });

  it("supports advanced depth and bounds result count and fields", async () => {
    fetchStub.resolves(jsonResponse({
      results: Array.from({ length: 7 }, (_, index) => ({
        title: ` ${"t".repeat(400)} `,
        url: `https://example.com/${index}`,
        content: ` ${"s".repeat(2_500)} `,
        score: index,
      })),
    }));

    const result = await createService().search({ query: "query", searchDepth: "advanced" });
    const request = fetchStub.firstCall.args[1] as RequestInit;
    expect(JSON.parse(String(request.body)).search_depth).to.equal("advanced");
    expect(result.results).to.have.length(5);
    expect(result.results[0].title).to.have.length(300);
    expect(result.results[0].snippet).to.have.length(2_000);
  });

  for (const [status, code, category, retryable] of [
    [400, "tavily_request_rejected", "rejection", false],
    [401, "tavily_authentication_failed", "authentication", false],
    [403, "tavily_authentication_failed", "authentication", false],
    [429, "tavily_rate_limited", "rate_limit", true],
    [503, "tavily_unavailable", "provider_unavailable", true],
  ] as const) {
    it(`classifies HTTP ${status} without exposing provider content`, async () => {
      fetchStub.resolves(new Response(`provider-${secret}-payload`, { status }));

      const error = await captureFailure(createService().search({ query: "query" }));
      const output = toModelVisibleToolFailure(error);

      expect(error).to.be.instanceOf(TavilySearchError);
      expect(error).to.include({ code, category, retryable });
      expect(error.message).not.to.contain(secret);
      expect(output.error).to.include({ code, message: error.message, outcome: "unknown" });
      expect(JSON.stringify(output)).not.to.contain(secret);
      expect(JSON.stringify((logger.warn as sinon.SinonStub).args)).not.to.contain(secret);
    });
  }

  it("rejects malformed and oversized responses", async () => {
    fetchStub.onFirstCall().resolves(jsonResponse({ results: [{ title: "missing fields" }] }));
    fetchStub.onSecondCall().resolves(new Response("{}", {
      headers: { "content-length": "1048577" },
    }));

    for (const request of [
      createService().search({ query: "malformed" }),
      createService().search({ query: "oversized" }),
    ]) {
      const error = await captureFailure(request);
      expect(error).to.include({ code: "tavily_invalid_response", category: "invalid_response" });
    }
  });

  it("rejects unsafe result URLs", async () => {
    fetchStub.resolves(jsonResponse({
      results: [{
        title: "Unsafe",
        url: "https://user:password@example.com/private",
        content: "snippet",
        score: 1,
      }],
    }));

    const error = await captureFailure(createService().search({ query: "query" }));
    expect(error).to.include({ code: "tavily_invalid_response", category: "invalid_response" });
  });

  it("keeps external cancellation distinct from timeout", async () => {
    fetchStub.callsFake((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }));
    const abortController = new AbortController();
    const request = createService({ timeoutMs: 5_000 }).search({
      query: "cancel me",
      abortSignal: abortController.signal,
    });
    abortController.abort("run_cancel_requested");

    expect(await captureFailure(request)).to.be.instanceOf(OperationCancelledError);
  });

  it("classifies timeouts without retrying", async () => {
    fetchStub.callsFake((_url, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }));

    const error = await captureFailure(createService({ timeoutMs: 5 }).search({ query: "timeout" }));
    expect(error).to.include({ code: "tavily_timeout", category: "timeout", retryable: true });
    sinon.assert.calledOnce(fetchStub);
  });

  it("fails safely when credentials are unavailable", async () => {
    const error = await captureFailure(createService({ apiKey: " " }).search({ query: "query" }));
    expect(error).to.include({ code: "tavily_not_configured", category: "configuration", retryable: false });
    sinon.assert.notCalled(fetchStub);
  });
});

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function captureFailure(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
    throw new Error("Expected promise to reject");
  } catch (error) {
    return error;
  }
}
