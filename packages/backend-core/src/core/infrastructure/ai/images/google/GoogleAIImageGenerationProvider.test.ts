import { expect } from "chai";
import sinon from "sinon";
import { rejects } from "node:assert/strict";
import { GoogleAIImageGenerationProvider } from "./GoogleAIImageGenerationProvider.js";

describe("GoogleAIImageGenerationProvider", () => {
  it("exposes distinct Nano Banana aliases", () => {
    const provider = createProvider();
    expect(provider.getModels().map(model => model.id)).to.deep.equal([
      "google/nano-banana-2-lite",
      "google/nano-banana-2",
      "google/nano-banana-2.1",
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
