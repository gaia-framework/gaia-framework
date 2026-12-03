import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { AIExecutionFailure } from "../../../../domain/errors/AIExecutionFailure.js";
import { BasicChatMessage, BasicRoles } from "../../../models/chat/messages/BasicChatMessage.js";
import { DeepSeekService } from "../providers/deepseek/DeepSeekService.js";
import { MistralService } from "../providers/mistral/MistralService.js";

const completionBody = JSON.stringify({
  id: "completion-1",
  choices: [{
    index: 0,
    finish_reason: "stop",
    logprobs: null,
    message: { role: "assistant", content: "provider reply" },
  }],
});

describe("raw-fetch Chat Completions adapters", () => {
  afterEach(() => sinon.restore());

  it('caps text-only delegated DeepSeek requests at their reserved output tokens', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getString.returns('fixture');
    const request = sinon.stub(globalThis, 'fetch').resolves(new Response(completionBody));
    await new DeepSeekService(config).getChatCompletion([], 'deepseek/deepseek-chat', [], { maxTokens: 1234 }, undefined,
      { userId: 'owner', runId: 'child', subagentBudget: true });
    const body = JSON.parse(String(request.firstCall.args[1]?.body));
    expect(body.max_tokens).to.equal(1234);
    sinon.assert.calledOnce(request);
  });

  for (const adapter of [
    {
      name: "DeepSeek",
      configKey: "ai.llm.providers.deepseek.apiKey",
      model: "deepseek/deepseek-chat",
      endpoint: "https://api.deepseek.com/chat/completions",
      create: (config: ConfigService) => new DeepSeekService(config),
      complete: (service: DeepSeekService | MistralService, signal: AbortSignal) => (
        (service as DeepSeekService).getChatCompletion(
          [new BasicChatMessage("hello", BasicRoles.User)],
          "deepseek/deepseek-chat",
          undefined,
          undefined,
          signal,
        )
      ),
    },
    {
      name: "Mistral",
      configKey: "ai.llm.providers.mistral.apiKey",
      model: "mistral/mistral-large-latest",
      endpoint: "https://api.mistral.ai/v1/chat/completions",
      create: (config: ConfigService) => new MistralService(config),
      complete: (service: DeepSeekService | MistralService, signal: AbortSignal) => (
        (service as MistralService).performRequest(
          [new BasicChatMessage("hello", BasicRoles.User)],
          "mistral/mistral-large-latest",
          undefined,
          undefined,
          signal,
        )
      ),
    },
  ] as const) {
    it(`${adapter.name} parses and canonicalizes the provider response`, async () => {
      const config = sinon.createStubInstance(ConfigService);
      config.getString.withArgs(adapter.configKey).returns("test-provider-key");
      const fetchStub = sinon.stub(globalThis, "fetch").resolves(new Response(completionBody));
      const controller = new AbortController();
      const completion = await adapter.complete(adapter.create(config), controller.signal);

      expect(completion.object).to.equal("chat.completion");
      expect(completion.choices[0].message.content).to.equal("provider reply");
      sinon.assert.calledOnce(fetchStub);
      const [url, init] = fetchStub.firstCall.args as [string, RequestInit];
      expect(url).to.equal(adapter.endpoint);
      expect(init.signal).to.equal(controller.signal);
      expect((init.headers as Record<string, string>).Authorization).to.equal("Bearer test-provider-key");
      const body = JSON.parse(init.body as string) as { model: string; messages: unknown[] };
      expect(body.model).to.be.a("string").and.not.empty;
      expect(body.messages).to.deep.equal([{ role: "user", content: "hello" }]);
    });

    it(`${adapter.name} rejects malformed provider data without returning it`, async () => {
      const config = sinon.createStubInstance(ConfigService);
      config.getString.withArgs(adapter.configKey).returns("test-provider-key");
      sinon.stub(globalThis, "fetch").resolves(new Response("provider-private-payload"));

      try {
        await adapter.complete(adapter.create(config), new AbortController().signal);
        expect.fail("Expected an invalid provider response");
      } catch (error) {
        expect(error).to.be.instanceOf(AIExecutionFailure);
        expect((error as Error).message).not.to.contain("provider-private-payload");
      }
    });
  }
});
