import assert from 'node:assert/strict';
import { expect } from "chai";
import sinon from "sinon";
import { LLMResponseIncompleteError } from "../../../../../domain/errors/LLMResponseIncompleteError.js";
import {
  ChatCompletionMessage,
  ChatCompletionRoles,
  ChatCompletionToolResultMessage,
} from "../../../../models/chat/messages/ChatCompletionMessage.js";
import { OpenAIChatMessageMapper } from "../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { ChatCompletionStreamService } from "../../../../services/chat/ChatCompletionStreamService.js";
import { ChatCompletionService } from "../../../../services/chat/ChatCompletionService.js";
import { DefaultChatMessageTransformer } from "../../../../transformers/default/DefaultChatMessageTransformer.js";
import {
  LocalLLMChatProviderService,
  type LocalLLMChatAdapter,
} from "./LocalLLMChatProviderService.js";

describe("LocalLLMChatProviderService", () => {
  it("permits a final completion after the configured tool-call turn", async () => {
    const getChatCompletion = sinon.stub();

    getChatCompletion.onFirstCall().resolves(completionWithToolCall());
    getChatCompletion.onSecondCall().resolves(finalCompletion("done"));

    const handleToolCompletionResponse = sinon.stub().resolves([]);
    const service = createService(
      { getChatCompletion, handleToolCompletionResponse },
      1,
    );

    const response = await service.getResponse(adapterStub(), requestOptions());

    expect(getChatCompletion.callCount).to.equal(2);
    expect(handleToolCompletionResponse.calledOnce).to.equal(true);
    assert.ok('role' in response);
    expect(response.content).to.deep.equal([{ type: "text", text: "done" }]);
  });

  it("rejects another tool request before executing an extra side effect", async () => {
    const getChatCompletion = sinon.stub().resolves(completionWithToolCall());
    const handleToolCompletionResponse = sinon.stub().resolves([]);
    const service = createService(
      { getChatCompletion, handleToolCompletionResponse },
      1,
    );

    await assert.rejects(service.getResponse(adapterStub(), requestOptions()), {
      code: 'tool_round_limit_exceeded',
    });

    expect(getChatCompletion.callCount).to.equal(2);
    expect(handleToolCompletionResponse.calledOnce).to.equal(true);
  });

  it("emits durable tool lifecycle events for non-streaming local runs", async () => {
    const getChatCompletion = sinon.stub();

    getChatCompletion.onFirstCall().resolves(completionWithToolCall());
    getChatCompletion.onSecondCall().resolves(finalCompletion("done"));

    const handleToolCompletionResponse = sinon.stub().resolves([
      new ChatCompletionMessage(
        "",
        ChatCompletionRoles.Assistant,
        undefined,
        completionWithToolCall().choices[0].message.tool_calls as any,
      ),
      new ChatCompletionToolResultMessage(
        JSON.stringify({ path: "C:/workspace" }),
        ChatCompletionRoles.Tool,
        "lookup",
        "call-1",
      ),
    ]);
    const started = toolInvocation("started");
    const completed = toolInvocation("completed");
    const toolInvocationService = {
      recordProviderToolInvocation: sinon.stub().resolves(started),
      updateProviderToolInvocation: sinon.stub().resolves(completed),
    };
    const service = createService(
      { getChatCompletion, handleToolCompletionResponse },
      1,
      toolInvocationService,
    );

    const events = await collect(service.getResponseEvents(adapterStub(), {
      ...requestOptions(),
      runId: "run-1",
      conversationId: "conversation-1",
    }));

    expect(events.map((event) => event.type)).to.deep.equal([
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.completed",
    ]);
    expect((events[0] as any).toolInvocation.status).to.equal("started");
    expect((events[1] as any).toolInvocation.status).to.equal("completed");
    expect(handleToolCompletionResponse.firstCall.args[7]).to.equal(
      toolInvocationService.recordProviderToolInvocation.firstCall.args[0].provider,
    );
    expect((events[2] as any).message.content).to.deep.equal([
      completed,
      { type: "text", text: "done" },
    ]);
    sinon.assert.calledWithMatch(
      toolInvocationService.updateProviderToolInvocation,
      {
        runId: "run-1",
        provider: "ollama",
        providerToolCallId: "call-1",
        status: "completed",
        rawResult: { path: "C:/workspace" },
      },
    );
  });

  it("persists explicit object-shaped tool errors as failed", async () => {
    const getChatCompletion = sinon.stub();

    getChatCompletion.onFirstCall().resolves(completionWithToolCall());
    getChatCompletion.onSecondCall().resolves(finalCompletion("done"));

    const handleToolCompletionResponse = sinon.stub().resolves([
      new ChatCompletionToolResultMessage(
        JSON.stringify({ error: "No tool found to handle function" }),
        ChatCompletionRoles.Tool,
        "lookup",
        "call-1",
      ),
    ]);
    const failed = {
      ...toolInvocation("completed"),
      status: "failed" as const,
    };
    const toolInvocationService = {
      recordProviderToolInvocation: sinon.stub().resolves(
        toolInvocation("started"),
      ),
      updateProviderToolInvocation: sinon.stub().resolves(failed),
    };
    const service = createService(
      { getChatCompletion, handleToolCompletionResponse },
      1,
      toolInvocationService,
    );

    await collect(service.getResponseEvents(adapterStub(), {
      ...requestOptions(),
      runId: "run-1",
    }));

    sinon.assert.calledWithMatch(
      toolInvocationService.updateProviderToolInvocation,
      {
        status: "failed",
        rawResult: { error: "No tool found to handle function" },
      },
    );
  });

  it("retains distinct durable invocations when provider call IDs repeat", async () => {
    const getChatCompletion = sinon.stub();

    getChatCompletion.onCall(0).resolves(completionWithToolCall());
    getChatCompletion.onCall(1).resolves(completionWithToolCall());
    getChatCompletion.onCall(2).resolves(finalCompletion("done"));

    const handleToolCompletionResponse = sinon.stub().resolves([
      new ChatCompletionToolResultMessage(
        JSON.stringify({ path: "C:/workspace" }),
        ChatCompletionRoles.Tool,
        "lookup",
        "call-1",
      ),
    ]);
    const firstStarted = toolInvocation("started");
    const secondStarted = {
      ...toolInvocation("started"),
      toolInvocationId: "ti-2",
      contentItemId: "gaia_tool_invocation_2",
    };
    const firstCompleted = toolInvocation("completed");
    const secondCompleted = {
      ...toolInvocation("completed"),
      toolInvocationId: "ti-2",
      contentItemId: "gaia_tool_invocation_2",
    };
    const toolInvocationService = {
      recordProviderToolInvocation: sinon.stub(),
      updateProviderToolInvocation: sinon.stub(),
    };

    toolInvocationService.recordProviderToolInvocation
      .onFirstCall().resolves(firstStarted);
    toolInvocationService.recordProviderToolInvocation
      .onSecondCall().resolves(secondStarted);
    toolInvocationService.updateProviderToolInvocation
      .onFirstCall().resolves(firstCompleted);
    toolInvocationService.updateProviderToolInvocation
      .onSecondCall().resolves(secondCompleted);

    const service = createService(
      { getChatCompletion, handleToolCompletionResponse },
      2,
      toolInvocationService,
    );

    const events = await collect(service.getResponseEvents(adapterStub(), {
      ...requestOptions(),
      runId: "run-1",
    }));
    const completed = events.at(-1);

    expect((completed as any).message.content).to.deep.equal([
      firstCompleted,
      secondCompleted,
      { type: "text", text: "done" },
    ]);
  });

  it("records streaming local Run invocations before executing tools with the same identity", async () => {
    const logger = loggerStub();
    const executor = { execute: sinon.stub().resolves({ results: [] }) };
    const processor = { getSchemasForTools: sinon.stub().returns([{ name: "web_search" }]) };
    const invocations = {
      recordProviderToolInvocation: sinon.stub().resolves(toolInvocation("started")),
      updateProviderToolInvocation: sinon.stub().resolves(toolInvocation("completed")),
    };
    const completion = new ChatCompletionService(logger as any, executor as any, processor as any, undefined, invocations as any);
    const stream = new ChatCompletionStreamService(executor as any, logger as any, processor as any, completion);
    const service = new LocalLLMChatProviderService(
      completion, stream, invocations as any,
      new DefaultChatMessageTransformer(), new OpenAIChatMessageMapper(),
      { getNumber: () => 1 } as any,
    );
    const adapter = adapterStub();
    const providerStream = sinon.stub();

    providerStream.onFirstCall().resolves(streamOf({
      choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "web_search", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
    }));
    providerStream.onSecondCall().resolves(streamOf({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }));
    adapter.stream = providerStream;

    await collect(service.getResponseStream(adapter, {
      ...requestOptions(), runId: "run-1", conversationId: "conversation-1",
      tools: [{ name: "web" }],
      toolExecutionContext: { userId: "user-1", runId: "run-1", conversation: { id: "conversation-1" } },
    }));

    sinon.assert.calledOnce(invocations.recordProviderToolInvocation);
    sinon.assert.calledOnce(invocations.updateProviderToolInvocation);
    sinon.assert.callOrder(invocations.recordProviderToolInvocation, executor.execute, invocations.updateProviderToolInvocation);

    const recorded = invocations.recordProviderToolInvocation.firstCall.args[0];
    const executed = executor.execute.firstCall.args[0];

    expect(recorded.runId).to.equal(executed.context.runId);
    expect(recorded.provider).to.equal(executed.invocationProvider);
    expect(recorded.providerToolCallId).to.equal(executed.providerToolCallId);
  });

  it("forwards the remaining tool selection to the local stream after approval", async () => {
    const completion = sinon.createStubInstance(ChatCompletionService);
    completion.resumeToolCompletionResponse.resolves({
      kind: "continued", messages: [], continuationTurns: [], remainingTools: [],
    });
    const logger = loggerStub();
    const stream = new ChatCompletionStreamService({} as never, logger as never, {} as never, completion);
    const service = new LocalLLMChatProviderService(completion, stream, {} as never,
      new DefaultChatMessageTransformer(), new OpenAIChatMessageMapper(), { getNumber: () => 1 } as never);
    const adapter = adapterStub();
    const providerStream = sinon.stub().resolves(streamOf({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] }));
    adapter.stream = providerStream;

    await collect(service.getResponseStream(adapter, {
      ...requestOptions(), tools: [{ name: "write" }],
      approvalResumeCheckpoint: { id: "checkpoint", provider: "chat_completions" } as never,
    }));

    sinon.assert.calledOnce(providerStream);
    expect(providerStream.firstCall.args[2].tools).to.deep.equal([]);
  });

  it("enforces required Ollama stream completeness through the production local path", async () => {
    const service = createService({
      getChatCompletion: sinon.stub(),
      handleToolCompletionResponse: sinon.stub(),
    }, 1);
    const adapter = adapterStub();

    adapter.stream = sinon.stub().resolves(streamOf({
      choices: [{
        delta: { content: "partial" },
        finish_reason: "length",
      }],
    }));

    await expectErrorType(
      collect(service.getResponseStream(adapter, {
        ...requestOptions(),
        requireCompleteOutput: true,
      })),
      LLMResponseIncompleteError,
    );
  });
});

