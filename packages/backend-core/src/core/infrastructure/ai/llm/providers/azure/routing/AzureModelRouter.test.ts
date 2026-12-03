import { expect } from "chai";
import sinon from "sinon";
import { AzureModelRouter } from "./AzureModelRouter.js";

describe("AzureModelRouter", () => {
  it("routes Responses and Chat Completions to the OpenAI handler", () => {
    const openaiHandler = {} as any;
    const anthropicHandler = {} as any;
    const router = new AzureModelRouter(openaiHandler, anthropicHandler, { warn: sinon.stub() } as any);

    expect(router.resolve(model(["responses"]))).to.equal(openaiHandler);
    expect(router.resolve(model(["chat_completions"]))).to.equal(openaiHandler);
  });

  it("routes Messages to the Anthropic handler", () => {
    const openaiHandler = {} as any;
    const anthropicHandler = {} as any;
    const router = new AzureModelRouter(openaiHandler, anthropicHandler, { warn: sinon.stub() } as any);

    expect(router.resolve(model(["messages"]))).to.equal(anthropicHandler);
  });

  it("warns once when compatibility precedence selects from multiple APIs", () => {
    const logger = { warn: sinon.stub() };
    const router = new AzureModelRouter({} as any, {} as any, logger as any);
    const modelInfo = model(["chat_completions", "responses"]);

    router.resolve(modelInfo);
    router.resolve(modelInfo);

    sinon.assert.calledOnce(logger.warn);
  });
});

function model(supportedApis: Array<"responses" | "messages" | "chat_completions">) {
  return {
    id: "azure/test",
    providerModel: "test",
    displayName: "Test",
    provider: "Azure",
    type: "llm" as const,
    supportedApis,
  };
}
