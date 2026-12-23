import "reflect-metadata";
import assert from "node:assert/strict";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import type { RunApprovalCheckpoint, RunApprovalJsonValue, RunToolCallExecutionResult } from "../../../../../domain/models/runs/RunApproval.js";
import type { RunApprovalService } from "../../../../../domain/services/runs/RunApprovalService.js";
import type { RunExecutionSession } from "../../../../../domain/services/runs/RunExecutionSession.js";
import { ToolRoundBudget } from "../../../../../domain/services/runs/ToolRoundBudget.js";
import { OpenAIChatMessageMapper } from "../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import { ChatCompletionStreamService } from "../../../../services/chat/ChatCompletionStreamService.js";
import { WinstonLoggerService } from "../../../../services/logging/WinstonLoggerService.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import { ToolProcessor } from "../../../tools/processing/ToolProcessor.js";
import { LocalLLMChatProviderService } from "../local/LocalLLMChatProviderService.js";
import { OpenCodeCatalog, type OpenCodeModelInfo } from "./OpenCodeCatalog.js";
import { OpenCodeLLMProvider } from "./OpenCodeLLMProvider.js";
import { ZaiLLMProvider } from "../zai/ZaiLLMProvider.js";
import { ZaiService } from "../zai/ZaiService.js";
import { OpenCodeService } from "./OpenCodeService.js";

const namespace = "ai.llm.providers.opencode";
const model: OpenCodeModelInfo = {
  provider: "OpenCode", displayName: "DeepSeek V4.1 Flash", type: "llm",
  id: "opencode/deepseek/deepseek-v4.1-flash", providerModel: "deepseek-v4.1-flash",
  supportsTools: true, supportsReasoning: true, supportedReasoningEfforts: ["high"],
  maxContextLength: 16_384, maxOutputTokens: 4096, defaultSettings: { maxTokens: 1000 },
  inputModalities: ["text"], outputModalities: ["text"],
  inference: { temperature: false, topP: false, structuredOutput: true, imageMimeTypes: [], reasoningField: "reasoning_content" },
};
const options: LLMResponseOptions = {
  userId: "user", model: model.id, messages: [{ role: "user", content: [{ type: "text", text: "Use the test tool." }] }],
  tools: [{ name: "get_fact" }], settings: { maxTokens: 200, reasoningEffort: "high" }, requireCompleteOutput: true,
};
const toolCall = { id: "call1", type: "function", function: { name: "get_fact", arguments: "{}" } };
const usage = { prompt_tokens: 10, completion_tokens: 3 };
const cachedUsage = { ...usage, opencode: { tokens: {
  input: 10, output: 3, cache_read: 5, cache_write_5m: 2, cache_write_1h: 1, reasoning: 2,
} } };
const key = "workspace-test-key";

function fixture(approvals?: RunApprovalService) {
  const config = sinon.createStubInstance(ConfigService);
  config.getBoolean.withArgs(namespace + ".enabled").returns(true);
  config.getOptionalString.withArgs(namespace + ".apiKey").returns(key);
  config.getNumber.withArgs(namespace + ".requestTimeoutMs").returns(5000);
  config.getNumber.withArgs(namespace + ".maximumRetries").returns(2);
  config.getNumber.withArgs("ai.llm.options.maxToolCallIterations").returns(3);
  const catalog = sinon.createStubInstance(OpenCodeCatalog);
  catalog.getModelInfo.withArgs(model.id).resolves(model);
  catalog.getCachedModelInfo.withArgs(model.id).returns(model);
  const schemas = [{ name: "get_fact", description: "Return the test fact.", parameters: {} }];
  const tools = new ToolProcessor({
    getAllSchemas: () => schemas,
    getSchemasForReferences: (references: string[]) => schemas.filter(entry => references.includes(entry.name)),
  } as never);
  const execute = sinon.stub().resolves({ found: 42 });
  const executor = { execute } as never;
  const log = sinon.createStubInstance(WinstonLoggerService);
  const completions = new ChatCompletionService(log, executor, tools, approvals);
  const streams = new ChatCompletionStreamService(executor, log, tools, completions);
  const chat = new LocalLLMChatProviderService(completions, streams, {} as never,
    new DefaultChatMessageTransformer(), new OpenAIChatMessageMapper(), config);
  const service = new OpenCodeService(config, catalog, tools);
  const provider = new OpenCodeLLMProvider(catalog, service, chat);
  const forApproval = (id: string) => id === "zai/glm-5.4" ? zaiProvider(config, tools, chat) : provider;
  return { service, provider, forApproval, execute, catalog, config };
}

