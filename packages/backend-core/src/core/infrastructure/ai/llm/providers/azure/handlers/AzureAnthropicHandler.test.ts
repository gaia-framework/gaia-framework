import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import type { ToolInvocationService } from "../../../../../../domain/services/tools/ToolInvocationService.js";
import { ClaudeChatMessageMapper } from "../../../../../mappers/chat/anthropic/ClaudeChatMessageMapper.js";
import { ClaudeChatMessageTransformer } from "../../../../../transformers/anthropic/ClaudeChatMessageTransformer.js";
import { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { AzureAnthropicService } from "../services/AzureAnthropicService.js";
import { AzureAnthropicHandler } from "./AzureAnthropicHandler.js";
import type Anthropic from "@anthropic-ai/sdk";
import type { AnthropicMessageStream } from "../../anthropic/AnthropicMessageStream.js";
import { rejects } from 'node:assert/strict';
import type { RunExecutionSession } from '../../../../../../domain/services/runs/RunExecutionSession.js';
import { ToolRoundBudget } from '../../../../../../domain/services/runs/ToolRoundBudget.js';

describe("AzureAnthropicHandler lifecycle events", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  for (const streaming of [false, true]) {
    it(`keeps the reviewed canonical message in the Foundry ${streaming ? 'streaming' : 'buffered'} path`, async () => {
      const service = sandbox.createStubInstance(AzureAnthropicService);
      const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);
      const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
      const config = sandbox.createStubInstance(ConfigService);

      config.getOptional.returns({ 'claude-opus-5': { deploymentName: 'claude-opus-5' } });
      config.getNumber.withArgs('ai.llm.options.maxToolCallIterations').returns(3);
      transformer.transformChatMessage.callsFake(async message => message);

      const native = azureMessage('candidate', 'end_turn', [{ type: 'text', text: 'Unverified draft', citations: null }]);

      service.createToolMessage.resolves(native);
      service.createToolMessageStream.returns(messageStream(native));

      const logger: LoggerService = { debug: sandbox.stub(), info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub() };
      const invocations: ToolInvocationService = { recordProviderToolInvocation: sandbox.stub(), updateProviderToolInvocation: sandbox.stub(), pruneProviderRefsForTerminalRuns: sandbox.stub() };
      const handler = new AzureAnthropicHandler(service, transformer, new ClaudeChatMessageMapper(), logger, toolExecutor, config, invocations);
      const review = sandbox.stub().resolves({ kind: 'final', message: { id: 'reviewed-message', role: 'assistant',
          content: [{ type: 'text', text: 'Verified answer' }] } });
      const options = { messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Read evidence' }] }],
        userId: 'user', model: 'azure/claude-opus-5', beforeFinalCandidate: review };
      const events = [];

      for await (const event of streaming ? handler.getResponseStream(options) : handler.getResponseEvents(options)) events.push(event);

      const terminal = events.at(-1);

      if (!terminal || !('message' in terminal) || !terminal.message) expect.fail('Expected canonical terminal message');

      expect(terminal.message.id).to.equal('reviewed-message');
      expect(JSON.stringify(terminal.message.content)).to.include('Verified answer').and.not.include('Unverified draft');
      expect(events.some(event => event.type === 'message.delta')).to.equal(false);
      sinon.assert.calledOnce(review);
      sinon.assert.notCalled(toolExecutor.execute);
    });
  }

  for (const streaming of [false, true]) {
    for (const supportsTools of [false, true]) {
      it(`forwards the selected effort on the ${streaming ? 'streaming' : 'buffered'} Foundry path ${supportsTools ? 'with' : 'without'} tools`, async () => {
        const service = sandbox.createStubInstance(AzureAnthropicService);
        const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);
        const config = sandbox.createStubInstance(ConfigService);

        config.getOptional.returns({ 'team-opus': { template: 'claude-opus-4-8', deploymentName: 'company-opus-prod', supportsTools } });
        config.getNumber.withArgs('ai.llm.options.maxToolCallIterations').returns(3);
        transformer.transformChatMessage.callsFake(async message => message);

        const native = azureMessage('answer', 'end_turn', [{ type: 'text', text: 'done', citations: null }]);

        service.createMessage.resolves(native);
        service.createToolMessage.resolves(native);
        service.createMessageStream.returns(messageStream(native));
        service.createToolMessageStream.returns(messageStream(native));

        const logger: LoggerService = { debug: sandbox.stub(), info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub() };
        const invocations: ToolInvocationService = { recordProviderToolInvocation: sandbox.stub(), updateProviderToolInvocation: sandbox.stub(), pruneProviderRefsForTerminalRuns: sandbox.stub() };
        const handler = new AzureAnthropicHandler(service, transformer, new ClaudeChatMessageMapper(), logger, sandbox.createStubInstance(DefaultToolExecutor), config, invocations);
        const options = {
          messages: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'Hello' }] }],
          userId: 'user', model: 'azure/team-opus', settings: { reasoningEffort: 'xhigh' as const },
        };

        for await (const _event of streaming ? handler.getResponseStream(options) : handler.getResponseEvents(options)) { /* drain */ }

        const request = supportsTools
          ? (streaming ? service.createToolMessageStream : service.createToolMessage)
          : (streaming ? service.createMessageStream : service.createMessage);

        sinon.assert.calledOnce(request as sinon.SinonStub);
        expect((request as sinon.SinonStub).firstCall.args.at(-1)).to.equal('xhigh');
      });
    }
  }

  for (const rejected of [false, true]) {
    for (const usageKnown of [false, true]) {
      it(`accounts a Foundry summary within the captured cap (${rejected ? 'denied' : 'admitted'}, usage ${usageKnown ? 'known' : 'unknown'})`, async () => {
        const service = sandbox.createStubInstance(AzureAnthropicService);
        const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);

        transformer.transformChatMessage.callsFake(async message => message);
        const config = sandbox.createStubInstance(ConfigService);

        config.getOptional.returns({ 'claude-opus-5': { deploymentName: 'production-claude' } });
        config.getNumber.returns(5);
        const settle = sandbox.stub().resolves();
        const denial = new Error('Shared request budget exhausted');
        const reserve = sandbox.stub().callsFake(async (maxTokens: number) => {
          expect(maxTokens).to.equal(2048);

          if (rejected) throw denial;

          return settle;
        });
        const summary = JSON.stringify({
          objective: 'Finish',
          constraints: [],
          decisions: [],
          completedWork: [],
          remainingWork: [],
          resources: []
        });
        const summaryResponse = azureMessage('summary', 'end_turn', [{ type: 'text', text: summary, citations: null }]);

        service.summarizeContext.resolves({ ...summaryResponse, usage: usageKnown ? summaryResponse.usage : undefined } as never);
        service.createToolMessage.resolves(azureMessage('answer', 'end_turn', [{ type: 'text', text: 'done', citations: null }]));
        const handler = new AzureAnthropicHandler(service, transformer, new ClaudeChatMessageMapper(), {
          debug: sandbox.stub(),
          info: sandbox.stub(),
          error: sandbox.stub(),
          warn: sandbox.stub(),
        }, sandbox.createStubInstance(DefaultToolExecutor), config, {
          recordProviderToolInvocation: sandbox.stub(),
          updateProviderToolInvocation: sandbox.stub(),
          pruneProviderRefsForTerminalRuns: sandbox.stub(),
        });
        const session: RunExecutionSession = {
          authority: { runId: 'run', ownerId: 'worker' },
          toolRoundBudget: new ToolRoundBudget(5),
          prepareExternalTurn: async <T>(_binding: unknown, messages: T[]) => messages,
          getPreparedInput: () => [],
          prepareRequest: async (_binding, input, adapter) => adapter!.compact(input, 100_000),
        };
        const pending = handler.getResponse({
          userId: 'owner',
          model: 'azure/claude-opus-5',
          settings: { maxTokens: 2048 },
          messages: Array.from({ length: 8 }, () => ({ role: 'user' as const, content: [{ type: 'text' as const, text: 'History' }] })),
          toolExecutionContext: {
            userId: 'owner',
            execution: { version: 1, durable: true, maxToolCallRounds: null },
            executionSession: session,
            reserveAdditionalModelRequest: reserve
          },
        });

        if (rejected) {
          await rejects(pending, error => error === denial);

          sinon.assert.notCalled(service.summarizeContext);
          sinon.assert.notCalled(service.createToolMessage);
          sinon.assert.notCalled(settle);
        } else {
          await pending;

          sinon.assert.callOrder(reserve, service.summarizeContext, settle, service.createToolMessage);
          expect(service.summarizeContext.firstCall.args[3]).to.equal(2048);
          sinon.assert.calledOnceWithExactly(settle, {
            inputTokens: usageKnown ? 1 : undefined,
            outputTokens: usageKnown ? 1 : undefined,
            cachedInputTokens: undefined
          });
        }

        sinon.assert.calledOnceWithExactly(reserve, 2048);
      });
    }
  }

  it("emits visible reasoning and durable tool invocation updates without signatures", async () => {
    const service = sandbox.createStubInstance(AzureAnthropicService);
    const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
    const configService = sandbox.createStubInstance(ConfigService);
    const loggerService: LoggerService = {
      debug: sandbox.stub(),
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    };
    const started = {
      type: "tool_invocation" as const,
      toolInvocationId: "invocation-weather",
      contentItemId: "content-weather",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "started" as const,
    };
    const completed = { ...started, status: "completed" as const };
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation: sandbox.stub().resolves(started),
      updateProviderToolInvocation: sandbox.stub().resolves(completed),
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };

    configService.getOptional.returns({
      "claude-opus-5": { deploymentName: "claude-opus-5" },
    });
    configService.getNumber.withArgs("ai.llm.options.maxToolCallIterations").returns(5);
    transformer.transformChatMessage.callsFake(async message => message);
    toolExecutor.execute.resolves({ temperature: 74.8 });
    service.createToolMessage.onCall(0).resolves({
      id: "response-1",
      content: [
        { type: "thinking", thinking: "I should check the weather.", signature: "opaque-signature" },
        {
          type: "tool_use",
          id: "call-weather",
          name: "get_current_weather",
          input: { location: "Monroe, MI" },
          caller: { type: "direct" },
        },
      ],
      stop_reason: "tool_use",
    } as never);
    service.createToolMessage.onCall(1).resolves({
      id: "response-2",
      content: [{ type: "text", text: "It is 74.8 F." }],
      stop_reason: "end_turn",
    } as never);

    const handler = new AzureAnthropicHandler(
      service,
      transformer,
      new ClaudeChatMessageMapper(),
      loggerService,
      toolExecutor,
      configService,
      toolInvocationService,
    );

    const events = [];

    for await (const event of handler.getResponseEvents({
      messages: [{ role: "user", content: [{ type: "text", text: "Weather?" }] }],
      runId: "run-1",
      model: "azure/claude-opus-5",
      userId: "user-1",
      tools: [{ name: "weather" }],
    })) {
      events.push(event);
    }

    expect(events.map(event => event.type)).to.deep.equal([
      "message.reasoning_text.done",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.completed",
    ]);
    expect(events[1]).to.deep.include({ toolInvocation: started });
    expect(events[2]).to.deep.include({ toolInvocation: completed });

    const terminal = events[3];

    if (!("message" in terminal) || !terminal.message) {
      expect.fail("Expected a completed Azure Anthropic message");
    }

    expect(terminal.message.content).to.deep.equal([
      {
        type: "reasoning_text",
        contentItemId: "gaia_reasoning_1",
        text: "I should check the weather.",
      },
      completed,
      { type: "text", contentItemId: "gaia_text_1", text: "It is 74.8 F." },
    ]);
    expect(JSON.stringify(events)).not.to.include("opaque-signature");
  });

  it("uses native Foundry streaming for text, reasoning, and tools", async () => {
    const service = sandbox.createStubInstance(AzureAnthropicService);
    const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
    const configService = sandbox.createStubInstance(ConfigService);
    const loggerService: LoggerService = {
      debug: sandbox.stub(),
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    };
    const started = {
      type: "tool_invocation" as const,
      toolInvocationId: "invocation-weather",
      contentItemId: "content-weather",
      toolId: "weather",
      functionName: "get_current_weather",
      status: "started" as const,
    };
    const completed = { ...started, status: "completed" as const };
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation: sandbox.stub().resolves(started),
      updateProviderToolInvocation: sandbox.stub().resolves(completed),
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };

    configService.getOptional.returns({
      "claude-opus-5": { deploymentName: "claude-opus-5" },
    });
    configService.getNumber.withArgs("ai.llm.options.maxToolCallIterations").returns(5);
    transformer.transformChatMessage.callsFake(async message => message);
    toolExecutor.execute.resolves({ temperature: 74.8 });

    const toolResponse = azureMessage("azure-tool", "tool_use", [
      { type: "thinking", thinking: "Check weather.", signature: "opaque-signature" },
      {
        type: "tool_use",
        id: "call-weather",
        name: "get_current_weather",
        input: { location: "Monroe, MI" },
        caller: { type: "direct" },
      },
    ]);
    const finalResponse = azureMessage("azure-final", "end_turn", [
      { type: "text", text: "It is cloudy.", citations: null },
    ]);

    service.createToolMessageStream.onCall(0).returns(messageStream(toolResponse));
    service.createToolMessageStream.onCall(1).returns(messageStream(finalResponse));

    const handler = new AzureAnthropicHandler(
      service,
      transformer,
      new ClaudeChatMessageMapper(),
      loggerService,
      toolExecutor,
      configService,
      toolInvocationService,
    );

    const events = [];

    for await (const event of handler.getResponseStream({
      messages: [{ role: "user", content: [{ type: "text", text: "Weather?" }] }],
      runId: "run-1",
      model: "azure/claude-opus-5",
      userId: "user-1",
      tools: [{ name: "weather" }],
      assistantContentPrefix: [{
        type: "intermediate_text",
        contentItemId: "gaia_text_1",
        text: "Recovered pre-approval text.",
      }],
    })) {
      events.push(event);
    }

    expect(events.map(event => event.type)).to.deep.equal([
      "message.reasoning_text.delta",
      "message.reasoning_text.done",
      "tool_call",
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "message.delta",
      "message.completed",
    ]);

    const terminal = events.at(-1);

    if (!terminal || !("message" in terminal) || !terminal.message) {
      expect.fail("Expected a completed Azure Anthropic stream");
    }

    expect(terminal.message.content).to.deep.equal([
      {
        type: "intermediate_text",
        contentItemId: "gaia_text_1",
        text: "Recovered pre-approval text.",
      },
      {
        type: "reasoning_text",
        contentItemId: "anthropic_azure-tool_reasoning_0",
        text: "Check weather.",
      },
      completed,
      { type: "text", contentItemId: "gaia_text_2", text: "It is cloudy." },
    ]);
    expect(JSON.stringify(events)).not.to.include("opaque-signature");
  });

  it("parks Foundry Claude approval-required tools without execution", async () => {
    const service = sandbox.createStubInstance(AzureAnthropicService);
    const transformer = sandbox.createStubInstance(ClaudeChatMessageTransformer);
    const toolExecutor = sandbox.createStubInstance(DefaultToolExecutor);
    const configService = sandbox.createStubInstance(ConfigService);
    const loggerService: LoggerService = {
      debug: sandbox.stub(),
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    };
    const started = {
      type: "tool_invocation" as const,
      toolInvocationId: "invocation-calculator",
      toolId: "approval_demo",
      functionName: "approval_required_calculator",
      status: "started" as const,
    };
    const toolInvocationService: ToolInvocationService = {
      recordProviderToolInvocation: sandbox.stub().resolves(started),
      updateProviderToolInvocation: sandbox.stub().resolves({ ...started, status: "requires_approval" }),
      pruneProviderRefsForTerminalRuns: sandbox.stub(),
    };

    configService.getOptional.returns({
      "claude-opus-5": { deploymentName: "claude-opus-5" },
    });
    configService.getNumber.withArgs("ai.llm.options.maxToolCallIterations").returns(5);
    transformer.transformChatMessage.callsFake(async message => message);
    service.createToolMessage.resolves({
      id: "azure-approval",
      content: [{
        type: "tool_use",
        id: "call-calculator",
        name: "approval_required_calculator",
        input: { a: 1, b: 2 },
        caller: { type: "direct" },
      }],
      stop_reason: "tool_use",
    } as never);

    const checkpoint = {
      id: "checkpoint-azure",
      runId: "run-1",
      provider: "anthropic_messages",
      toolCalls: [{
        providerCallId: "call-calculator",
        toolName: "approval_required_calculator",
        toolArguments: { a: 1, b: 2 },
        toolArgumentsHash: "hash",
        approvalRequired: true,
        approvalStatus: "pending",
        executionStatus: "pending",
      }],
    };
    const runApprovalService = {
      evaluateToolCallBatch: sandbox.stub().resolves({
        kind: "approval_required",
        approvalRequest: {
          id: "approval-azure",
          summary: "Approve calculator",
          createdAt: new Date(),
          gatedToolCalls: [{
            providerCallId: "call-calculator",
            toolName: "approval_required_calculator",
            toolArgumentsHash: "hash",
            summary: "Approve calculator",
          }],
        },
        checkpoint,
      }),
      hashToolArguments: sandbox.stub().returns("hash"),
      buildCompletedToolCalls: sandbox.stub().returns([]),
    };
    const handler = new AzureAnthropicHandler(
      service,
      transformer,
      new ClaudeChatMessageMapper(),
      loggerService,
      toolExecutor,
      configService,
      toolInvocationService,
      runApprovalService as never,
      {} as never,
    );

    const events = [];

    for await (const event of handler.getResponseEvents({
      messages: [{ role: "user", content: [{ type: "text", text: "Calculate" }] }],
      runId: "run-1",
      model: "azure/claude-opus-5",
      userId: "user-1",
      tools: [{ name: "approval_demo" }],
    }))
      events.push(event);

    expect(events.map(event => event.type)).to.deep.equal([
      "message.tool_invocation.updated",
      "message.tool_invocation.updated",
      "approval.required",
    ]);
    sinon.assert.notCalled(toolExecutor.execute);
    expect(runApprovalService.evaluateToolCallBatch.firstCall.args[0].continuationProtection).to.deep.equal({
      transport: "azure_foundry",
      model: "azure/claude-opus-5",
    });
  });
});

