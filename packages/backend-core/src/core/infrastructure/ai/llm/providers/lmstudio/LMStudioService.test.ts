import { expect } from "chai";
import sinon from "sinon";
import { LMStudioService } from "./LMStudioService.js";

describe("LMStudioService", () => {
  afterEach(() => sinon.restore());

  it("lists installed unloaded models and advertises fallback tools", async () => {
    sinon.stub(globalThis, "fetch").resolves(json({
      models: [{
        type: "llm",
        key: "google/gemma-4-12b",
        display_name: "Gemma 4 12B",
        max_context_length: 262144,
        loaded_instances: [],
        capabilities: {
          vision: true,
          trained_for_tool_use: false,
          reasoning: { allowed_options: ["off", "on"], default: "on" },
        },
      }],
    }));
    const service = new LMStudioService(
      loggerStub() as any,
      configStub() as any,
      { toTools: sinon.stub().returns([]) } as any,
    );

    const [model] = await service.getModels();

    expect(model).to.deep.include({
      id: "lmstudio/google/gemma-4-12b",
      providerModel: "google/gemma-4-12b",
      provider: "lmstudio",
      maxContextLength: 8192,
      supportsTools: true,
      supportsReasoning: true,
    });
    expect(model.inputModalities).to.deep.equal(["text", "image"]);
  });

  it("cancels rejected discovery response bodies", async () => {
    const cancel = sinon.stub();
    sinon.stub(globalThis, "fetch").resolves(
      new Response(new ReadableStream({ cancel }), { status: 503 }),
    );
    const service = new LMStudioService(
      loggerStub() as any,
      configStub() as any,
      { toTools: sinon.stub().returns([]) } as any,
    );

    expect(await service.getModels()).to.deep.equal([]);
    expect(cancel.calledOnce).to.equal(true);
  });

  it("keeps catalog discovery fail-soft for provider failures", async () => {
    sinon.stub(globalThis, "fetch").resolves(
      new Response(null, { status: 503 }),
    );
    const service = createService();

    expect(await service.getModels()).to.deep.equal([]);
  });

  it("keeps selected-model discovery strict for HTTP failures", async () => {
    sinon.stub(globalThis, "fetch").resolves(
      new Response(null, { status: 503 }),
    );
    const service = createService();

    await expectRejected(
      service.getModelInfo("lmstudio/google/gemma-4-12b"),
      "LM Studio discovery HTTP 503",
    );
  });

  it("keeps selected-model discovery strict for authentication failures", async () => {
    sinon.stub(globalThis, "fetch").resolves(
      new Response(null, { status: 401 }),
    );
    const service = createService();

    await expectRejected(
      service.getModelInfo("lmstudio/google/gemma-4-12b"),
      "LM Studio discovery HTTP 401",
    );
  });

  it("keeps selected-model discovery strict for timeouts", async () => {
    sinon.stub(globalThis, "fetch").rejects(
      new DOMException("Request timed out", "TimeoutError"),
    );
    const service = createService();

    await expectRejected(
      service.getModelInfo("lmstudio/google/gemma-4-12b"),
      "TimeoutError",
    );
  });

  it("reports a missing model only after successful discovery", async () => {
    sinon.stub(globalThis, "fetch").resolves(json({ models: [] }));
    const service = createService();

    await expectRejected(
      service.getModelInfo("lmstudio/google/gemma-4-12b"),
      "LM Studio model is not installed",
    );
  });
});

function createService(): LMStudioService {
  return new LMStudioService(
    loggerStub() as any,
    configStub() as any,
    { toTools: sinon.stub().returns([]) } as any,
  );
}

function configStub() {
  const values: Record<string, unknown> = {
    "ai.llm.providers.lmstudio.enabled": true,
    "ai.llm.providers.lmstudio.baseUrl": "http://localhost:1234",
    "ai.llm.providers.lmstudio.defaultContextLength": 8192,
    "ai.llm.providers.lmstudio.requestTimeoutMs": 1_000,
    "ai.llm.providers.lmstudio.maximumRetries": 0,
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

async function expectRejected(
  promise: Promise<unknown>,
  message: string,
): Promise<void> {
  try {
    await promise;
    expect.fail("Expected promise to reject");
  } catch (error) {
    expect(String(error)).to.contain(message);
  }
}