function choice(detail: object, finish_reason: string | null, streamed: boolean) {
  return { choices: [{ index: 0, [streamed ? "delta" : "message"]: detail, finish_reason }] };
}

function sse(...chunks: object[]) {
  const events = chunks.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("");
  return new Response(events + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];
  for await (const value of stream) values.push(value);
  return values;
}

function zaiProvider(config: sinon.SinonStubbedInstance<ConfigService>, tools: ToolProcessor, chat: LocalLLMChatProviderService) {
  const prefix = "ai.llm.providers.zai";
  config.getOptionalBoolean.withArgs(prefix + ".enabled").returns(true);
  config.getOptionalString.withArgs(prefix + ".apiKey").returns(key);
  config.getString.withArgs(prefix + ".apiUrl").returns("https://example.org/api");
  config.getNumber.withArgs(prefix + ".requestTimeoutMs").returns(5000);
  config.getNumber.withArgs(prefix + ".maximumRetries").returns(0);
  return new ZaiLLMProvider(new ZaiService(config, tools), chat);
}

function durableSession(consumed: number, modelId: string): RunExecutionSession {
  let prepared: readonly unknown[] = [];
  return {
    authority: { runId: "run", ownerId: "worker" },
    getPreparedInput: () => prepared,
    toolRoundBudget: new ToolRoundBudget(3, consumed),
    prepareExternalTurn: async (_binding, messages) => messages,
    prepareRequest: async (binding, input) => {
      assert.deepEqual(binding, { provider: "chat_completions", model: modelId, codecVersion: 1 });
      prepared = input;
      return [...input];
    },
  };
}