function messageStream(finalMessage: Anthropic.Messages.Message): AnthropicMessageStream {
  const events: Anthropic.Messages.MessageStreamEvent[] = [{
    type: "message_start",
    message: { ...finalMessage, content: [], stop_reason: null },
  }];

  finalMessage.content.forEach((block, index) => {
    if (block.type === "thinking") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: block.thinking },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature: block.signature },
      });
    } else if (block.type === "text") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { ...block, text: "" },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: block.text },
      });
    } else if (block.type === "tool_use") {
      events.push({
        type: "content_block_start",
        index,
        content_block: { ...block, input: {} },
      });
      events.push({
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
      });
    }
    events.push({ type: "content_block_stop", index });
  });
  events.push({
    type: "message_delta",
    delta: {
      container: null,
      stop_details: null,
      stop_reason: finalMessage.stop_reason,
      stop_sequence: null,
    },
    usage: {
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      input_tokens: null,
      output_tokens: finalMessage.usage.output_tokens,
      output_tokens_details: null,
      server_tool_use: null,
    },
  });
  events.push({ type: "message_stop" });

  return {
    currentMessage: finalMessage,
    abort() {},
    async finalMessage() {
      return finalMessage;
    },
    async *[Symbol.asyncIterator]() {
      yield* events;
    },
  };
}

function azureMessage(
  id: string,
  stopReason: Anthropic.Messages.StopReason,
  content: Anthropic.Messages.ContentBlock[],
): Anthropic.Messages.Message {
  return {
    id,
    container: null,
    content,
    model: "claude-opus-5",
    role: "assistant",
    stop_details: null,
    stop_reason: stopReason,
    stop_sequence: null,
    type: "message",
    diagnostics: null,
    usage: {
      cache_creation: null,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
      inference_geo: null,
      input_tokens: 1,
      output_tokens: 1,
      output_tokens_details: null,
      server_tool_use: null,
      service_tier: "standard",
      speed: null,
    },
  };
}
