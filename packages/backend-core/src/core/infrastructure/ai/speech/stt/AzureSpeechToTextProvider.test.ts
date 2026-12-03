import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import { SpeechRecognitionError } from "../../../../domain/errors/SpeechRecognitionError.js";
import { WinstonLoggerService } from "../../../services/logging/WinstonLoggerService.js";
import { AzureSpeechToTextProvider } from "./AzureSpeechToTextProvider.js";

describe("AzureSpeechToTextProvider", () => {
  let sandbox: sinon.SinonSandbox;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let logger: sinon.SinonStubbedInstance<WinstonLoggerService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    config = sandbox.createStubInstance(ConfigService);
    logger = sandbox.createStubInstance(WinstonLoggerService);
  });

  afterEach(() => sandbox.restore());

  function createProvider(overrides: {
    enabled?: boolean;
    apiKey?: string;
    region?: string;
    timeoutMs?: number;
    maxInputBytes?: number;
  } = {}): AzureSpeechToTextProvider {
    config.getOptionalBoolean.withArgs("ai.speech.providers.azure.speechToText.enabled")
      .returns(overrides.enabled ?? true);
    config.getOptionalString.withArgs("ai.speech.providers.azure.apiKey")
      .returns(overrides.apiKey ?? "azure-secret");
    config.getOptionalString.withArgs("ai.speech.providers.azure.region")
      .returns(overrides.region ?? "eastus");
    config.getOptionalNumber.withArgs("ai.speech.providers.azure.speechToText.requestTimeoutMs")
      .returns(overrides.timeoutMs ?? 120_000);
    config.getOptionalNumber.withArgs("ai.speech.transcription.maxUploadBytes")
      .returns(overrides.maxInputBytes ?? 26_214_400);
    return new AzureSpeechToTextProvider(logger, config);
  }

  it("hides its model and rejects requests when disabled", async () => {
    const provider = createProvider({ enabled: false });
    const fetchStub = sandbox.stub(globalThis, "fetch");

    expect(provider.getModels()).to.deep.equal([]);
    const error = await captureFailure(provider.recognizeSpeech(Buffer.from("audio")));

    expect(error).to.include({ code: "speech_provider_not_configured", statusCode: 503 });
    expect(fetchStub.called).to.equal(false);
  });

  it("advertises the Azure model only when validly configured", () => {
    expect(createProvider().getModels()).to.deep.equal([{
      id: "azure/speech-to-text",
      providerModel: "default",
      displayName: "Azure Speech to Text",
      provider: "azure",
      type: "speech_to_text",
    }]);
    expect(createProvider({ region: "East US" }).getModels()).to.deep.equal([]);
  });

  it("sends the exact bounded Fast Transcription request and joins phrases", async () => {
    const provider = createProvider();
    const fetchStub = sandbox.stub(globalThis, "fetch").resolves(new Response(JSON.stringify({
      combinedPhrases: [{ text: " first phrase " }, { text: "second phrase" }],
    }), { status: 200, headers: { "content-type": "application/json" } }));

    const transcript = await provider.recognizeSpeech(Buffer.from("audio"), "default", {
      fileName: "sample recording.mp3",
      mimeType: "audio/mpeg",
    });

    expect(transcript).to.equal("first phrase\nsecond phrase");
    expect(fetchStub.calledOnce).to.equal(true);
    const [url, init] = fetchStub.firstCall.args as [string, RequestInit];
    expect(url).to.equal("https://eastus.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15");
    expect(init.method).to.equal("POST");
    const headers = init.headers as Record<string, string>;
    expect(headers["Ocp-Apim-Subscription-Key"]).to.equal("azure-secret");
    expect(headers["Content-Type"]).to.match(/^multipart\/form-data; boundary=gaia-speech-/);
    const body = init.body as Buffer;
    expect(headers["Content-Length"]).to.equal(body.byteLength.toString());
    expect(body.toString("utf8")).to.include('name="audio"; filename="sample_recording.mp3"');
    expect(body.toString("utf8")).to.include("Content-Type: audio/mpeg\r\n\r\naudio\r\n--gaia-speech-");
  });

  it("rejects unsupported model IDs before sending audio", async () => {
    const provider = createProvider();
    const fetchStub = sandbox.stub(globalThis, "fetch");

    const error = await captureFailure(provider.recognizeSpeech(Buffer.from("audio"), "custom-model"));

    expect(error).to.include({ code: "speech_request_rejected", statusCode: 422 });
    expect(fetchStub.called).to.equal(false);
  });

  for (const [status, code, statusCode, retryable] of [
    [401, "speech_provider_authentication_failed", 502, false],
    [429, "speech_provider_rate_limited", 429, true],
    [500, "speech_provider_unavailable", 503, true],
    [400, "speech_request_rejected", 422, false],
  ] as const) {
    it(`maps Azure HTTP ${status} to ${code}`, async () => {
      const provider = createProvider();
      sandbox.stub(globalThis, "fetch").resolves(new Response("provider body", { status }));

      const error = await captureFailure(provider.recognizeSpeech(Buffer.from("audio")));

      expect(error).to.include({ code, statusCode, retryable });
      expect(JSON.stringify(logger.warn.args)).not.to.include("provider body");
      expect(JSON.stringify(logger.warn.args)).not.to.include("azure-secret");
    });
  }

  it("rejects empty, malformed, and oversized provider responses", async () => {
    const provider = createProvider();
    const fetchStub = sandbox.stub(globalThis, "fetch");
    fetchStub.onFirstCall().resolves(new Response(JSON.stringify({ combinedPhrases: [] }), { status: 200 }));
    fetchStub.onSecondCall().resolves(new Response("not-json", { status: 200 }));
    fetchStub.onThirdCall().resolves(new Response("{}", {
      status: 200,
      headers: { "content-length": "1048577" },
    }));

    expect(await captureFailure(provider.recognizeSpeech(Buffer.from("audio"))))
      .to.include({ code: "speech_no_match", statusCode: 422 });
    expect(await captureFailure(provider.recognizeSpeech(Buffer.from("audio"))))
      .to.include({ code: "speech_provider_invalid_response", statusCode: 502 });
    expect(await captureFailure(provider.recognizeSpeech(Buffer.from("audio"))))
      .to.include({ code: "speech_provider_invalid_response", statusCode: 502 });
  });

  it("distinguishes caller cancellation from provider timeout", async () => {
    const clock = sandbox.useFakeTimers();
    const provider = createProvider({ timeoutMs: 1_000 });
    sandbox.stub(globalThis, "fetch").callsFake((_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    }));

    const caller = new AbortController();
    caller.abort();
    expect(await captureFailure(provider.recognizeSpeech(Buffer.from("audio"), undefined, {
      abortSignal: caller.signal,
    }))).to.include({ code: "speech_recognition_cancelled", statusCode: 408 });

    const activeCaller = new AbortController();
    const cancelled = provider.recognizeSpeech(Buffer.from("audio"), undefined, {
      abortSignal: activeCaller.signal,
    });
    activeCaller.abort();
    expect(await captureFailure(cancelled)).to.include({ code: "speech_recognition_cancelled", statusCode: 408 });

    const timedOut = provider.recognizeSpeech(Buffer.from("audio"));
    await clock.tickAsync(1_001);
    expect(await captureFailure(timedOut)).to.include({ code: "speech_recognition_timeout", statusCode: 504 });
  });
});

async function captureFailure(promise: Promise<unknown>): Promise<SpeechRecognitionError> {
  try {
    await promise;
    throw new Error("Expected recognition to fail");
  } catch (error) {
    expect(error).to.be.instanceOf(SpeechRecognitionError);
    return error as SpeechRecognitionError;
  }
}