describe("OpenCode inference", () => {
  afterEach(() => sinon.restore());

  for (const streamed of [false, true]) {
    it(`completes a trusted ${streamed ? "streaming" : "buffered"} tool round and accounts for both requests`, async () => {
      const { provider, execute } = fixture();
      const onModelUsage = sinon.stub().resolves();
      const beforeModelContinuation = sinon.stub().resolves();
      const request = { ...options, toolExecutionContext: { userId: "user", subagentBudget: true as const, onModelUsage, beforeModelContinuation } };
      const fetch = sinon.stub(globalThis, "fetch").callsFake(async (url, init) => {
        assert.equal(String(url), "https://opencode.ai/inference/openai/v1/chat/completions");
        assert.equal(init?.redirect, "error");
        assert.deepEqual([...new Headers(init?.headers).keys()].sort(), ["authorization", "content-type"]);
        assert.equal(new Headers(init?.headers).get("authorization"), "Bearer " + key);
        const body = JSON.parse(String(init?.body));
        assert.equal(body.model, model.providerModel);
        assert.equal(body.reasoning_effort, "high");
        assert.equal(body.stream, streamed);
        assert.deepEqual(body.stream_options, streamed ? { include_usage: true } : undefined);
        assert.equal(body.max_completion_tokens, 200);
        assert.equal(body.max_tokens, undefined);
        assert.equal(body.tools[0].function.name, "get_fact");
        if (body.messages.length === 1) {
          if (streamed) return sse(
            choice({ role: "assistant", reasoning_content: "Need the fact.",
              tool_calls: [{ index: 0, id: "call1", type: "function", function: { name: "get_", arguments: "{" } }] }, null, true),
            choice({ tool_calls: [{ index: 0, function: { name: "fact", arguments: "}" } }] }, "tool_calls", true),
            { choices: [], usage: cachedUsage },
          );
          const reply = choice({ role: "assistant", content: null, reasoning_content: "Need the fact.", tool_calls: [toolCall] }, "tool_calls", false);
          return Response.json({ ...reply, usage: cachedUsage });
        }
        assert.equal(body.messages.length, 3);
        assert.equal(body.messages[1].reasoning_content, "Need the fact.");
        assert.equal(body.messages[1].reasoning, undefined);
        assert.deepEqual(body.messages[1].tool_calls, [toolCall]);
        assert.equal(body.messages[2].role, "tool");
        assert.equal(body.messages[2].tool_call_id, "call1");
        assert.deepEqual(JSON.parse(body.messages[2].content), { found: 42 });
        const reply = choice({ role: "assistant", content: "42", reasoning_content: "Fact found." }, "stop", streamed);
        return streamed ? sse(reply, { choices: [], usage }) : Response.json({ ...reply, usage });
      });
      if (streamed) {
        const events = await collect(provider.getResponseStream(request));
        assert(events.some(event => event.type === "message.delta" && "delta" in event && event.delta === "42"));
        assert(events.some(event => event.type === "message.completed"));
      } else {
        const message = await provider.getResponse(request);
        assert("content" in message);
        assert(message.content.some(item => item.type === "text" && item.text === "42"));
        assert(message.content.some(item => item.type === "reasoning_text" && item.text === "Fact found."));
      }
      assert.equal(fetch.callCount, 2);
      assert.equal(execute.callCount, 1);
      assert.equal(execute.firstCall.args[0].context.userId, "user");
      assert.equal(beforeModelContinuation.callCount, 1);
      assert.deepEqual(onModelUsage.args.map(([value]) => [value.inputTokens, value.outputTokens, value.cachedInputTokens, value.reasoningOutputTokens]),
        [[18, 3, 5, 2], [10, 3, undefined, undefined]]);
    });

    it(`rejects unoffered tools before ${streamed ? "streaming" : "buffered"} dispatch`, async () => {
      const { provider, execute } = fixture();
      const fetch = sinon.stub(globalThis, "fetch");
      for (const [tools, name] of [[[], "get_fact"], [options.tools!, "other_fixture_tool"]] as const) {
        const call = { ...toolCall, function: { name, arguments: "{}" }, ...(streamed ? { index: 0 } : {}) };
        fetch.callsFake(async () => {
          const reply = choice({ role: "assistant", content: null, tool_calls: [call] }, "tool_calls", streamed);
          return streamed ? sse(reply) : Response.json(reply);
        });
        const request = { ...options, tools: [...tools], outputFormat: "json_object" as const };
        if (streamed) {
          const events = await collect(provider.getResponseStream(request));
          assert(events.some(event => event.type === "error" && "code" in event && event.code === "provider_request_rejected"));
          assert(!events.some(event => event.type === "message.completed"));
        } else {
          await assert.rejects(provider.getResponse(request), { code: "provider_request_rejected" });
        }
        assert.equal(execute.callCount, 0);
      }
      assert.equal(fetch.callCount, 2);
    });

    it(`rejects inconsistent ${streamed ? "streaming" : "buffered"} finishes before completing a structured response`, async () => {
      const { provider, execute } = fixture();
      const fetch = sinon.stub(globalThis, "fetch");
      for (const [finish, hasCall] of [["stop", true], ["length", true], ["tool_calls", false], ["length", false]] as const) {
        fetch.callsFake(async () => {
          const response = { role: "assistant", content: hasCall ? "partial" : "{}",
            ...(hasCall && { tool_calls: [{ ...toolCall, ...(streamed && { index: 0 }) }] }) };
          const reply = choice(response, finish, streamed);
          return streamed ? sse(reply) : Response.json(reply);
        });
        const request = { ...options, outputFormat: "json_object" as const, requireCompleteOutput: false };
        const response = streamed ? collect(provider.getResponseStream(request)) : provider.getResponse(request);
        await assert.rejects(response, { name: "LLMResponseIncompleteError", outputLimitReached: finish === "length" });
      }
      assert.equal(execute.callCount, 0);
      assert.equal(fetch.callCount, 4);
    });

    const checkApprovalResume = async (modelId: string) => {
      const checkpoint: RunApprovalCheckpoint = {
        id: "checkpoint", runId: "run", approvalRequestId: "approval", provider: "chat_completions",
        status: "waiting", durableExecution: true, baseSnapshotRunId: "run", baseMessageCount: 0,
        continuationDelta: [], createdAt: new Date(), updatedAt: new Date(),
        toolCalls: [{ providerCallId: "call1", toolName: "get_fact", toolArguments: {}, toolArgumentsHash: "{}",
          approvalStatus: "pending", approvalRequired: true, executionStatus: "pending" }],
      };
      const first = fixture({
        hashToolArguments: JSON.stringify,
        evaluateToolCallBatch: async ({ continuationDelta }: { continuationDelta: RunApprovalJsonValue[] }) => {
          checkpoint.continuationDelta = JSON.parse(JSON.stringify(continuationDelta));
          return { kind: "approval", checkpoint,
            approvalRequest: { id: "approval", createdAt: new Date(), summary: "Test tool approval", gatedToolCalls: [] } };
        },
        buildCompletedToolCalls: () => [],
      } as unknown as RunApprovalService);
      const context = { runId: "run", userId: "user", execution: { version: 1 as const, durable: true, maxToolCallRounds: 3 } };
      const request = { ...options, model: modelId, runId: "run", toolExecutionContext: { ...context, executionSession: durableSession(0, modelId) } };
      const fetch = sinon.stub(globalThis, "fetch").callsFake(async () => {
        const call = { ...toolCall, ...(streamed && { index: 0 }) };
        const reply = choice({ role: "assistant", content: null, reasoning_content: "Check the fact.", tool_calls: [call] }, "tool_calls", streamed);
        return streamed ? sse(reply) : Response.json(reply);
      });
      const firstProvider = first.forApproval(modelId);
      const pause = await collect(streamed ? firstProvider.getResponseStream(request) : firstProvider.getResponseEvents(request));
      assert(pause.some(event => event.type === "approval.required"));
      assert.equal(first.execute.callCount, 0);
      assert.equal(fetch.callCount, 1);
      // Persist only the checkpoint, then construct a new provider, executor and execution session.
      const saved: RunApprovalCheckpoint = structuredClone(checkpoint);
      saved.toolCalls[0].approvalStatus = "approved";
      saved.status = "approved";
      const consumed = sinon.stub().resolves();
      const resumed = fixture({
        hashToolArguments: JSON.stringify,
        getRejectedToolNames: async () => new Set(),
        markCheckpointExecuting: async () => saved,
        claimCheckpointToolCallsForExecution: async () => saved.toolCalls,
        recordCheckpointToolCallResults: async (_id: string, results: RunToolCallExecutionResult[]) => {
          Object.assign(saved.toolCalls[0], results[0]);
        },
        getActiveCheckpointForRun: async () => saved,
        resolveToolResult: async (value: RunApprovalJsonValue) => value,
        markCheckpointConsumed: consumed,
      } as unknown as RunApprovalService);
      fetch.callsFake(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        assert.equal(body.messages.length, 3);
        assert.equal(body.messages[1].reasoning_content, "Check the fact.");
        assert.equal(body.messages[1].reasoning, undefined);
        assert.deepEqual(body.messages[1].tool_calls, [toolCall]);
        assert.equal(body.messages[2].tool_call_id, "call1");
        assert.deepEqual(JSON.parse(body.messages[2].content), { found: 42 });
        const reply = choice({ role: "assistant", content: "42" }, "stop", streamed);
        return streamed ? sse(reply) : Response.json(reply);
      });
      const resume = { ...request, approvalResumeCheckpoint: saved, toolExecutionContext: { ...context, executionSession: durableSession(1, modelId) } };
      const resumedProvider = resumed.forApproval(modelId);
      const finish = await collect(streamed ? resumedProvider.getResponseStream(resume) : resumedProvider.getResponseEvents(resume));
      assert(finish.some(event => event.type === "message.completed"));
      assert.equal(fetch.callCount, 2);
      assert.equal(resumed.execute.callCount, 1);
      assert.equal(consumed.callCount, 1);
    };
    for (const modelId of [model.id, "zai/glm-5.4"]) {
      it(`restores a durable ${streamed ? "streaming" : "buffered"} approval with reasoning after a worker restart for ${modelId}`,
        () => checkApprovalResume(modelId));
    }
  }

  it("uses the route output maximum when neither caller nor profile chooses a smaller amount", async () => {
    const { service } = fixture();
    const route = { ...model, maxContextLength: 128_000, maxOutputTokens: 32_768, defaultSettings: undefined };
    const fetch = sinon.stub(globalThis, "fetch").resolves(Response.json(
      choice({ role: "assistant", content: "OK" }, "stop", false),
    ));

    await service.complete([{ role: "user", content: "Hello" }], route, { ...options, settings: undefined });

    const body = JSON.parse(String(fetch.firstCall.args[1]?.body));
    assert.equal(body.max_completion_tokens, 32_768);
  });

  it("validates the selected route's settings and supported inputs before inference", async () => {
    const { service, provider } = fixture();
    const fetch = sinon.stub(globalThis, "fetch").rejects();
    assert.equal(provider.supportsStructuredOutput(model.id), true);
    assert.equal(provider.supportsStructuredOutput("opencode/unknown"), false);
    for (const settings of [{ topP: 1 }, { temperature: 1 }, { reasoningEffort: "xhigh" } as const, { maxTokens: 5000 }]) {
      await assert.rejects(provider.validateSettings(model.id, settings), { code: "provider_request_rejected" });
    }
    await assert.rejects(service.validateRequest(model, { ...options,
      messages: [{ role: "user", content: [{ type: "image", url: "data:image/png;base64,AAAA" }] }] }),
    { code: "provider_request_rejected" });
    await assert.rejects(service.complete([], { ...model, supportsTools: false }, options), { code: "provider_request_rejected" });
    await assert.rejects(service.stream([], { ...model, inference: { ...model.inference, structuredOutput: false } },
      { ...options, outputSchema: { name: "answer", schema: { type: "object" } } }), { code: "provider_request_rejected" });
    await assert.rejects(provider.getResponse({ ...options, model: "opencode/unknown" }), { code: "provider_model_unavailable" });
    assert.equal(fetch.callCount, 0);
  });

  it("requests and validates JSON objects for routes without native structured output", async () => {
    const { provider, catalog, execute } = fixture();
    catalog.getModelInfo.withArgs(model.id).resolves({ ...model, inference: { ...model.inference, structuredOutput: false } });
    const fetch = sinon.stub(globalThis, "fetch");
    const onModelUsage = sinon.stub().resolves();
    const request = { ...options, tools: [], outputFormat: "json_object" as const, instructions: "Review the supplied evidence.",
      toolExecutionContext: { userId: "user", onModelUsage } };
    const object = '{"conclusion":"ok"}';
    const fence = "```json\n" + object + "\n```";
    for (const [content, accepted] of [[object, true], [fence, true], ["```\r\n" + object + "\r\n```", true],
      ["[]", false], ["invalid", false], ["Answer: " + fence, false], [fence + "\nDone.", false],
      [fence + "\n" + fence, false]] as const) {
      fetch.callsFake(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        assert(!("response_format" in body));
        assert(body.messages.some((item: { role: string; content: string }) => item.role === "system" && item.content.includes("one valid JSON object")));
        assert(body.messages.some((item: { content: string }) => item.content === request.instructions));
        if (body.stream) return sse(choice({ reasoning_content: "Checking." }, null, true),
          choice({ content: content.slice(0, 6) }, null, true), choice({ content: content.slice(6) }, "stop", true),
          { choices: [], usage });
        return Response.json({ ...choice({ role: "assistant", content }, "stop", false), usage });
      });
      const deltas: string[] = [];
      const events: string[] = [];
      const stream = async () => {
        for await (const event of provider.getResponseStream(request)) {
          if (event.type) events.push(event.type);
          if (event.type === "message.delta" && "delta" in event && typeof event.delta === "string") deltas.push(event.delta);
        }
      };
      if (accepted) {
        const response = await provider.getResponse(request);
        assert("content" in response && response.content.some(item => item.type === "text" && item.text === object));
        await stream();
        assert.deepEqual(deltas, [object]);
        assert(events.includes("message.completed") && events.includes("message.reasoning_text.delta"));
        assert(events.indexOf("message.reasoning_text.delta") < events.indexOf("message.delta"));
      } else {
        await assert.rejects(provider.getResponse(request), LLMResponseIncompleteError);
        await assert.rejects(stream(), LLMResponseIncompleteError);
        assert.deepEqual(deltas, []);
        assert(!events.includes("message.completed"));
      }
    }
    assert.equal(fetch.callCount, 16);
    assert.equal(onModelUsage.callCount, 6);
    assert.equal(execute.callCount, 0);
  });

  it("preserves tool preambles, interleaved calls and their results before a prompted JSON answer", async () => {
    const { provider, catalog, execute } = fixture();
    catalog.getModelInfo.withArgs(model.id).resolves({ ...model, inference: { ...model.inference, structuredOutput: false } });
    const fetch = sinon.stub(globalThis, "fetch").callsFake(async (_url, init) => {
      const messages = JSON.parse(String(init?.body)).messages;
      const assistant = messages.find((item: { role: string }) => item.role === "assistant");
      if (!assistant) return sse(
        choice({ content: "Checking both.", reasoning_content: "Need two results.", tool_calls: [{ ...toolCall, index: 1, id: "b" }] }, null, true),
        choice({ tool_calls: [{ ...toolCall, index: 0, id: "a" }] }, "tool_calls", true),
      );
      assert.equal(assistant.content, "Checking both.");
      assert.equal(assistant.reasoning_content, "Need two results.");
      assert.deepEqual(assistant.tool_calls.map((call: { id: string }) => call.id).sort(), ["a", "b"]);
      assert.deepEqual(messages.filter((item: { role: string }) => item.role === "tool")
        .map((item: { tool_call_id: string }) => item.tool_call_id).sort(), ["a", "b"]);
      return sse(choice({ content: "```json\n{}\n```" }, "stop", true));
    });
    const events = await collect(provider.getResponseStream({ ...options, outputFormat: "json_object" }));
    assert.deepEqual(events.flatMap(event => event.type === "message.delta" && "delta" in event ? [event.delta] : []), ["Checking both.", "{}"]);
    assert(events.some(event => event.type === "message.completed"));
    assert.equal(fetch.callCount, 2);
    assert.equal(execute.callCount, 2);
  });

  it("applies the advertised token field, image formats and structured output contract", async () => {
    const { service } = fixture();
    const vision: OpenCodeModelInfo = { ...model, inputModalities: ["text", "image"],
      inference: { ...model.inference, maxTokensField: "max_tokens", imageMimeTypes: ["image/png"] } };
    const url = "data:image/png;base64,AAAA";
    const outputSchema = { name: "answer", schema: {
      type: "object", properties: { fact: { type: "string" } }, required: ["fact"], additionalProperties: false,
    } };
    const fetch = sinon.stub(globalThis, "fetch").callsFake(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.max_tokens, 200);
      assert.equal(body.max_completion_tokens, undefined);
      assert.deepEqual(body.tools, undefined);
      assert.deepEqual(body.response_format, { type: "json_schema", json_schema: { ...outputSchema, strict: true } });
      assert.equal(body.messages[0].content[0].image_url.url, url);
      return Response.json(choice({ role: "assistant", content: '{"fact":"42"}' }, "stop", false));
    });
    await service.complete([{ role: "user", content: [{ type: "image_url", image_url: { url } }] }], vision, { ...options, tools: [], outputSchema });
    await assert.rejects(service.validateRequest(vision, { ...options, messages: [{ role: "user", content: [
      { type: "image", url: "data:image/tiff;base64,AAAA" }] }] }), { code: "provider_request_rejected" });
    assert.equal(fetch.callCount, 1);
    const structured = { ...options, tools: [], outputSchema };
    fetch.callsFake(async () => Response.json(choice({ role: "assistant", content: '{"fact":42}' }, "stop", false)));
    await assert.rejects(service.complete([], vision, structured), LLMResponseIncompleteError);
    fetch.callsFake(async () => sse(choice({ content: '{"missing":"field"}' }, "stop", true)));
    await assert.rejects(collect(await service.stream([], vision, structured)), LLMResponseIncompleteError);
    fetch.callsFake(async () => sse(choice({ content: '{"fact":"42"}' }, "stop", true)));
    assert.equal((await collect(await service.stream([], vision, structured))).length, 1);
  });

  it("sends supported inline attachments and HTTP images and rejects malformed images before dispatch", async () => {
    const { provider, catalog } = fixture();
    const vision: OpenCodeModelInfo = { ...model, inputModalities: ["text", "image"],
      inference: { ...model.inference, imageMimeTypes: ["image/png", "image/webp"] } };
    catalog.getModelInfo.withArgs(model.id).resolves(vision);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWNgaGAAIQgFAA4OAgHj5clFAAAAAElFTkSuQmCC";
    const webp = "data:image/webp;base64,UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+82mX/mwIGaH0wf+mkeNI8aR8poAA";
    const src = [png, "data:image/png;base64," + png, webp, "https://images.example/image.png", "http://images.example/image.webp"];
    const request = (urls: string[]): LLMResponseOptions => ({ ...options, tools: [], messages: [
      { role: "user", content: urls.map(url => ({ type: "image", url })) },
    ] });
    const fetch = sinon.stub(globalThis, "fetch").callsFake(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const images = body.messages[0].content.filter((part: { type: string }) => part.type === "image_url");
      assert.deepEqual(images.map((part: { image_url: { url: string } }) => part.image_url.url), [src[1], ...src.slice(1)]);
      return Response.json(choice({ role: "assistant", content: "Green" }, "stop", false));
    });
    await provider.getResponse(request(src));
    for (const invalid of ["ftp://example.org/image.png", "file:///private.png", "https://", "https://bad host/img",
      "data:text/html;base64,AAAA", "data:image/avif;base64,AAAA", "data:image/png,broken", "data:image/png;base64,A==", "data:image/png;base64,%%%"]) {
      await assert.rejects(provider.getResponse(request([invalid])), { code: "provider_request_rejected", statusCode: 422 });
    }
    assert.equal(fetch.callCount, 1);
  });

  it("withholds provider error bodies and disables transport retries for accounted runs", async () => {
    const { service } = fixture();
    const fetch = sinon.stub(globalThis, "fetch");
    const request = { ...options, toolExecutionContext: { userId: "user", subagentBudget: true as const } };
    for (const [status, code] of [[401, "provider_authentication_failed"], [403, "provider_access_denied"],
      [404, "provider_model_unavailable"], [429, "provider_rate_limited"], [503, "provider_unavailable"]] as const) {
      fetch.callsFake(async () => Response.json({ error: { message: "Confidential prompt and credentials" } }, { status }));
      await assert.rejects(service.complete([], model, request), (error: Error & { code?: string }) => {
        assert.equal(error.code, code);
        assert.doesNotMatch(error.message, /Confidential/);
        assert.equal(error.cause, undefined);
        return true;
      });
    }
    assert.equal(fetch.callCount, 5);
    fetch.callsFake(async () => Response.json({ error: { code: "context_length_exceeded", message: "Confidential prompt" } }, { status: 400 }));
    await assert.rejects(service.complete([], model, request), { code: "llm_context_window_exceeded" });
  });

  it("isolates the Console key from ambient OpenAI configuration", async () => {
    const { service } = fixture();
    const oldHeaders = process.env.OPENAI_CUSTOM_HEADERS;
    const oldBase = process.env.OPENAI_BASE_URL;
    try {
      process.env.OPENAI_CUSTOM_HEADERS = "X-Unrelated: test-private-value\nAuthorization: Bearer another-key";
      process.env.OPENAI_BASE_URL = "https://example.invalid/v1";
      const fetch = sinon.stub(globalThis, "fetch").callsFake(async (url, init) => {
        assert.equal(String(url), "https://opencode.ai/inference/openai/v1/chat/completions");
        assert.equal(init?.redirect, "error");
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("authorization"), "Bearer " + key);
        assert.equal(headers.has("x-unrelated"), false);
        return Response.json(choice({ role: "assistant", content: "OK" }, "stop", false));
      });
      await service.complete([], model, options);
      assert.equal(fetch.callCount, 1);
    } finally {
      if (oldHeaders === undefined) delete process.env.OPENAI_CUSTOM_HEADERS;
      else process.env.OPENAI_CUSTOM_HEADERS = oldHeaders;
      if (oldBase === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = oldBase;
    }
  });

  it("honors cancellation and rejects missing stream termination or malformed JSON", async () => {
    const { service } = fixture();
    const fetch = sinon.stub(globalThis, "fetch");
    const aborted = AbortSignal.abort();
    await assert.rejects(service.complete([], model, { ...options, abortSignal: aborted }), { code: "operation_cancelled" });
    assert.equal(fetch.callCount, 0);
    fetch.callsFake(async () => sse(choice({ content: "half" }, null, true)));
    await assert.rejects(collect(await service.stream([], model, options)), LLMResponseIncompleteError);
    const structured = { ...options, outputFormat: "json_object" as const };
    fetch.callsFake(async () => sse(choice({ content: "malformed" }, "stop", true)));
    await assert.rejects(collect(await service.stream([], model, structured)), LLMResponseIncompleteError);
    fetch.callsFake(async () => Response.json(choice({ content: "[]" }, "stop", false)));
    await assert.rejects(service.complete([], model, structured), LLMResponseIncompleteError);
    const fenced = "```json\n{}\n```";
    fetch.callsFake(async () => Response.json(choice({ role: "assistant", content: fenced }, "stop", false)));
    await assert.rejects(service.complete([], model, structured), LLMResponseIncompleteError);
    fetch.callsFake(async () => sse(choice({ content: fenced }, "stop", true)));
    await assert.rejects(collect(await service.stream([], model, structured)), LLMResponseIncompleteError);
    fetch.callsFake(async () => Response.json(choice({ role: "assistant", content: "half" }, "length", false)));
    await assert.rejects(service.complete([], model, options), LLMResponseIncompleteError);
  });

  it("interrupts a stalled SSE body on caller cancellation or the request deadline", async () => {
    const { service, config } = fixture();
    config.getNumber.withArgs(namespace + ".requestTimeoutMs").returns(200);
    sinon.stub(globalThis, "fetch").callsFake(async (_url, init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const event = choice({ content: "partial" }, null, true);
          controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(event) + "\n\n"));
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("Aborted", "AbortError")), { once: true });
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    });
    for (const cancel of [true, false]) {
      const controller = new AbortController();
      const streamedModel = cancel ? { ...model, inference: { ...model.inference, structuredOutput: false } } : model;
      const stream = await service.stream([], streamedModel, { ...options, outputFormat: "json_object", abortSignal: controller.signal });
      const iterator = stream[Symbol.asyncIterator]();
      const first = await iterator.next();
      assert.equal(first.done, false);
      if (cancel) assert.equal(first.value?.choices[0].delta.content, undefined);
      const next = iterator.next();
      if (cancel) controller.abort();
      await assert.rejects(next, { code: cancel ? "operation_cancelled" : "provider_timeout" });
    }
  });
});
