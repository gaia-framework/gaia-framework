import { expect } from "chai";
import sinon from "sinon";
import type { LLMProvider } from "../../../domain/ports/ai/llm/LLMProvider.js";
import type { LLMProviderRegistry } from "../../../domain/ports/ai/llm/LLMProviderRegistry.js";
import { AgentInvocationServiceImpl } from "./AgentInvocationServiceImpl.js";

describe("AgentInvocationServiceImpl", () => {
  it("invokes the selected provider without tools and preserves bounded settings", async () => {
    const response = { role: "assistant" as const, content: [{ type: "text" as const, text: "{}" }] };
    const provider = {
      id: "test",
      getResponse: sinon.stub().resolves(response),
      getModels: sinon.stub().resolves([]),
      isValidModel: sinon.stub().resolves(true),
    } satisfies LLMProvider;
    const registry = {
      getProvider: sinon.stub().returns(provider),
      getLlmProviderForModel: sinon.stub().resolves(provider),
    } satisfies LLMProviderRegistry;
    const service = new AgentInvocationServiceImpl(registry);

    expect(await service.invoke({
      userId: "service-user",
      model: "openai/review-model",
      instructions: "Review safely",
      input: "bounded evidence",
      settings: { maxTokens: 4_000, reasoningEffort: "medium" },
      outputFormat: "json_object",
      requireCompleteOutput: true,
    })).to.equal(response);
    expect(provider.getResponse.calledOnce).to.equal(true);
    expect(provider.getResponse.firstCall.args[0]).to.deep.include({
      model: "openai/review-model",
      userId: "service-user",
      tools: null,
      conversationId: null,
      settings: { maxTokens: 4_000, reasoningEffort: "medium" },
      outputFormat: "json_object",
      requireCompleteOutput: true,
    });
    expect(provider.getResponse.firstCall.args[0].messages[0]).not.to.have.property("conversationId");
  });
});
