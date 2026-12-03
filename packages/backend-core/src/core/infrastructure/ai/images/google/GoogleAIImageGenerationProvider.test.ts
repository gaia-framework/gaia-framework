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

  it("retains Nano Banana 2 as the Google provider default", async () => {
    const provider = createProvider();
    const generateContent = sinon.stub().resolves(imageResponse("fixture", "image/png"));
    replaceClient(provider, generateContent);

    await provider.generateImages({ prompt: "Synthetic fixture" });

    expect(generateContent.firstCall.args[0].model).to.equal("gemini-3.1-flash-image");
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