function createService(
  chatCompletionService: {
    getChatCompletion: sinon.SinonStub;
    handleToolCompletionResponse: sinon.SinonStub;
  },
  maximumToolCallIterations: number,
  toolInvocationService = {
    recordProviderToolInvocation: sinon.stub(),
    updateProviderToolInvocation: sinon.stub(),
  },
): LocalLLMChatProviderService {
  const logger = loggerStub();
  return new LocalLLMChatProviderService(
    chatCompletionService as any,
    new ChatCompletionStreamService(
      { execute: sinon.stub().resolves({ ok: true }) } as any,
      logger as any,
      { getSchemasForTools: sinon.stub().returns([]) } as any,
    ),
    toolInvocationService as any,
    new DefaultChatMessageTransformer(),
    new OpenAIChatMessageMapper(),
    {
      getNumber: () => maximumToolCallIterations,
    } as any,
  );
}

function toolInvocation(status: "started" | "completed") {
  return {
    type: "tool_invocation" as const,
    toolInvocationId: "ti-1",
    contentItemId: "gaia_tool_invocation_1",
    toolId: "lookup",
    functionName: "lookup",
    status,
  };
}

function adapterStub(): LocalLLMChatAdapter {
  return {
    providerId: "ollama",
    getModelInfo: sinon.stub().resolves({
      id: "ollama/test",
      provider: "ollama",
      providerModel: "test",
      displayName: "test",
      type: "llm",
      maxContextLength: 4_096,
    }),
    validateRequest: sinon.stub().resolves(),
    complete: sinon.stub(),
    stream: sinon.stub(),
  };
}

