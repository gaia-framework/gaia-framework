import assert from "node:assert/strict";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { OllamaCloudService } from "./OllamaCloudService.js";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import type { LLMInfo } from "../../../../../domain/models/llms/LLMInfo.js";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { createOpenAICompatibleStreamDecoder } from "../../../../models/chat/completions/OpenAICompatibleChatCompletionProtocol.js";

const namespace = "ai.llm.providers.ollama-cloud";
const cloud = "https://ollama.com";
const tag = { name: "deepseek-v4.1-flash", digest: "test-digest", capabilities: ["completion", "tools", "vision", "thinking"] };
const model: LLMInfo = {
  id: "ollama-cloud/deepseek-v4.1-flash", provider: "ollama-cloud", providerModel: tag.name,
  displayName: tag.name, type: "llm", supportsTools: true, supportsReasoning: true, supportedReasoningEfforts: ["none", "low", "high", "max"],
};
const options: LLMResponseOptions = { model: model.id, messages: [], userId: "test", tools: [] };

function fixture(key = "test-ollama-key", enabled = true) {
  const config = sinon.createStubInstance(ConfigService);
  config.getOptionalString.withArgs(`${namespace}.apiKey`).returns(key);
  config.getBoolean.withArgs(`${namespace}.enabled`).returns(enabled);
  config.getNumber.withArgs(`${namespace}.defaultContextLength`).returns(32768);
  config.getNumber.withArgs(`${namespace}.requestTimeoutMs`).returns(2000);
  config.getNumber.withArgs(`${namespace}.maximumRetries`).returns(1);
  const tools = sinon.createStubInstance(ToolProcessor);
  tools.toTools.returns([]);
  const logger = sinon.createStubInstance(WinstonLoggerService);
  return { service: new OllamaCloudService(logger, config, tools), tools, logger };
}

