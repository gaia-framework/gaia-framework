import { expect } from "chai";
import sinon from "sinon";
import { OpenAIChatMessageMapper } from "../../../../../mappers/chat/openai/OpenAIChatMessageMapper.js";
import { OpenAIResponsesApiMessageMapper } from "../../../../../mappers/chat/openai/OpenAIResponsesApiMessageMapper.js";
import { AzureOpenAIHandler } from "./AzureOpenAIHandler.js";
import { VoiceContextSuspended } from "../../../../../../domain/errors/VoiceContextSuspended.js";
import { ResponsesApiStreamService } from "../../../../../services/chat/ResponsesApiStreamService.js";
import { ChatCompletionStreamService } from "../../../../../services/chat/ChatCompletionStreamService.js";
import { LLMResponseIncompleteError } from "../../../../../../domain/errors/LLMResponseIncompleteError.js";
import { OpenAIResponsesApiService } from "../../openai/responses/OpenAIResponsesApiService.js";
import type { LLMResponseOptions } from "../../../../../../domain/ports/ai/llm/LLMProvider.js";

const CUSTOM_CHAT_DEPLOYMENT = {
  deploymentName: "custom-chat-deployment",
  supportedApis: ["chat_completions"],
  maxContextLength: 128_000,
};

describe("AzureOpenAIHandler", () => {
  it("isolates Responses endpoint and key by GAIA alias for buffered, streamed and context requests", async () => {
    const responses = sinon.createStubInstance(OpenAIResponsesApiService);
    responses.getResponse.resolves({ kind: "completed", response: { output: [] }, finalMessage: { role: "assistant", content: [] } } as never);
    const streams = sinon.createStubInstance(ResponsesApiStreamService);
    streams.getResponseStream.callsFake(async function*() { yield* []; });

    const deployment = { template: "gpt-6.2-sol", deploymentName: "same-name" };
    const connections = {
      one: { endpoint: "https://one.example.test", apiKey: "key-one" },
      two: { endpoint: "https://two.example.test/api/projects/proj", apiKey: "key-two" },
    };
    const handler = createHandler({ one: { ...deployment, connection: "one" }, "azure/two": { ...deployment, connection: "two" } },
      responses, {}, streams, undefined, connections);

    for (const alias of ["two", "one", "two"] as const) {
      const { endpoint, apiKey } = connections[alias];
      const request = { ...options("azure/" + alias), toolExecutionContext: { userId: "owner", executionSession: {} as never } };
      const baseURL = endpoint + "/openai/v1/";
      await handler.getResponse(request);
      await collect(handler.getResponseStream(request));

      expect(responses.getResponse.lastCall.args[1]).to.include({ apiKey, baseURL });
      expect(streams.getResponseStream.lastCall.args[2]).to.include({ apiKey, baseUrl: baseURL });
      expect(responses.createContextAdapter.lastCall.args[1]).to.include({ apiKey, baseURL });
    }
  });

  it('passes the same strict output schema to Azure Responses and its streaming context counter', async () => {
    const result = { kind: 'completed', finalMessage: { role: 'assistant', content: [] } };
    const responses = { getResponse: sinon.stub().resolves(result), createContextAdapter: sinon.stub().returns({}) };
    const streams = { getResponseStream: sinon.stub().returns((async function* () { })()) };
    const handler = createHandler({ 'gpt-6-sol': {} }, responses, {}, streams);
    const outputSchema = { name: 'answer', schema: { type: 'object' } };
    const request = { ...options('azure/gpt-6-sol'), outputSchema,
      toolExecutionContext: { userId: 'owner', executionSession: {} as never } };
    await handler.getResponse(request);
    await collect(handler.getResponseStream(request));
    expect(responses.getResponse.firstCall.args[0].outputSchema).to.equal(outputSchema);
    expect(streams.getResponseStream.firstCall.args[1].outputSchema).to.equal(outputSchema);
    expect(responses.createContextAdapter.firstCall.args[0].outputSchema).to.equal(outputSchema);
  });

  it("forwards native final review to Responses and preserves its canonical message", async () => {
    const message = { role: "assistant" as const, id: "reviewed", content: [{ type: "text" as const, text: "Reviewed" }, { type: "image" as const, url: "https://example.com/image.png" }] };
    const policy: NonNullable<LLMResponseOptions['beforeFinalCandidate']> = async () => ({ kind: "final", message });
    const responses = { getResponse: sinon.stub().resolves({ kind: "completed", response: { output: [] }, finalMessage: message }) };
    const handler = createHandler({ "gpt-5.4": {} }, responses, {});

    expect(await handler.getResponse({ ...options("azure/gpt-5.4"), beforeFinalCandidate: policy })).to.equal(message);
    expect(responses.getResponse.firstCall.args[0].beforeFinalCandidate).to.equal(policy);
    expect(typeof responses.getResponse.firstCall.args[3]).to.equal("function");
  });

  it("forwards the native stream policy and rejects it on Chat Completions", async () => {
    const policy: NonNullable<LLMResponseOptions['beforeFinalCandidate']> = async candidate => ({ kind: "final", message: candidate });
    const responsesStream = { getResponseStream: sinon.stub().callsFake(async function* () { yield* []; }) };
    const foundry = { getModelResponse: sinon.stub() };
    const handler = createHandler({ "gpt-5.4": {}, "custom-chat": CUSTOM_CHAT_DEPLOYMENT }, {}, foundry, responsesStream);

    await collect(handler.getResponseStream({ ...options("azure/gpt-5.4"), beforeFinalCandidate: policy }));

    expect(responsesStream.getResponseStream.firstCall.args[1].beforeFinalCandidate).to.equal(policy);

    let rejected = false;

    try { await handler.getResponse({ ...options("azure/custom-chat"), beforeFinalCandidate: policy }); }
    catch { rejected = true; }

    expect(rejected).to.equal(true);
    sinon.assert.notCalled(foundry.getModelResponse);
  });

  it('selects the known base-model tokenizer rather than a misleading deployment alias', async () => {
    const sandbox = sinon.createSandbox();

    try {
      const responses = sandbox.createStubInstance(OpenAIResponsesApiService);

      responses.getResponse.resolves({ kind: 'completed', response: { output: [] }, displayContentPrefix: [], toolInvocationContent: [] } as never);
      const handler = createHandler({ 'team-known': { template: 'gpt-5.4', api: 'responses', deploymentName: 'gpt-6.1-sol' } },
        responses, { getModelResponse: sinon.stub() });

      await handler.getResponse(options('azure/team-known'));
      const counter = responses.getResponse.firstCall.args[1]?.inputTokenCounter;

      expect(counter).to.be.a('function');
      const request = { model: 'gpt-6.1-sol', instructions: '', input: [{ role: 'user' as const, content: 'Repeated evidence text. '.repeat(1000) }] };
      const count = await counter!(request, undefined, async () => {
        throw Object.assign(new Error('This model is not supported by Responses API.'), { status: 400 });
      });

      expect(count).to.be.lessThan(Buffer.byteLength(JSON.stringify(request), 'utf8') / 2);
    } finally {
      sandbox.restore();
    }
  });

  for (const delegated of [false, true]) {
    it(`preserves ${delegated ? 'delegated' : 'ordinary'} execution accounting in the streaming Responses context adapter`, async () => {
      const sandbox = sinon.createSandbox();

      try {
        const responses = sandbox.createStubInstance(OpenAIResponsesApiService);
        const streams = sandbox.createStubInstance(ResponsesApiStreamService);

        streams.getResponseStream.callsFake(async function*() {
          yield* [];
        });
        const context: NonNullable<LLMResponseOptions['toolExecutionContext']> = {
          userId: 'owner',
          ...(delegated ? { subagentCoordination: true } : {}),
          execution: { version: 1, durable: true, maxToolCallRounds: null },
          executionSession: {} as never,
          reserveAdditionalModelRequest: sinon.stub(),
          onModelUsage: sinon.stub()
        };
        const handler = createHandler({ 'gpt-6.1-sol': {} }, responses, { getModelResponse: sinon.stub() }, streams);

        await collect(handler.getResponseStream({ ...options('azure/gpt-6.1-sol'), toolExecutionContext: context }));

        expect(responses.createContextAdapter.firstCall.args[0].toolExecutionContext).to.equal(context);
      } finally {
        sandbox.restore();
      }
    });
  }

  it("uses the Responses service and mapper for a Responses deployment", async () => {
    const responsesService = {
      getResponse: sinon.stub().resolves({
        kind: "completed",
        response: { output: [] },
        displayContentPrefix: [],
        toolInvocationContent: [],
      }),
    };
    const foundryService = { getModelResponse: sinon.stub() };
    const handler = createHandler({ "gpt-5.4": {} }, responsesService, foundryService);

    const response = await handler.getResponse({
      ...options("azure/gpt-5.4"),
      outputFormat: "json_object",
      requireCompleteOutput: true,
    });

    expect("role" in response && response.role).to.equal("assistant");
    sinon.assert.calledOnce(responsesService.getResponse);
    expect(responsesService.getResponse.firstCall.args[0]).to.include({
      outputFormat: "json_object",
      requireCompleteOutput: true,
    });
    expect(responsesService.getResponse.firstCall.args[1].inputTokenCounter).to.be.a('function');
    sinon.assert.notCalled(foundryService.getModelResponse);
  });

  it("supports stateless Responses invocations without a conversation", async () => {
    const responsesService = {
      getResponse: sinon.stub().resolves({
        kind: "completed",
        response: { output: [] },
        displayContentPrefix: [],
        toolInvocationContent: [],
      }),
    };
    const handler = createHandler({ "gpt-5.4": {} }, responsesService, { getModelResponse: sinon.stub() });

    const response = await handler.getResponse({
      messages: [],
      model: "azure/gpt-5.4",
      userId: "service-user",
      tools: null,
    });

    expect(response).to.deep.include({ role: "assistant", conversationId: undefined });
    expect(typeof responsesService.getResponse.firstCall.args[0].conversationId).to.equal("undefined");
  });

  it("uses the Chat Completions service and mapper for a Chat Completions deployment", async () => {
    const responsesService = { getResponse: sinon.stub() };
    const foundryService = {
      getModelResponse: sinon.stub().resolves({ role: "assistant", content: "ok" }),
    };
    const handler = createHandler({
      "custom-chat": CUSTOM_CHAT_DEPLOYMENT,
    }, responsesService, foundryService);

    const response = await handler.getResponse(options("azure/custom-chat"));

    expect("content" in response ? response.content : undefined).to.deep.equal([{ type: "text", text: "ok" }]);
    sinon.assert.calledOnce(foundryService.getModelResponse);
    sinon.assert.notCalled(responsesService.getResponse);
  });

  it("rejects structured completion requirements for Chat Completions deployments", async () => {
    const responsesService = { getResponse: sinon.stub() };
    const foundryService = { getModelResponse: sinon.stub() };
    const handler = createHandler({
      "custom-chat": CUSTOM_CHAT_DEPLOYMENT,
    }, responsesService, foundryService);

    let failure: unknown;

    try {
      await handler.getResponse({
        ...options("azure/custom-chat"),
        outputFormat: "json_object",
        requireCompleteOutput: true,
      });
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error);
    expect((failure as Error).message).to.include("must use the responses API");
    sinon.assert.notCalled(foundryService.getModelResponse);
    sinon.assert.notCalled(responsesService.getResponse);
  });

  it("streams a Responses deployment through the Azure endpoint and deployment catalog", async () => {
    const providerStream = { [Symbol.asyncIterator]: async function*() { } };
    const responsesService = {
      getResponse: sinon.stub(),
      getResponseStream: sinon.stub().resolves(providerStream),
    };
    const responseStreamService = {
      getResponseStream: sinon.stub().callsFake(async function*(createStream, params, streamOptions) {
        await createStream(params, streamOptions);

        yield {
          event: "message.delta",
          type: "message.delta",
          delta: "hello",
          sequence_number: 1,
        };
      }),
    };
    const handler = createHandler(
      { "gpt-5.5": { deploymentName: "gpt-5.5-prod" } },
      responsesService,
      { getModelResponse: sinon.stub(), getModelResponseStream: sinon.stub() },
      responseStreamService,
    );

    const events = await collect(handler.getResponseStream({
      ...options("azure/gpt-5.5"),
      runId: "run-1",
      instructions: "Be concise",
      requireCompleteOutput: true,
    }));

    expect(events).to.have.length(1);
    expect(events[0]).to.include({ event: "message.delta", delta: "hello" });
    sinon.assert.calledOnce(responsesService.getResponseStream);

    const [params, streamOptions, modelInfo] = responsesService.getResponseStream.firstCall.args;

    expect(params).to.include({ model: "azure/gpt-5.5", runId: "run-1" });
    expect(streamOptions).to.include({
      apiKey: "test-key",
      baseUrl: "https://example.openai.azure.com/openai/v1/",
    });
    expect(modelInfo.find((model: any) => model.id === "azure/gpt-5.5")).to.deep.include({
      id: "azure/gpt-5.5",
      providerModel: "gpt-5.5-prod",
    });
  });

  it("binds durable streaming context to the Azure deployment and explicit estimator", async () => {
    const sandbox = sinon.createSandbox();

    try {
      const responsesService = sandbox.createStubInstance(OpenAIResponsesApiService);
      const streamService = sandbox.createStubInstance(ResponsesApiStreamService);
      const contextAdapter = {} as ReturnType<OpenAIResponsesApiService['createContextAdapter']>;

      responsesService.createContextAdapter.returns(contextAdapter);
      streamService.getResponseStream.callsFake(async function*() {
        yield* [];
      });
      const handler = createHandler(
        { "team-sol": { template: "gpt-6.1-sol", deploymentName: "production-sol", api: "responses" } },
        responsesService,
        { getModelResponse: sinon.stub() },
        streamService,
      );
      const executionSession = {} as NonNullable<LLMResponseOptions['toolExecutionContext']>['executionSession'];

      await collect(handler.getResponseStream({
        ...options("azure/team-sol"),
        instructions: "Keep the objective",
        settings: { maxTokens: 2048 },
        toolExecutionContext: { userId: 'user-1', executionSession },
      }));

      sinon.assert.calledOnce(responsesService.createContextAdapter);

      const [params, transport, catalog] = responsesService.createContextAdapter.firstCall.args;

      expect(params).to.include({ model: "azure/team-sol", instructions: "Keep the objective" });
      expect(params.toolExecutionContext).to.deep.equal({ userId: 'user-1', executionSession });
      expect(transport).to.include({
        apiKey: "test-key",
        baseURL: "https://example.openai.azure.com/openai/v1/",
      });
      expect(transport?.inputTokenCounter).to.be.a('function');
      expect(catalog?.find(model => model.id === "azure/team-sol")?.providerModel).to.equal("production-sol");
      expect(streamService.getResponseStream.firstCall.args[2]?.contextAdapter).to.equal(contextAdapter);
    } finally {
      sandbox.restore();
    }
  });

  it("uses the GAIA alias for named-connection stream checkpoints and the deployment name on the wire", async () => {
    const foundry = { getModelResponseStream: sinon.stub().resolves({}) };
    const stream = { getResponseStream: sinon.stub().callsFake(async function*() { yield* []; }) };
    const handler = createHandler({ chat: { ...CUSTOM_CHAT_DEPLOYMENT, connection: "one" } }, {}, foundry, undefined, stream,
      { one: { endpoint: "https://one.example.test", apiKey: "test" } });

    await collect(handler.getResponseStream(options("azure/chat")));
    expect(stream.getResponseStream.firstCall.args[3]).to.equal("azure/chat");
    expect(foundry.getModelResponseStream.firstCall.args[1]).to.equal("custom-chat-deployment");
    expect(foundry.getModelResponseStream.firstCall.args[6]).to.equal("azure/chat");
  });

  it("streams a Chat Completions deployment using its Azure deployment name", async () => {
    const providerStream = { [Symbol.asyncIterator]: async function*() { } };
    const foundryService = {
      getModelResponse: sinon.stub(),
      getModelResponseStream: sinon.stub().resolves(providerStream),
    };
    const chatStreamService = {
      getResponseStream: sinon.stub().callsFake(async function*() {
        yield {
          event: "message.completed",
          type: "message.completed",
          message: { role: "assistant", content: [{ type: "text", text: "done" }] },
          sequence_number: 1,
        };
      }),
    };
    const handler = createHandler(
      {
        "custom-chat": CUSTOM_CHAT_DEPLOYMENT,
      },
      { getResponse: sinon.stub(), getResponseStream: sinon.stub() },
      foundryService,
      undefined,
      chatStreamService,
    );

    const events = await collect(handler.getResponseStream({
      ...options("azure/custom-chat"),
      instructions: "System instruction",
      tools: [{ name: "lookup" }] as any,
    }));

    expect(events[0]).to.include({ event: "message.completed" });
    sinon.assert.calledOnce(foundryService.getModelResponseStream);
    expect(foundryService.getModelResponseStream.firstCall.args[1]).to.equal("custom-chat-deployment");

    const [, , inputMessages, streamModel] = chatStreamService.getResponseStream.firstCall.args;

    expect(inputMessages[0]).to.deep.equal({ role: "system", content: "System instruction" });
    expect(streamModel).to.equal("custom-chat-deployment");
  });

  for (const api of ["responses", "chat_completions"] as const) {
    it(`preserves the exact voice context pause from ${api} streaming`, async () => {
      const sandbox = sinon.createSandbox();

      try {
        const suspended = new VoiceContextSuspended("task-1", "hold-1", "Continue unchanged?");
        const responseStream = sandbox.createStubInstance(ResponsesApiStreamService);
        const chatStream = sandbox.createStubInstance(ChatCompletionStreamService);

        const fail = async function*() {
          yield* [];

          throw suspended;
        };

        responseStream.getResponseStream.callsFake(fail);
        chatStream.getResponseStream.callsFake(fail);

        const model = api === "responses" ? "azure/gpt-5.5" : "azure/custom-chat";
        const handler = createHandler({ "gpt-5.5": {}, "custom-chat": CUSTOM_CHAT_DEPLOYMENT },
          {}, { getModelResponseStream: sandbox.stub().resolves() }, responseStream, chatStream);
        let failure: unknown;

        try {
          await collect(handler.getResponseStream({ ...options(model), runId: "voice-run" }));
        }
        catch (error) {
          failure = error;
        }

        sandbox.assert.calledOnce(api === "responses" ? responseStream.getResponseStream : chatStream.getResponseStream);

        expect(failure).to.equal(suspended);
      } finally {
        sandbox.restore();
      }
    });
  }

  it("keeps ordinary streaming failures wrapped with their original cause", async () => {
    const sandbox = sinon.createSandbox();

    try {
      const original = new Error("provider failure");
      const responseStream = sandbox.createStubInstance(ResponsesApiStreamService);

      responseStream.getResponseStream.callsFake(async function*() {
        yield* [];

        throw original;
      });

      const handler = createHandler({ "gpt-5.5": {} }, {}, {}, responseStream);
      let failure: unknown;

      try {
        await collect(handler.getResponseStream(options("azure/gpt-5.5")));
      }
      catch (error) {
        failure = error;
      }

      expect(failure).to.be.instanceOf(Error).and.not.equal(original);
      expect((failure as Error).message).to.equal("Azure OpenAI streaming request failed");
      expect((failure as Error).cause).to.equal(original);
    } finally {
      sandbox.restore();
    }
  });

  it("preserves incomplete-output failures from the shared Responses stream", async () => {
    const incomplete = new LLMResponseIncompleteError("incomplete");
    const responseStreamService = {
      getResponseStream: sinon.stub().callsFake(async function*() {
        yield* [];

        throw incomplete;
      }),
    };
    const handler = createHandler(
      { "gpt-5.5": {} },
      { getResponse: sinon.stub(), getResponseStream: sinon.stub() },
      { getModelResponse: sinon.stub(), getModelResponseStream: sinon.stub() },
      responseStreamService,
    );

    let failure: unknown;

    try {
      await collect(handler.getResponseStream(options("azure/gpt-5.5")));
    } catch (error) {
      failure = error;
    }

    expect(failure).to.equal(incomplete);
  });
});

