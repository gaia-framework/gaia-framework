import { expect } from "chai";
import sinon from "sinon";
import { AzureFoundryService } from "./AzureFoundryService.js";

describe("AzureFoundryService streaming", () => {
  it("omits tool fields on a tool-free request and routes by the GAIA alias", async () => {
    const fetch = sinon.stub(globalThis, "fetch").resolves(new Response("", { headers: { "content-type": "text/event-stream" } }));
    const getOptional = sinon.stub();
    const connections = {
      primary: { endpoint: "https://primary.example.test", apiKey: "primary-key" },
      other: { endpoint: "https://other.example.test", apiKey: "other-key" },
    };
    getOptional.withArgs("ai.llm.providers.azure.connections").returns(connections);
    getOptional.withArgs("ai.llm.providers.azure.deployments").returns({ chat: { connection: "other" } });
    const service = new AzureFoundryService({ toTools: () => [] } as any, {} as any, {} as any, { getOptional } as any);

    try {
      await service.getModelResponseStream([], "shared-name", [], undefined, undefined, undefined, "azure/chat");
      const [url, init] = fetch.firstCall.args;
      expect(String(url)).to.equal("https://other.example.test/openai/v1/chat/completions");
      expect(new Headers(init?.headers).get("authorization")).to.equal("Bearer other-key");
      const body = JSON.parse(String(init?.body));
      expect(body.model).to.equal("shared-name");
      expect(body).not.to.have.property("tools");
      expect(body).not.to.have.property("tool_choice");
    } finally {
      fetch.restore();
    }
  });

  it("creates a native Azure Chat Completions stream with the configured settings", async () => {
    const create = sinon.stub().resolves({ [Symbol.asyncIterator]: async function* () {} });
    const service = new AzureFoundryService(
      { toTools: sinon.stub().returns([{ type: "function" }]) } as any,
      { error: sinon.stub() } as any,
      {} as any,
      {
        getString: sinon.stub().callsFake((key: string) => key.endsWith("apiKey")
          ? "test-key"
          : "https://example.openai.azure.com"),
      } as any,
    );
    sinon.stub(service as any, "getAzureOpenAIClient").returns({
      chat: { completions: { create } },
    });
    const abortController = new AbortController();

    await service.getModelResponseStream(
      [{ role: "user", content: "hello" }],
      "azure-deployment",
      [{ name: "lookup" }] as any,
      { temperature: 0, topP: 0, maxTokens: 128 },
      abortController.signal,
    );

    const [request, requestOptions] = create.firstCall.args;
    expect(request).to.include({
      model: "azure-deployment",
      stream: true,
      temperature: 0,
      top_p: 0,
      max_tokens: 128,
      tool_choice: "auto",
    });
    expect(requestOptions.signal).to.equal(abortController.signal);
  });
});