function requestOptions() {
  return {
    messages: [{
      role: "user" as const,
      content: [{ type: "text" as const, text: "inspect" }],
    }],
    model: "ollama/test",
    userId: "user-1",
  };
}

function completionWithToolCall() {
  return {
    id: "tool",
    object: "chat.completion",
    created: 0,
    model: "test",
    choices: [{
      index: 0,
      finish_reason: "tool_calls",
      logprobs: null,
      message: {
        role: "assistant",
        content: null,
        refusal: null,
        tool_calls: [{
          id: "call-1",
          type: "function",
          function: { name: "lookup", arguments: "{}" },
        }],
      },
    }],
    usage: {
      prompt_tokens: 1,
      completion_tokens: 1,
      total_tokens: 2,
    },
  };
}

function finalCompletion(content: string) {
  return {
    id: "final",
    object: "chat.completion",
    created: 0,
    model: "test",
    choices: [{
      index: 0,
      finish_reason: "stop",
      logprobs: null,
      message: {
        role: "assistant",
        content,
        refusal: null,
      },
    }],
    usage: {
      prompt_tokens: 1,
      completion_tokens: 1,
      total_tokens: 2,
    },
  };
}

async function* streamOf(...chunks: unknown[]) {
  for (const chunk of chunks) yield chunk;
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];

  for await (const value of stream) values.push(value);

  return values;
}

async function expectErrorType(
  promise: Promise<unknown>,
  errorType: typeof LLMResponseIncompleteError,
): Promise<void> {
  try {
    await promise;
    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(error).to.be.instanceOf(errorType);
  }
}

function loggerStub() {
  return {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  };
}