function sse(chunks: unknown[]) {
  return new Response([...chunks.map(chunk => JSON.stringify(chunk)), "[DONE]"].map(data => `data: ${data}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("OllamaCloudService", () => {
  afterEach(() => sinon.restore());

  it("lists completion-capable tags without credentials or N+1 probes, and enriches only the selection", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async (url, init) => {
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).has("Authorization"), false);
      if (String(url) === cloud + "/api/tags") {
        return Response.json({ models: [tag, { name: "org/model:release", capabilities: ["completion"] },
          { name: "decision", capabilities: ["decision", "vision"] }] });
      }
      assert.equal(String(url), cloud + "/api/show");
      assert.deepEqual(JSON.parse(String(init?.body)), { model: tag.name });
      return Response.json({ model_info: { "deepseek_v41.context_length": 1048576 }, thinking: { values: [false, "low", "high", "max"] } });
    });
    const { service } = fixture();
    const listed = await service.getModels();
    assert.deepEqual(listed.map(item => item.id), [model.id, "ollama-cloud/org/model:release"]);
    assert.equal(listed[1].providerModel, "org/model:release");
    assert.equal(listed[1].maxContextLength, 32768);
    assert.equal(fetchStub.callCount, 1);
    const selected = await service.getModelInfo(model.id);
    assert.equal(selected.supportsTools, true);
    assert.deepEqual(selected.inputModalities, ["text", "image"]);
    assert.deepEqual(selected.supportedReasoningEfforts, ["none", "low", "high", "max"]);
    assert.equal(selected.maxContextLength, 1048576);
    assert.equal(selected.defaultSettings?.maxTokens, undefined);
    await assert.rejects(service.validateRequest(selected, { ...options, settings: { reasoningEffort: "medium" } }),
      { code: "provider_request_rejected", statusCode: 422, message: /reasoning effort/ });
    assert.equal((await service.getModels("flash"))[0].maxContextLength, 1048576);
    await assert.rejects(service.getModelInfo("ollama-cloud/decision"), { code: "provider_model_unavailable" });
    assert.equal(fetchStub.getCalls().filter(call => String(call.args[0]).endsWith("/api/show")).length, 1);
  });

  it("keeps disabled and missing-key providers offline and rejects the local model namespace", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch");
    for (const { service } of [fixture(" ", true), fixture("secret", false)]) {
      assert.deepEqual(await service.getModels(), []);
      await assert.rejects(service.getModelInfo(model.id), { code: "provider_model_unavailable" });
      await assert.rejects(service.complete([], model, options), { code: "provider_authentication_failed" });
    }
    await assert.rejects(fixture().service.getModelInfo("ollama/deepseek-v4.1-flash"), { code: "provider_model_unavailable" });
    assert.equal(fetchStub.called, false);
  });

  it("retains verified tag capabilities when show is unavailable", async () => {
    sinon.stub(globalThis, "fetch").callsFake(async url => String(url).endsWith("/api/tags")
      ? Response.json({ models: [tag] })
      : new Response(null, { status: 503 }));
    const selected = await fixture().service.getModelInfo(model.id);
    assert.equal(selected.maxContextLength, 32768);
    assert.equal(selected.supportsReasoning, true);
    assert.equal(selected.supportedReasoningEfforts, undefined);
    assert.throws(() => fixture().service.validateSettings(selected, { reasoningEffort: "max" }), /reasoning effort/);
  });

  it("coalesces catalog reads, expires retired tags and discards changed model metadata", async () => {
    const clock = sinon.useFakeTimers({ toFake: ["Date"] });
    const { service } = fixture();
    let digest = tag.digest;
    let includeModel = true;
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async url =>
      String(url).endsWith("/api/show")
        ? Response.json({ model_info: { "deepseek_v41.context_length": 1048576 } })
        : Response.json({ models: includeModel ? [{ ...tag, digest }] : [] }));
    await Promise.all([service.getModels(), service.isValidModel(model.id)]);
    assert.equal(fetchStub.callCount, 1);
    assert.equal((await service.getModelInfo(model.id)).maxContextLength, 1048576);
    digest = "changed";
    clock.tick(60_001);
    assert.equal((await service.getModels())[0].maxContextLength, 32768);
    includeModel = false;
    clock.tick(60_001);
    await assert.rejects(service.getModelInfo(model.id), { code: "provider_model_unavailable" });
  });

  it("uses the shared hosted fallback and leaves room for input on small contexts", async () => {
    const { service } = fixture();
    const outputs: number[] = [];
    sinon.stub(globalThis, "fetch").callsFake(async (_url, init) => {
      outputs.push(JSON.parse(String(init?.body)).max_tokens);
      return Response.json({
        choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      });
    });

    await service.complete([], { ...model, maxContextLength: 32_768 }, options);
    await service.complete([], { ...model, maxContextLength: 4_096 }, options);

    assert.deepEqual(outputs, [8_192, 1_024]);
  });

  it("uses the OpenAI SDK cloud chat route, preserves tool messages and thinking, and isolates credentials", async () => {
    const envHeaders = process.env.OPENAI_CUSTOM_HEADERS;
    process.env.OPENAI_CUSTOM_HEADERS = "X-Other-Provider: should-not-leave-gaia\nAuthorization: Bearer wrong-key";
    try {
      const { service, tools } = fixture();
      tools.toTools.returns([{ type: "function", function: { name: "lookup", description: "Look up value" } }]);
      const messages = [
        { role: "assistant" as const, content: "", reasoning: "Need lookup", tool_calls: [{ type: "function" as const, id: "c1", function: { name: "lookup", arguments: "{}" } }] },
        { role: "tool" as const, content: "42", tool_call_id: "c1" },
      ];
      const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async (url, init) => {
        assert.equal(String(url), cloud + "/v1/chat/completions");
        assert.equal(init?.redirect, "error");
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("Authorization"), "Bearer test-ollama-key");
        assert.equal(headers.has("X-Other-Provider"), false);
        const body = JSON.parse(String(init?.body));
        assert.equal(body.model, tag.name);
        assert.deepEqual(body.messages, messages);
        assert.equal(body.max_tokens, 32);
        assert.equal(body.reasoning_effort, "high");
        assert.equal(body.tools[0].function.name, "lookup");
        assert.equal(body.stream, false);
        return Response.json({ choices: [{ message: { role: "assistant", content: "42", reasoning: "checked" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } });
      });
      const result = await service.complete(messages, model, { ...options, settings: { maxTokens: 32, reasoningEffort: "high" } });
      assert.equal(result.choices[0].message.content, "42");
      assert.equal(result.usage?.total_tokens, 5);
      assert.equal(fetchStub.callCount, 1);
    } finally {
      if (envHeaders === undefined) delete process.env.OPENAI_CUSTOM_HEADERS;
      else process.env.OPENAI_CUSTOM_HEADERS = envHeaders;
    }
  });

  it("streams OpenAI SSE reasoning and tool calls including a separate terminal usage chunk", async () => {
    sinon.stub(globalThis, "fetch").callsFake(async (url, init) => {
      assert.equal(String(url), cloud + "/v1/chat/completions");
      const body = JSON.parse(String(init?.body));
      assert.equal(body.stream, true);
      assert.deepEqual(body.stream_options, { include_usage: true });
      return sse([
        { choices: [{ index: 0, delta: { reasoning: "checking" }, finish_reason: null }] },
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "lookup", arguments: "{}" } }] }, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } },
      ]);
    });
    const decoder = createOpenAICompatibleStreamDecoder();
    const chunks = [];
    for await (const chunk of await fixture().service.stream([], model, options)) chunks.push(decoder.decode(chunk));
    assert.equal(chunks[0].reasoningDelta, "checking");
    assert.equal(chunks[1].toolCallDeltas?.[0].function?.name, "lookup");
    assert.equal(chunks[1].finishReason, "tool_calls");
    assert.equal(chunks[2].usage?.outputTokens, 2);
  });

  it("rejects unsupported request features before inference", async () => {
    const { service, tools } = fixture();
    const fetchStub = sinon.stub(globalThis, "fetch");
    const rejected = { code: "provider_request_rejected", statusCode: 422, retryable: false };
    for (const structured of [{ outputFormat: "json_object" as const }, { outputSchema: { name: "example", schema: {} } }]) {
      const unsupported = { ...rejected, message: /structured outputs/ };
      await assert.rejects(service.validateRequest(model, { ...options, ...structured }), unsupported);
      await assert.rejects(service.complete([], model, { ...options, ...structured }), unsupported);
      await assert.rejects(service.stream([], model, { ...options, ...structured }), unsupported);
    }
    await assert.rejects(service.validateRequest(model, { ...options,
      messages: [{ role: "user", content: [{ type: "image", url: "data:image/png;base64,AA==" }] }] }),
      { ...rejected, message: /images/ });
    tools.toTools.returns([{ type: "function", function: { name: "lookup", description: "Lookup" } }]);
    await assert.rejects(service.validateRequest({ ...model, supportsTools: false }, options), { ...rejected, message: /tools/ });
    assert.equal(fetchStub.called, false);
  });

  it("passes inline JPEG, PNG and WebP through the SDK and rejects other image inputs before transport", async () => {
    const { service } = fixture();
    const vision: LLMInfo = { ...model, inputModalities: ["text", "image"] };
    // Two-pixel-square image fixtures in each supported format.
    const urls = [
      "data:image/jpeg;base64,/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAABv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJwAHgL/2Q==",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWNgaGAAIQgFAA4OAgHj5clFAAAAAElFTkSuQmCC",
      "data:image/webp;base64,UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+82mX/mwIGaH0wf+mkeNI8aR8poAA",
    ];
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async (_url, init) => {
      const params = JSON.parse(String(init?.body));
      assert.deepEqual(params.messages[0].content, urls.map(url => ({ type: "image_url", image_url: { url } })));
      return Response.json({ choices: [{ message: { role: "assistant", content: "Green" }, finish_reason: "stop" }] });
    });
    await service.validateRequest(vision, { ...options,
      messages: [{ role: "user", content: urls.map(url => ({ type: "image", url })) }] });
    await service.complete([{ role: "user", content: urls.map(url => ({ type: "image_url", image_url: { url } })) }], vision, options);
    for (const url of ["https://example.com/private.png", "data:image/avif;base64,AAAA", "data:image/png;base64,%%%"]) {
      const rejection = { code: "provider_request_rejected", statusCode: 422, message: /JPEG, PNG, or WebP/ };
      await assert.rejects(service.validateRequest(vision, { ...options,
        messages: [{ role: "user", content: [{ type: "image", url }] }] }), rejection);
      await assert.rejects(service.stream([{ role: "user", content: [{ type: "image_url", image_url: { url } }] }], vision, options), rejection);
    }
    assert.equal(fetchStub.callCount, 1);
  });

  it("does not retry accounted requests and excludes provider response bodies from errors", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch").callsFake(async () =>
      Response.json({ error: { message: "private upstream echo" } }, { status: 429 }));
    await assert.rejects(fixture().service.complete([], model, {
      ...options, toolExecutionContext: { userId: "test", subagentBudget: true },
    }), (error: Error & { code?: string }) => {
      assert.equal(error.code, "provider_rate_limited");
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(error.message, /private upstream echo/);
      return true;
    });
    assert.equal(fetchStub.callCount, 1);
  });

  it("honors abort, incomplete streams and bounded buffered output", async () => {
    const fetchStub = sinon.stub(globalThis, "fetch");
    const { service } = fixture();
    await assert.rejects(service.complete([], model, { ...options, abortSignal: AbortSignal.abort() }), { code: "operation_cancelled" });
    assert.equal(fetchStub.called, false);
    fetchStub.onFirstCall().resolves(sse([{ choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] }]));
    const stream = await service.stream([], model, options);
    await assert.rejects(async () => { for await (const _chunk of stream) { /* drain */ } }, /without a finish reason/);
    fetchStub.onSecondCall().resolves(Response.json({
      choices: [{ message: { role: "assistant", content: "unfinished" }, finish_reason: "length" }],
    }));
    await assert.rejects(service.complete([], model, { ...options, requireCompleteOutput: true }), { outputLimitReached: true });
  });
});
