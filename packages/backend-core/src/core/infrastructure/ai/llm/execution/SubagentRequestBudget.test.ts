import { AIExecutionFailure } from '../../../../domain/errors/AIExecutionFailure.js';
import { expect } from "chai";
import sinon from "sinon";
import type Anthropic from "@anthropic-ai/sdk";
import { AnthropicService } from "../providers/anthropic/AnthropicService.js";
import { AzureAnthropicService } from "../providers/azure/services/AzureAnthropicService.js";
import { AzureFoundryService } from "../providers/azure/services/AzureFoundryService.js";
import { GroqService } from "../providers/groq/GroqService.js";
import { OpenAIChatCompletionsService } from "../providers/openai/chat-completions/OpenAIChatCompletionsService.js";
import { anthropicModelInfo } from "../providers/anthropic/AnthropicConfig.js";
import { openaiModelInfo } from "../providers/openai/OpenAIConfig.js";
import { modelRequestOptions } from "./ModelRequestPolicy.js";
import type { AnthropicMessageStream } from "../providers/anthropic/AnthropicMessageStream.js";
import type { ToolExecutionContext } from "../../../../domain/models/tools/ToolExecutionContext.js";

const child: ToolExecutionContext = { userId: "owner", subagentBudget: true };
const parent: ToolExecutionContext = { userId: "owner", subagentCoordination: true };
const config = { getString: () => "test-key", getOptional: () => undefined } as any;
const logger = { error: () => {}, info: () => {} } as any;
const tools = { toTools: () => [], getSchemasForTools: () => [] } as any;
const completion = {
  id: "response", object: "chat.completion", created: 1, model: "test",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "done" } }],
};

function stubAnthropicTransport(service: AzureAnthropicService | AnthropicService, client: unknown): void {
  if (service instanceof AzureAnthropicService) {
    sinon.stub(service as any, "getAnthropicClient").returns(client);
  } else {
    Reflect.set(service, "anthropic", client);
  }
}

function anthropicMessageStream() {
  const message: Anthropic.Messages.Message = {
    id: "message", type: "message", role: "assistant", model: "test",
    content: [{ type: "text", text: "done", citations: null }],
    container: null, diagnostics: null, stop_details: null,
    stop_reason: "end_turn", stop_sequence: null,
    usage: {
      cache_creation: null, cache_creation_input_tokens: null, cache_read_input_tokens: null,
      inference_geo: null, input_tokens: 1, output_tokens: 1, output_tokens_details: null,
      server_tool_use: null, service_tier: "standard", speed: null,
    },
  };
  const abort = sinon.stub<[], void>();
  const finalMessage = sinon.stub<[], Promise<Anthropic.Messages.Message>>().resolves(message);
  const stream: AnthropicMessageStream = {
    currentMessage: message,
    abort,
    finalMessage,
    async *[Symbol.asyncIterator]() {
      yield { type: "message_start", message } as const;
      yield { type: "message_stop" } as const;
    },
  };

  return { stream, abort, finalMessage };
}

