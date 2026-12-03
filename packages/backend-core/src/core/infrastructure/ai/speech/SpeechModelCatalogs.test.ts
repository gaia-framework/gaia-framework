import { expect } from "chai";
import OpenAISpeechToTextProvider from "./stt/OpenAISpeechToTextProvider.js";
import GroqSpeechToTextProvider from "./stt/GroqSpeechToTextProvider.js";
import ElevenLabsSpeechToTextProvider from "./stt/ElevenLabsSpeechToTextProvider.js";
import { OpenAITextToSpeechProvider } from "./tts/OpenAITextToSpeechProvider.js";
import { AmazonTextToSpeechProvider } from "./tts/AmazonTextToSpeechProvider.js";
import { ElevenLabsTextToSpeechProvider } from "./tts/ElevenLabsTextToSpeechProvider.js";
import sinon from "sinon";
import OpenAI from "openai";
import { ConfigService } from "@gaia-framework/config";
import { WinstonLoggerService } from "../../services/logging/WinstonLoggerService.js";

describe("speech model catalogs", () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  function catalogs(credential = 'fixture-credential') {
    const config = sandbox.createStubInstance(ConfigService);
    const logger = sandbox.createStubInstance(WinstonLoggerService);

    config.getOptionalString.returns(credential);

    return {
      stt: [
        new OpenAISpeechToTextProvider(logger, config),
        new GroqSpeechToTextProvider(config),
        new ElevenLabsSpeechToTextProvider(config),
      ],
      tts: [
        new OpenAITextToSpeechProvider(sandbox.createStubInstance(OpenAI), config),
        new AmazonTextToSpeechProvider(logger, config),
        new ElevenLabsTextToSpeechProvider(logger, config),
      ],
    };
  }

  it("omits unconfigured providers from selectable models while retaining diagnostic metadata", () => {
    const { stt, tts } = catalogs('  ');

    for (const provider of [...stt, ...tts]) expect(provider.getModels()).to.be.empty;
    for (const provider of stt) {
      const capability = provider.getTranscriptionCapabilities();
      expect(capability.configured).to.equal(false);
      expect(capability.models).not.to.be.empty;
    }
  });

  it("advertises the implemented STT models", () => {
    const { stt } = catalogs();
    const models = stt.flatMap(provider => [...provider.getModels()]);

    expect(models.map(model => model.id)).to.deep.equal([
      "openai/gpt-transcribe",
      "openai/whisper-1",
      "openai/gpt-4o-transcribe",
      "openai/gpt-4o-mini-transcribe",
      "openai/gpt-4o-mini-transcribe-2025-12-15",
      "groq/whisper-large-v3",
      "elevenlabs/scribe_v1",
    ]);
    expect(models.every(model => model.type === "speech_to_text")).to.equal(true);
  });

  it("advertises only implemented TTS model metadata", () => {
    const { tts } = catalogs();
    const models = tts.flatMap(provider => [...provider.getModels()]);

    expect(models.map(model => model.id)).to.deep.equal([
      "openai/tts-1",
      "openai/tts-1-hd",
      "openai/gpt-4o-mini-tts",
      "openai/gpt-4o-mini-tts-2025-12-15",
      "amazon/standard",
      "amazon/neural",
      "elevenlabs/eleven_multilingual_v2",
    ]);
    expect(models.filter(model => model.supportsInstructions).map(model => model.id)).to.deep.equal([
      "openai/gpt-4o-mini-tts-2025-12-15",
    ]);
  });
});
