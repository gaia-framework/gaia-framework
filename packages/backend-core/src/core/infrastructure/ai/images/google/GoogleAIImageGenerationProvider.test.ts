import { expect } from "chai";
import sinon from "sinon";
import sharp from "sharp";
import { rejects } from "node:assert/strict";
import { GoogleAIImageGenerationProvider } from "./GoogleAIImageGenerationProvider.js";

describe("GoogleAIImageGenerationProvider", () => {
  it("advertises source operations only for Nano Banana 3 with image editing enabled", () => {
    for (const enabled of [true, false]) {
      const provider = new GoogleAIImageGenerationProvider({
        getString: () => 'test', getOptionalBoolean: () => enabled,
      } as never);
      const models = provider.getModels();
      expect(models.find(model => model.id.endsWith('-3'))?.capabilities?.sourceOperations)
        .to.deep.equal(enabled ? ['upscale', 'layers', 'cutout'] : undefined);
      expect(models.filter(model => !model.id.endsWith('-3')).every(model => !model.capabilities?.sourceOperations)).to.equal(true);
    }
  });

  it("keeps exact dimensions, format and cancellation on the stateless Nano Banana 3 request", async () => {
    const provider = createProvider();
    const create = sinon.stub().resolves({ status: 'completed', output_image: { mime_type: 'image/png', data: 'fixture' } });
    Object.assign(provider, { ai: { interactions: { create } } });
    const signal = new AbortController().signal;
    const params = { model: 'google/nano-banana-3', prompt: 'A leaf', size: '768x512',
      background: 'transparent' as const, abortSignal: signal };

    expect(await provider.generateImages(params)).to.deep.equal(['data:image/png;base64,fixture']);
    expect(create.firstCall.args[0]).to.deep.include({ store: false, generation_config: { image_config: { image_size: '768x512' } } });
    expect(create.firstCall.args[0].response_format).to.deep.equal({ type: 'image', background: 'transparent', mime_type: 'image/png' });
    expect(create.firstCall.args[1]).to.include({ signal, maxRetries: 0 });
    await rejects(provider.generateImages({ ...params, outputFormat: 'jpeg' }));
    sinon.assert.calledOnce(create);
  });

  it("stops a multi-image request after its first provider rejection", async () => {
    const provider = createProvider();
    const create = sinon.stub().rejects(Object.assign(new Error('Capacity exhausted'), { status: 429 }));
    Object.assign(provider, { ai: { interactions: { create } } });

    await rejects(provider.generateImages({ model: 'google/nano-banana-3', prompt: 'A kite', numberOfImages: 3 }));
    sinon.assert.calledOnce(create);
  });

  it("requests a transparent cutout from a saved image and rejects opaque or empty results", async () => {
    const provider = createProvider();
    const create = sinon.stub();
    Object.assign(provider, { ai: { interactions: { create } } });
    const pixels = Buffer.from([255, 0, 0, 255, 0, 0, 0, 0]);
    const png = () => sharp(pixels, { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer();
    const source = { mimeType: 'image/png', data: await png() };
    const cutout = () => provider.generateFromSource({
      prompt: 'Keep the sail', model: 'google/nano-banana-3', operation: 'cutout',
    }, source);
    const respond = async () => create.resolves({
      status: 'completed', output_image: { mime_type: 'image/png', data: (await png()).toString('base64') },
    });

    await respond();
    expect(await cutout()).to.have.length(1);
    expect(create.firstCall.args[0].response_format).to.deep.equal({
      type: 'image', mime_type: 'image/png', background: 'transparent',
    });
    expect(create.firstCall.args[0].input[0].data).to.equal(source.data.toString('base64'));

    pixels[7] = 255;
    await respond();
    await rejects(cutout(), /transparent cutout/);
    pixels[3] = pixels[7] = 0;
    await respond();
    await rejects(cutout(), /transparent cutout/);
  });

  it("exposes distinct Nano Banana aliases", () => {
    const provider = createProvider();
    expect(provider.getModels().map(model => model.id)).to.deep.equal([
      "google/nano-banana-2-lite",
      "google/nano-banana-2",
      "google/nano-banana-2.1",
      "google/nano-banana-3",
      "google/nano-banana-pro",
    ]);
  });

  for (const model of ["google/nano-banana-2.1", "gemini-nano-banana-2.1"]) {
    it(`routes ${model} through the existing generateContent image workflow`, async () => {
      const provider = createProvider();
      const generateContent = sinon.stub().resolves(imageResponse("fixture", "image/png"));
      replaceClient(provider, generateContent);

      const images = await provider.generateImages({ prompt: "An orange triangle", model });

      expect(images).to.deep.equal(["data:image/png;base64,fixture"]);
      expect(generateContent.firstCall.args[0]).to.deep.equal({
        model: "gemini-nano-banana-2.1",
        contents: [{ role: "user", parts: [{ text: "An orange triangle" }] }],
        config: {
          automaticContinuation: false,
          responseModalities: ["IMAGE"],
          imageConfig: { aspectRatio: "1:1", imageSize: "1K" },
        },
      });
      sinon.assert.calledOnce(generateContent);
    });
  }

  it("scopes the Vertex aliases and rejects a Developer model passed to the Vertex client", async () => {
    const vertex = new GoogleAIImageGenerationProvider({ getOptionalString: () => "global" } as never, "vertex");
    const generateContent = sinon.stub().resolves(imageResponse("fixture", "image/png"));
    replaceClient(vertex, generateContent);

    expect(vertex.getModels().every(model => model.id.startsWith("vertex/") && model.provider === "Vertex AI")).to.equal(true);

    await vertex.generateImages({ prompt: "A triangle", model: "vertex/nano-banana-2-lite" });

    expect(generateContent.firstCall.args[0].model).to.equal("gemini-3.1-flash-lite-image");

    await rejects(vertex.generateImages({ prompt: "A triangle", model: "google/nano-banana-2-lite" }));

    sinon.assert.calledOnce(generateContent);
  });

  it("uses the configured image location for listing and direct generation", async () => {
    const values: Record<string, string> = {
      "ai.vertex.project": "smoke", "ai.vertex.location": "global", "ai.images.providers.vertex.location": "eu",
    };
    const vertex = new GoogleAIImageGenerationProvider({ getOptionalString: (key: string) => values[key] } as never, "vertex");
    const generateContent = sinon.stub();
    replaceClient(vertex, generateContent);

    expect(vertex.getModels().map(model => model.id)).to.deep.equal(["vertex/nano-banana-2"]);

    await rejects(vertex.generateImages({ prompt: "A triangle", model: "gemini-nano-banana-2.1" }));

    sinon.assert.notCalled(generateContent);
  });

  for (const id of ["google", "vertex"] as const) {
    it(`routes Nano Banana Pro explicitly and keeps Nano Banana 2 as the ${id} default`, async () => {
      const provider = id === "google"
        ? createProvider()
        : new GoogleAIImageGenerationProvider({ getOptionalString: () => "global" } as never, id);
      const generateContent = sinon.stub().resolves(imageResponse("fixture", "image/png"));
      replaceClient(provider, generateContent);

      await provider.generateImages({ prompt: "A triangle", model: `${id}/nano-banana-pro` });
      await provider.generateImages({ prompt: "A triangle" });

      expect(generateContent.firstCall.args[0].model).to.equal("gemini-3-pro-image");
      expect(generateContent.secondCall.args[0].model).to.equal("gemini-3.1-flash-image");
    });
  }

  it("cancels before a paid submission and forwards cancellation to the SDK", async () => {
    const provider = createProvider();
    const generateContent = sinon.stub().resolves(imageResponse("fixture", "image/png"));
    replaceClient(provider, generateContent);
    const controller = new AbortController();

    await provider.generateImages({ prompt: "A triangle", abortSignal: controller.signal });

    expect(generateContent.firstCall.args[0].config.abortSignal).to.equal(controller.signal);
    controller.abort();

    await rejects(provider.generateImages({ prompt: "A triangle", abortSignal: controller.signal }));

    sinon.assert.calledOnce(generateContent);
  });

  it("rejects empty Nano Banana 2.1 output rather than substituting another model", async () => {
    const provider = createProvider();
    const generateContent = sinon.stub().resolves({ candidates: [] });
    replaceClient(provider, generateContent);

    await rejects(provider.generateImages({
      prompt: "Synthetic fixture",
      model: "google/nano-banana-2.1",
    }), { message: "Google image generation completed without an image." });

    sinon.assert.calledOnce(generateContent);
  });

  it("maps sizes and returns MIME-aware data URLs in request order", async () => {
    const provider = createProvider();
    const generateContent = sinon.stub()
      .onFirstCall().resolves(imageResponse("first", "image/webp"))
      .onSecondCall().resolves(imageResponse("second", "image/png"));
    replaceClient(provider, generateContent);

    const results = await provider.generateImages({
      prompt: "A polished control room",
      model: "google/nano-banana-2",
      numberOfImages: 2,
      size: "1536x1024",
    });

    expect(results).to.deep.equal([
      "data:image/webp;base64,first",
      "data:image/png;base64,second",
    ]);
    expect(generateContent.firstCall.args[0]).to.deep.include({
      model: "gemini-3.1-flash-image",
      config: {
        automaticContinuation: false,
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: "3:2", imageSize: "1K" },
      },
    });
  });

  it("rejects unknown models, unsupported sizes, and excessive image counts", async () => {
    const provider = createProvider();
    await expectRejected(provider.generateImages({ prompt: "x", model: "google/imagen-4" }));
    await expectRejected(provider.generateImages({ prompt: "x", size: "512x512" }));
    await expectRejected(provider.generateImages({ prompt: "x", numberOfImages: 5 }));
  });
});

function createProvider(): GoogleAIImageGenerationProvider {
  return new GoogleAIImageGenerationProvider({ getString: sinon.stub().returns("test-key") } as never);
}

function replaceClient(provider: GoogleAIImageGenerationProvider, generateContent: sinon.SinonStub): void {
  (provider as unknown as { ai: { models: { generateContent: sinon.SinonStub } } }).ai = {
    models: { generateContent },
  };
}

function imageResponse(data: string, mimeType: string) {
  return { candidates: [{ content: { parts: [{ inlineData: { data, mimeType } }] } }] };
}

async function expectRejected(promise: Promise<unknown>): Promise<void> {
  let rejected = false;
  try {
    await promise;
  } catch {
    rejected = true;
  }
  expect(rejected).to.equal(true);
}