describe("delegated physical provider request budget", () => {
  it("retains ordinary SDK retry defaults and abort signals", () => {
    const signal = new AbortController().signal;

    expect(modelRequestOptions()).to.be.undefined;
    expect(modelRequestOptions(signal)).to.deep.equal({ signal });

    for (const context of [child, parent]) {
      expect(modelRequestOptions(signal, context)).to.deep.equal({ signal, maxRetries: 0 });
    }
  });

  for (const azure of [false, true]) {
    const provider = azure ? "Azure Anthropic" : "Anthropic";

    for (const method of ["createMessage", "createToolMessage", "createMessageStream", "createToolMessageStream"] as const) {
      it(`${provider} ${method} honors the reserved cap and forbids hidden retries`, async () => {
        const create = sinon.stub().resolves({});
        const response = anthropicMessageStream();
        const stream = sinon.stub().returns(response.stream);
        const service = azure
          ? new AzureAnthropicService(logger, tools, config)
          : new AnthropicService(logger, tools, config);
        const directModel = anthropicModelInfo.find(model => model.providerModel === "claude-sonnet-5")!;
        const model = azure ? { ...directModel, id: "azure/claude-sonnet-5" } : directModel;

        (service as any).modelMap = new Map([[model.id, model]]);
        stubAnthropicTransport(service, { messages: { create, stream } });
        const signal = new AbortController().signal;
        const invoke = (cap?: number, context: ToolExecutionContext | undefined = child) => method.includes("Tool")
          ? (service[method] as any)([], model, [], "instructions", cap, signal, ...(azure ? [] : [undefined, undefined]), context)
          : (service[method] as any)([], model.id, "instructions", cap, signal, ...(azure ? [] : [undefined, undefined]), context);

        await invoke(4096);
        await invoke();

        sinon.assert.notCalled(create);
        sinon.assert.calledTwice(stream);
        expect(stream.firstCall.args[0].max_tokens).to.equal(4096);
        expect(stream.secondCall.args[0].max_tokens).to.equal(8192);
        expect(stream.firstCall.args[1]).to.deep.equal({ signal, maxRetries: 0 });
        expect(stream.secondCall.args[1]).to.deep.equal({ signal, maxRetries: 0 });

        if (method.endsWith("Stream")) {
          sinon.assert.notCalled(response.finalMessage);
          sinon.assert.notCalled(response.abort);
        } else {
          sinon.assert.calledTwice(response.finalMessage);
          sinon.assert.calledTwice(response.abort);
        }
      });
    }

    for (const method of ["createMessage", "createToolMessage", "createMessageStream", "createToolMessageStream"] as const) {
      it(`${provider} ${method} fits manual thinking inside the delegated default reservation`, async () => {
        const service = azure ? new AzureAnthropicService(logger, tools, config) : new AnthropicService(logger, tools, config);
        const directModel = anthropicModelInfo.find(model => model.providerModel === 'claude-haiku-4-5')!;
        const model = azure ? { ...directModel, id: 'azure/claude-haiku-4-5' } : directModel;

        (service as any).modelMap = new Map([[model.id, model]]);
        const response = anthropicMessageStream();
        const stream = sinon.stub().returns(response.stream);

        stubAnthropicTransport(service, { messages: { stream } });

        if (method.includes('Tool')) await (service[method] as any)([], model, [], undefined, undefined, undefined, ...(azure ? [] : [undefined, undefined]), child);
        else await (service[method] as any)([], model.id, undefined, undefined, undefined, ...(azure ? [] : [undefined, undefined]), child);

        sinon.assert.calledOnce(stream);
        expect(stream.firstCall.args[0]).to.include({ max_tokens: 8192 });
        expect(stream.firstCall.args[0].thinking).to.deep.equal({ type: 'enabled', budget_tokens: 8191 });
        expect(stream.firstCall.args[1]).to.deep.equal({ maxRetries: 0 });
      });
    }

    it(`${provider} rejects manual thinking when the reserved cap cannot fit its minimum`, async () => {
      const service = azure
        ? new AzureAnthropicService(logger, tools, config)
        : new AnthropicService(logger, tools, config);
      const directModel = anthropicModelInfo.find(model => model.providerModel === "claude-haiku-4-5")!;
      const model = azure ? { ...directModel, id: "azure/claude-haiku-4-5" } : directModel;

      (service as any).modelMap = new Map([[model.id, model]]);
      const create = sinon.stub().resolves({});
      const response = anthropicMessageStream();
      const stream = sinon.stub().returns(response.stream);

      stubAnthropicTransport(service, { messages: { create, stream } });
      let rejection: any;

      try { await (service.createMessage as (...args: any[]) => any)([], model.id, undefined, 1024, undefined, ...(azure ? [] : [undefined, undefined]), child); }
      catch (error) { rejection = error; }

      expect(rejection?.code).to.equal("provider_request_rejected");
      expect(() => (service.createMessageStream as (...args: any[]) => any)([], model.id, undefined, 1024, undefined, ...(azure ? [] : [undefined, undefined]), child))
        .to.throw(AIExecutionFailure).with.property("code", "provider_request_rejected");
      sinon.assert.notCalled(create);
      sinon.assert.notCalled(stream);

      // Ordinary calls keep bounded thinking while allowing the full model response.
      await service.createMessage([], model.id);

      sinon.assert.notCalled(create);
      sinon.assert.calledOnce(stream);
      expect(stream.firstCall.args[0].max_tokens).to.equal(64_000);
      expect(stream.firstCall.args[0].thinking).to.deep.equal({ type: 'enabled', budget_tokens: 10_000 });
      expect(stream.firstCall.args[1]).to.be.undefined;
      sinon.assert.calledOnce(response.finalMessage);
      sinon.assert.calledOnce(response.abort);
    });
  }

  it("Groq applies explicit and delegated default caps to buffered and streamed requests", async () => {
    const service = new GroqService(tools, config);
    const create = sinon.stub().resolves(completion);

    (service as any).groq = { chat: { completions: { create } } };
    await service.getChatCompletion([], "groq/llama3-8b-8192", [], { maxTokens: 256 }, undefined, child);
    await service.getChatCompletionStream([], "groq/llama3-8b-8192", [], undefined, undefined, parent);
    await service.getChatCompletion([], "groq/llama3-8b-8192", [], { maxTokens: 512 });

    expect(create.firstCall.args[0].max_completion_tokens).to.equal(256);
    expect(create.secondCall.args[0]).to.include({ max_completion_tokens: 2048, stream: true });
    expect(create.firstCall.args[1]).to.deep.equal({ maxRetries: 0 });
    expect(create.secondCall.args[1]).to.deep.equal({ maxRetries: 0 });
    expect(create.thirdCall.args[0].max_completion_tokens).to.equal(512);
    expect(create.thirdCall.args[1]).to.be.undefined;
  });

  it("OpenAI Chat streams use the physical cap and disable retries only for delegation", async () => {
    const create = sinon.stub().resolves({});
    const service = new OpenAIChatCompletionsService(logger, tools, { chat: { completions: { create } } } as any, config);

    await service.getChatCompletionStream([], openaiModelInfo[0].id, [], undefined, undefined, parent);
    await service.getChatCompletionStream([], openaiModelInfo[0].id, [], { maxTokens: 512 });

    expect(create.firstCall.args[0].max_completion_tokens).to.equal(8192);
    expect(create.firstCall.args[1]).to.deep.equal({ maxRetries: 0 });
    expect(create.secondCall.args[0].max_completion_tokens).to.equal(512);
    expect(create.secondCall.args[1]).to.be.undefined;
  });

  it("Azure Chat caps buffered continuations and streams and disables delegated retries", async () => {
    const create = sinon.stub().resolves(completion);
    const chat = { getChatCompletion: async (request: any, ...args: any[]) => request(...args) } as any;
    const service = new AzureFoundryService(tools, logger, chat, { ...config, getNumber: () => 2 } as any);

    sinon.stub(service as any, "getAzureOpenAIClient").returns({ chat: { completions: { create } } });
    await service.getModelResponse([], "deployment", "owner", [], undefined, undefined, undefined, parent);
    await service.getModelResponseStream([], "deployment", [], { maxTokens: 256 }, undefined, child);
    await service.getModelResponseStream([], "deployment", [], { maxTokens: 512 });

    expect(create.firstCall.args[0].max_tokens).to.equal(8192);
    expect(create.firstCall.args[1]).to.deep.equal({ maxRetries: 0 });
    expect(create.secondCall.args[0]).to.include({ max_tokens: 256, stream: true });
    expect(create.secondCall.args[1]).to.deep.equal({ maxRetries: 0 });
    expect(create.thirdCall.args[1]).to.be.undefined;
  });
});