function createHandler(
  deployments: unknown,
  responsesService: any,
  foundryService: any,
  responsesStreamService: any = { getResponseStream: sinon.stub() },
  chatCompletionStreamService: any = { getResponseStream: sinon.stub() },
  connections?: Record<string, { endpoint: string; apiKey: string }>,
) {
  const getOptional = sinon.stub();
  getOptional.withArgs("ai.llm.providers.azure.deployments").returns(deployments);
  getOptional.withArgs("ai.llm.providers.azure.connections").returns(connections);

  const configService = {
    getOptional,
    getNumber: sinon.stub().returns(5),
    getString: sinon.stub().callsFake((key: string) => key.endsWith("endpoint")
      ? "https://example.openai.azure.com"
      : "test-key"),
  };

  return new AzureOpenAIHandler(
    { transformChatMessage: sinon.stub().callsFake(async message => message) } as any,
    new OpenAIChatMessageMapper(),
    new OpenAIResponsesApiMessageMapper(),
    { info: sinon.stub(), error: sinon.stub() } as any,
    responsesService,
    configService as any,
    foundryService,
    responsesStreamService,
    chatCompletionStreamService,
  );
}

function options(model: string) {
  return {
    messages: [],
    model,
    userId: "user-1",
    conversationId: "conversation-1",
  };
}

async function collect<T>(stream: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = [];

  for await (const value of stream)
    values.push(value);

  return values;
}
