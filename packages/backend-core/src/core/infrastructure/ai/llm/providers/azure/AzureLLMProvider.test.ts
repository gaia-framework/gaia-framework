import { rejects } from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { AzureLLMProvider } from "./AzureLLMProvider.js";
import { AIExecutionFailure } from "../../../../../domain/errors/AIExecutionFailure.js";
import type { ReasoningEffort } from "../../../../../domain/models/llms/LLMSettings.js";
import type { AzureDeploymentMap } from "./AzureConfig.js";

describe("AzureLLMProvider streaming", () => {
  it("advertises Messages final review only when the native tool-loop path is enabled", () => {
    const router = { resolve: sinon.stub() };
    const provider = createProvider(router, {
      "messages-with-tools": { template: "claude-sonnet-4-6", supportsTools: true },
      "messages-without-tools": { template: "claude-sonnet-4-6", supportsTools: false },
      "custom-messages": { deploymentName: "custom-messages", supportedApis: ["messages"], maxContextLength: 128000 },
      "responses-without-tools": { template: "gpt-5.5", supportsTools: false },
    });

    expect(provider.supportsFinalCandidatePolicy("azure/messages-with-tools")).to.equal(true);
    expect(provider.supportsFinalCandidatePolicy("azure/messages-without-tools")).to.equal(false);
    expect(provider.supportsFinalCandidatePolicy("azure/custom-messages")).to.equal(false);
    expect(provider.supportsFinalCandidatePolicy("azure/responses-without-tools")).to.equal(true);
    sinon.assert.notCalled(router.resolve);
  });

  it("rejects tool-free completion when either the public alias or deployment model enables deep research", () => {
    const router = { resolve: sinon.stub() };
    const provider = createProvider(router, {
      "friendly-research": { template: "gpt-5.5", deploymentName: "o3-deep-research-production" },
      "deep-research-label": { template: "gpt-5.5", deploymentName: "production-chat" },
      "friendly-chat": { template: "gpt-5.5", deploymentName: "production-chat" },
    });

    expect(provider.supportsToolFreeCompletion("azure/friendly-research")).to.equal(false);
    expect(provider.supportsToolFreeCompletion("azure/deep-research-label")).to.equal(false);
    expect(provider.supportsToolFreeCompletion("azure/friendly-chat")).to.equal(true);
    expect(provider.supportsToolFreeCompletion("azure/unknown")).to.equal(false);
    sinon.assert.notCalled(router.resolve);
  });

  it('advertises strict output only for capable Responses deployments and rejects unsupported requests before routing', async () => {
    const router = { resolve: sinon.stub() };
    const provider = createProvider(router, {
      sol: { template: 'gpt-6-sol' },
      chat: { template: 'gpt-4o', supportedApis: ['chat_completions'], api: 'chat_completions' },
      messages: { template: 'claude-sonnet-4-6' },
    });
    expect(provider.supportsStructuredOutput('azure/sol')).to.equal(true);
    for (const id of ['chat', 'messages', 'unknown']) expect(provider.supportsStructuredOutput('azure/' + id)).to.equal(false);
    const options = { model: 'azure/chat', userId: 'owner', messages: [], outputSchema: { name: 'answer', schema: { type: 'object' } } };
    await rejects(provider.getResponse(options), /tool-free Azure Responses/);
    await rejects(provider.getResponseEvents(options).next(), /tool-free Azure Responses/);
    await rejects(provider.getResponseStream({ ...options, model: 'azure/sol', tools: [{ name: 'read' }] }).next(), /tool-free Azure Responses/);
    sinon.assert.notCalled(router.resolve);
  });

  it("keeps ordinary Azure Chat Completions available without advertising strict grounding completion", async () => {
    const message = { role: 'assistant' as const, content: [{ type: 'text' as const, text: 'Ordinary chat response.' }] };
    const handler = { getResponse: sinon.stub().resolves(message) };
    const router = { resolve: sinon.stub().returns(handler) };
    const provider = createProvider(router, {
      'custom-chat': { deploymentName: 'chat-deployment', supportsTools: true, supportedApis: ['chat_completions'], maxContextLength: 128000 },
      'selected-chat': { template: 'gpt-5.5', supportedApis: ['responses', 'chat_completions'], api: 'chat_completions' },
      'responses': { template: 'gpt-5.5' },
      'messages': { template: 'claude-sonnet-4-6' },
    });

    expect(provider.supportsToolFreeCompletion('azure/custom-chat')).to.equal(false);
    expect(provider.supportsToolFreeCompletion('azure/selected-chat')).to.equal(false);
    expect(provider.supportsToolFreeCompletion('azure/responses')).to.equal(true);
    expect(provider.supportsToolFreeCompletion('azure/messages')).to.equal(true);
    expect(provider.supportsToolFreeCompletion('azure/unknown')).to.equal(false);
    expect(provider.supportsFinalCandidatePolicy('azure/custom-chat')).to.equal(false);
    expect(provider.supportsFinalCandidatePolicy('azure/selected-chat')).to.equal(false);
    expect(provider.supportsFinalCandidatePolicy('azure/responses')).to.equal(true);
    expect(provider.supportsFinalCandidatePolicy('azure/messages')).to.equal(true);
    expect(provider.supportsFinalCandidatePolicy('azure/unknown')).to.equal(false);

    const ordinary = options('azure/custom-chat');

    expect(await provider.getResponse(ordinary)).to.deep.equal(message);
    sinon.assert.calledOnceWithExactly(handler.getResponse, { ...ordinary, settings: { maxTokens: 8_192 } });
  });

  it('applies the resolved ceiling to direct and delegated requests across all three Azure APIs', async () => {
    const handler = { getResponse: sinon.stub().resolves({ role: 'assistant', content: [] }) };
    const provider = createProvider({ resolve: sinon.stub().returns(handler) }, {
      responses: { template: 'gpt-5.4' },
      messages: { template: 'claude-sonnet-5-5' },
      chat: { supportedApis: ['chat_completions'], maxContextLength: 64_000, maxOutputTokens: 12_000 },
    });

    await provider.getResponse(options('azure/messages'));
    await collect(provider.getResponseStream(options('azure/responses')));
    await collect(provider.getResponseEvents(options('azure/chat')));
    await provider.getResponse({
      ...options('azure/responses'),
      toolExecutionContext: { userId: 'user-1', subagentBudget: true },
    });
    await provider.getResponse({ ...options('azure/messages'), settings: { maxTokens: 2_048 } });

    expect(handler.getResponse.getCalls().map(call => call.args[0].settings.maxTokens)).to.deep.equal([
      128_000, 128_000, 12_000, 8_192, 2_048,
    ]);
  });

  it('resolves Messages and Responses allowances from the deployment, model and caller', () => {
    const provider = createProvider({ resolve: sinon.stub() }, {
      claude: { template: 'claude-sonnet-5-5', deploymentName: 'sonnet-prod' },
      restricted: { template: 'claude-sonnet-5-5', maxOutputTokens: 16_384, defaultSettings: { maxTokens: 3_500 } },
      'gpt-5.4': {},
      'gpt-4o': {},
      recent: { template: 'gpt-4o', maxOutputTokens: 16_384 },
      smaller: { template: 'gpt-4o', maxOutputTokens: 1_024 },
    });

    expect(provider.resolveRequestSettings('azure/claude').maxTokens).to.equal(128_000);
    expect(provider.resolveRequestSettings('azure/restricted').maxTokens).to.equal(3_500);
    expect(provider.resolveRequestSettings('azure/restricted', { maxTokens: 12_000 }).maxTokens).to.equal(12_000);
    expect(() => provider.resolveRequestSettings('azure/restricted', { maxTokens: 16_385 })).to.throw(AIExecutionFailure);
    expect(provider.resolveRequestSettings('azure/gpt-5.4').maxTokens).to.equal(128_000);
    expect(provider.resolveRequestSettings('azure/gpt-4o').maxTokens).to.equal(4_096);
    expect(provider.resolveRequestSettings('azure/gpt-4o', { maxTokens: 16_384 }).maxTokens).to.equal(16_384);
    expect(provider.resolveRequestSettings('azure/recent').maxTokens).to.equal(16_384);
    expect(provider.resolveRequestSettings('azure/smaller').maxTokens).to.equal(1_024);
  });

  it('resolves a Foundry Claude thinking allowance before reservation without expanding explicit caps', () => {
    const provider = createProvider({ resolve: sinon.stub() }, {
      'claude-haiku-4-5': { supportedApis: ['messages'], maxContextLength: 200_000, maxOutputTokens: 64_000 },
    });

    expect(provider.resolveRequestSettings('azure/claude-haiku-4-5').maxTokens).to.equal(64_000);
    expect(provider.resolveRequestSettings('azure/claude-haiku-4-5', { maxTokens: 12000 }).maxTokens).to.equal(12000);
    expect(provider.resolveRequestSettings('azure/claude-haiku-4-5', { maxTokens: 8192 }).maxTokens).to.equal(8192);
    expect(() => provider.resolveRequestSettings('azure/claude-haiku-4-5', { maxTokens: 1024 })).to.throw(AIExecutionFailure);
  });

  it("lists only valid enabled deployment routes", async () => {
    const provider = createProvider({ resolve: sinon.stub() }, {
      "team-sol": { template: "gpt-6.1-sol", deploymentName: "production-sol", api: "responses" },
      "implicit-responses": { template: "gpt-4o", supportedApis: ["chat_completions", "responses"] },
      "selected-chat": { template: "gpt-4o", supportedApis: ["chat_completions"], api: "chat_completions" },
      "anthropic": { template: "claude-sonnet-4-6" },
      "disabled": { template: "gpt-6.1-sol", enabled: false },
      "invalid": { template: "gpt-6.1-sol", api: "chat_completions" },
    });

    expect(await provider.isValidModel("azure/team-sol")).to.equal(true);
    expect(await provider.isValidModel("azure/implicit-responses")).to.equal(true);
    expect(await provider.isValidModel("azure/selected-chat")).to.equal(true);
    expect(await provider.isValidModel("azure/anthropic")).to.equal(true);

    expect((await provider.getModels()).map(info => info.id)).not.to.include("azure/invalid");
    for (const name of ["disabled", "invalid", "unknown"]) {
      expect(await provider.isValidModel(`azure/${name}`), name).to.equal(false);
    }

    expect(await createProvider({ resolve: sinon.stub() }, { "gpt-6.1-sol": {} }, false)
      .isValidModel("azure/gpt-6.1-sol")).to.equal(false);
  });

  it("validates a Foundry Claude effort from its template, not its deployment name", async () => {
    const provider = createProvider({ resolve: sinon.stub() }, {
      "team-opus": { template: "claude-opus-4-8", deploymentName: "company-opus-prod" },
      "team-legacy": { template: "claude-opus-4-6", deploymentName: "company-legacy-prod" },
    });

    await provider.validateSettings("azure/team-opus", { reasoningEffort: "xhigh" });
    await provider.validateSettings("azure/team-legacy", { reasoningEffort: "max" });

    await rejects(Promise.resolve().then(() => provider.validateSettings("azure/team-legacy", { reasoningEffort: "xhigh" })));
  });

  it("validates Astra efforts before any handler receives a request", async () => {
    const router = { resolve: sinon.stub() };
    const provider = createProvider(router);

    for (const reasoningEffort of ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const) {
      await provider.validateSettings("azure/team-astra", { reasoningEffort });
    }

    const request = { ...options("azure/team-astra"), settings: { reasoningEffort: "ultra" as ReasoningEffort } };

    for (const invoke of [
      () => provider.getResponse(request),
      () => collect(provider.getResponseStream(request)),
      () => collect(provider.getResponseEvents(request)),
    ]) {
      let failure: unknown;

      try {
        await invoke();
      } catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(Error);
      expect((failure as Error).message).to.include('Model azure/team-astra does not support reasoning effort "ultra"');
    }

    sinon.assert.notCalled(router.resolve);
  });

  it("delegates native streaming to the selected handler", async () => {
    const nativeEvent = {
      event: "message.delta",
      type: "message.delta",
      delta: "hello",
      sequence_number: 1,
    };
    const handler = {
      getResponse: sinon.stub(),
      getResponseStream: sinon.stub().callsFake(async function*() {
        yield nativeEvent;
      }),
    };
    const router = { resolve: sinon.stub().returns(handler) };
    const provider = createProvider(router);

    const events = await collect(provider.getResponseStream(options("azure/gpt-5.5")));

    expect(events).to.deep.equal([nativeEvent]);
    sinon.assert.calledOnce(handler.getResponseStream);
    expect(handler.getResponseStream.firstCall.args[0].settings.maxTokens).to.equal(128_000);
    sinon.assert.notCalled(handler.getResponse);
  });

  it("assigns ordered sequence numbers to lifecycle-only handler events", async () => {
    const handler = {
      getResponse: sinon.stub(),
      getResponseStream: sinon.stub().callsFake(async function*() {
        yield {
          event: "message.reasoning_text.done",
          type: "message.reasoning_text.done",
          text: "Checking the request.",
        };
        yield {
          event: "message.tool_invocation.updated",
          type: "message.tool_invocation.updated",
          toolInvocation: {
            type: "tool_invocation",
            toolInvocationId: "tool-1",
            toolId: "weather",
            functionName: "get_current_weather",
            status: "completed",
          },
        };
      }),
    };
    const provider = createProvider({ resolve: sinon.stub().returns(handler) });

    const events = await collect(provider.getResponseStream(options("azure/gpt-5.5")));

    expect(events.map(event => event.sequence_number)).to.deep.equal([1, 2]);
  });

  it("emits one completed event when the selected handler has no native stream", async () => {
    const message = { role: "assistant" as const, content: [{ type: "text" as const, text: "done" }] };
    const handler = { getResponse: sinon.stub().resolves(message) };
    const provider = createProvider({ resolve: sinon.stub().returns(handler) });

    const events = await collect(provider.getResponseStream(options("azure/gpt-5.5")));

    expect(events).to.deep.equal([{
      event: "message.completed",
      type: "message.completed",
      message,
      sequence_number: 1,
    }]);
  });

  it("rejects an unknown model before resolving a handler", async () => {
    const router = { resolve: sinon.stub() };
    const provider = createProvider(router);

    let failure: unknown;

    try {
      await collect(provider.getResponseStream(options("azure/unknown")));
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include("is not supported");
    sinon.assert.notCalled(router.resolve);
  });

  it("propagates a final-only handler failure instead of returning Assistant speech", async () => {
    const providerFailure = new Error("provider unavailable");
    const handler = { getResponse: sinon.stub().rejects(providerFailure) };
    const provider = createProvider({ resolve: sinon.stub().returns(handler) });

    let failure: unknown;

    try {
      await provider.getResponse(options("azure/gpt-5.5"));
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(providerFailure);
  });
});

function createProvider(
  router: { resolve: sinon.SinonStub },
  deployments: AzureDeploymentMap = { "gpt-5.5": {}, "team-astra": { template: "gpt-6-astra", deploymentName: "production-chat" } },
  enabled = true,
) {
  const configService = {
    getOptional: sinon.stub().returns(deployments),
    getBoolean: sinon.stub().returns(enabled),
  };
  return new AzureLLMProvider(
    { error: sinon.stub() } as any,
    router as any,
    configService as any,
  );
}

function options(model: string) {
  return {
    messages: [],
    model,
    userId: "user-1",
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];

  for await (const value of stream) values.push(value);

  return values;
}
