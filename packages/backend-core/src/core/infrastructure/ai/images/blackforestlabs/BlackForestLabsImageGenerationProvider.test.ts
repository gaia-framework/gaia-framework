import assert from "node:assert/strict";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { BlackForestLabsImageGenerationProvider } from "./BlackForestLabsImageGenerationProvider.js";

describe("Black Forest Labs image generation", () => {
  const sandbox = sinon.createSandbox();
  const model = "bfl/flux-3.1-image";
  const polling = "https://api.eu2.bfl.ai/v1/get_result?id=test";
  const sample = "https://delivery.eu2.bfl.ai/output/test.png";
  let provider: BlackForestLabsImageGenerationProvider;
  beforeEach(() => {
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs("ai.images.providers.blackforestlabs.apiKey").returns("test-key");
    provider = new BlackForestLabsImageGenerationProvider(config);
  });
  afterEach(() => sandbox.restore());

  it("advertises supported models and hides retired endpoints", () => {
    const models = provider.getModels();
    assert.deepEqual(models.find(m => m.id === model)?.capabilities?.outputFormats, ["jpeg", "png"]);
    assert.equal(models.find(m => m.id === "bfl/flux-2-pro")?.providerModel, "flux-2-pro");
    assert.ok(models.some(m => m.id === "bfl/flux-pro-1.1"));
    assert.ok(!models.some(m => m.id === "bfl/flux-pro"));
  });

  it("submits exact dimensions and polls the assigned region through intermediate states", async () => {
    const fetch = sandbox.stub(globalThis, "fetch");
    fetch.onFirstCall().resolves(Response.json({ id: "test", polling_url: polling }));
    for (const [i, status] of ["Pending", "Reasoning", "Generating", "Ready"].entries()) {
      fetch.onCall(i + 1).resolves(Response.json({ status, result: status === "Ready" ? { sample } : null }));
    }
    assert.deepEqual(await provider.generateImages({ model, prompt: "Alpine lake", size: "1536x1024", outputFormat: "png" }), [sample]);
    assert.equal(fetch.firstCall.args[0], "https://api.bfl.ai/v1/flux-3.1-image");
    assert.deepEqual(JSON.parse(String(fetch.firstCall.args[1]?.body)), {
      prompt: "Alpine lake", width: 1536, height: 1024, output_format: "png",
    });
    assert.deepEqual(fetch.getCalls().slice(1).map(call => String(call.args[0])), Array(4).fill(polling));
  }).timeout(12000);

  it("leaves automatic sizing to BFL and preserves the previous provider default", async () => {
    const fetch = sandbox.stub(globalThis, "fetch");
    fetch.callsFake(async (_url, options) => Response.json(options?.method === "POST"
      ? { polling_url: polling } : { status: "Ready", result: { sample } }));
    await provider.generateImages({ model, prompt: "Lake", size: "auto" });
    assert.deepEqual(JSON.parse(String(fetch.firstCall.args[1]?.body)), { prompt: "Lake" });
    await provider.generateImages({ prompt: "Lake" });
    assert.equal(fetch.getCall(2).args[0], "https://api.bfl.ai/v1/flux-2-pro");
    await provider.generateImages({ model, prompt: "Panorama", size: "11600x1450" });
    assert.deepEqual(JSON.parse(String(fetch.getCall(4).args[1]?.body)), { prompt: "Panorama", width: 11600, height: 1450 });
  });

  it("rejects unsupported options, retired routes and cancellation before submitting", async () => {
    const fetch = sandbox.stub(globalThis, "fetch");
    await assert.rejects(provider.generateImages({ model, prompt: "test", size: "16x16" }), /size/);
    await assert.rejects(provider.generateImages({ model, prompt: "test", size: "11600x1451" }), /size/);
    await assert.rejects(provider.generateImages({ model, prompt: "test", outputFormat: "webp" }), /outputFormat/);
    await assert.rejects(provider.generateImages({ model, prompt: "test", numberOfImages: 2 }), /one image/);
    await assert.rejects(provider.generateImages({ model: "bfl/flux-pro", prompt: "test" }), /Unsupported/);
    await assert.rejects(provider.generateImages({ model, prompt: "test", abortSignal: AbortSignal.abort() }), /cancelled/);
    sinon.assert.notCalled(fetch);
  });

  it("only forwards the key to a BFL API host and rejects incomplete or moderated results", async () => {
    const fetch = sandbox.stub(globalThis, "fetch");
    fetch.onFirstCall().resolves(Response.json({ polling_url: "https://api.eu2.bfl.ai.example.org/poll" }));
    await assert.rejects(provider.generateImages({ model, prompt: "test" }), /invalid polling URL/);
    sinon.assert.calledOnce(fetch);
    for (const status of ["Content Moderated", "Error", "Ready"]) {
      fetch.reset();
      fetch.onFirstCall().resolves(Response.json({ polling_url: polling }));
      fetch.onSecondCall().resolves(Response.json({ status, result: null }));
      await assert.rejects(provider.generateImages({ model, prompt: "test" }), /did not return an image/);
      sinon.assert.calledTwice(fetch);
    }
  });
});
