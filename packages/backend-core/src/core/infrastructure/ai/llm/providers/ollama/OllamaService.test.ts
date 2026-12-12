import { expect } from "chai";
import sinon from "sinon";
import { OllamaService } from "./OllamaService.js";

describe("OllamaService", () => {
  afterEach(() => sinon.restore());

  it("maps only usable chat inputs and the running allocated context", async () => {
    sinon.stub(globalThis, "fetch").callsFake(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return json({ models: [{ name: "org/model:tag" }] });
      }
      if (url.endsWith("/api/ps")) {
        return json({ models: [{ name: "org/model:tag", context_length: 4096 }] });
      }
      return json({
        capabilities: ["completion", "vision", "tools", "thinking", "audio"],
        model_info: { "model.context_length": 262144 },
      });
    });
    const service = new OllamaService(
      loggerStub() as any,
      configStub("ollama") as any,
      { toTools: sinon.stub().returns([]) } as any,
      { getImageBase64FromUrl: sinon.stub() } as any,
    );

    const [model] = await service.getModels();

    expect(model).to.deep.include({
      id: "ollama/org/model:tag",
      provider: "ollama",
      providerModel: "org/model:tag",
      maxContextLength: 4096,
      supportsTools: true,
      supportsReasoning: true,
    });
    expect(model.inputModalities).to.deep.equal(["text", "image"]);

    const selected = await service.getModelInfo("ollama/org/model:tag");
    expect(selected.providerModel).to.equal("org/model:tag");
  });

  it("enriches installed models concurrently without exceeding its bound", async () => {
    let activeShows = 0;
    let maximumActiveShows = 0;
    const tags = Array.from({ length: 9 }, (_, index) => ({ name: `model-${index}` }));
    sinon.stub(globalThis, "fetch").callsFake(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) return json({ models: tags });
      if (url.endsWith("/api/ps")) return json({ models: [] });
      activeShows += 1;
      maximumActiveShows = Math.max(maximumActiveShows, activeShows);
      await new Promise(resolve => setTimeout(resolve, 5));
      activeShows -= 1;
      return json({ capabilities: ["tools"] });
    });
    const service = createService();

    const models = await service.getModels();

    expect(models).to.have.length(9);
    expect(maximumActiveShows).to.equal(4);
  });

  it("retains conservative metadata when one capability lookup fails", async () => {
    const logger = loggerStub();
    sinon.stub(globalThis, "fetch").callsFake(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return json({ models: [{ name: "healthy" }, { name: "unavailable" }] });
      }
      if (url.endsWith("/api/ps")) return json({ models: [] });
      const requested = JSON.parse(String(init?.body)) as { model: string };
      return requested.model === "unavailable"
        ? new Response(null, { status: 503 })
        : json({ capabilities: ["vision", "tools", "thinking"] });
    });
    const service = createService(logger);

    const models = await service.getModels();

    expect(models.map(model => model.id)).to.deep.equal([
      "ollama/healthy",
      "ollama/unavailable",
    ]);
    expect(models[0]).to.deep.include({
      supportsTools: true,
      supportsReasoning: true,
    });
    expect(models[1]).to.deep.include({
      supportsTools: false,
      supportsReasoning: false,
      inputModalities: ["text"],
    });
    expect(logger.warn.calledWith(
      "Ollama model capability enrichment failed count=1",
    )).to.equal(true);
  });

  it("keeps selected-model capability loading strict", async () => {
    sinon.stub(globalThis, "fetch").callsFake(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) return json({ models: [{ name: "unavailable" }] });
      if (url.endsWith("/api/ps")) return json({ models: [] });
      return new Response(null, { status: 503 });
    });
    const service = createService();

    await expectRejected(
      service.getModelInfo("ollama/unavailable"),
      "Ollama discovery HTTP 503",
    );
  });

  it("cancels rejected catalog discovery response bodies", async () => {
    const cancel = sinon.stub();
    sinon.stub(globalThis, "fetch").callsFake(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return new Response(new ReadableStream({ cancel }), { status: 503 });
      }
      return json({ models: [] });
    });
    const service = createService();

    expect(await service.getModels()).to.deep.equal([]);
    expect(cancel.calledOnce).to.equal(true);
  });

  it("cancels rejected selected-model response bodies", async () => {
    const cancel = sinon.stub();
    sinon.stub(globalThis, "fetch").callsFake(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/tags")) {
        return json({ models: [{ name: "unavailable" }] });
      }
      if (url.endsWith("/api/ps")) return json({ models: [] });
      return new Response(new ReadableStream({ cancel }), { status: 503 });
    });
    const service = createService();

    await expectRejected(
      service.getModelInfo("ollama/unavailable"),
      "Ollama discovery HTTP 503",
    );
    expect(cancel.calledOnce).to.equal(true);
  });
});

function createService(logger = loggerStub()): OllamaService {
  return new OllamaService(
    logger as any,
    configStub("ollama") as any,
    { toTools: sinon.stub().returns([]) } as any,
    { getImageBase64FromUrl: sinon.stub() } as any,
  );
}

function configStub(provider: string) {
  const values: Record<string, unknown> = {
    [`ai.llm.providers.${provider}.enabled`]: true,
    [`ai.llm.providers.${provider}.baseUrl`]: "http://localhost:11434",
    [`ai.llm.providers.${provider}.defaultContextLength`]: 4096,
    [`ai.llm.providers.${provider}.requestTimeoutMs`]: 1_000,
    [`ai.llm.providers.${provider}.maximumRetries`]: 0,
  };
  return {
    getBoolean: (key: string) => values[key],
    getString: (key: string) => values[key],
    getOptionalString: () => undefined,
    getNumber: (key: string) => values[key],
  };
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function loggerStub() {
  return {
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
    debug: sinon.stub(),
  };
}

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;
    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(String(error)).to.contain(message);
  }
}
