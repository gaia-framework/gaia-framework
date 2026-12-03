import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { SpeechServiceImpl } from "./SpeechServiceImpl.js";
import { LoggerService } from "../../ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { TextToSpeechProvider } from "../../ports/speech/TextToSpeechProvider.js";
import { SpeechToTextProvider } from "../../ports/speech/SpeechToTextProvider.js";
import { RealtimeProvider } from "../../ports/speech/RealtimeProvider.js";
import { OpenAITextToSpeechProvider } from "../../../infrastructure/ai/speech/tts/OpenAITextToSpeechProvider.js";
import OpenAISpeechToTextProvider from "../../../infrastructure/ai/speech/stt/OpenAISpeechToTextProvider.js";
import { OpenAIRealtimeProvider } from "../../../infrastructure/ai/llm/providers/openai/realtime/OpenAIRealtimeProvider.js";
import { OpenAIRealtimeTranslationProvider } from "../../../infrastructure/ai/llm/providers/openai/realtime/OpenAIRealtimeTranslationProvider.js";
import { SpeechProviderFactory } from "../../factories/speech/SpeechProviderFactory.js";
import { VoiceRepository } from "../../ports/repositories/media/VoiceRepository.js";
import { VoiceRepositoryImpl } from "../../../infrastructure/persistence/repositories/media/VoiceRepositoryImpl.js";
import { RealtimeSessionConfig } from "../../models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationProvider } from "../../ports/speech/RealtimeTranslationProvider.js";
import { SpeechAudioInspectorImpl } from "../../../infrastructure/ai/speech/tts/SpeechAudioInspectorImpl.js";

use(chaiAsPromised);

describe("SpeechServiceImpl", () => {
  let factoryMock: sinon.SinonStubbedInstance<SpeechProviderFactory>;
  let loggerMock: sinon.SinonStubbedInstance<LoggerService>;
  let speechService: SpeechServiceImpl;
  let ttsServiceMock: sinon.SinonStubbedInstance<TextToSpeechProvider>;
  let sttServiceMock: sinon.SinonStubbedInstance<SpeechToTextProvider>;
  let realtimeServiceMock: sinon.SinonStubbedInstance<RealtimeProvider>;
  let realtimeTranslationServiceMock: sinon.SinonStubbedInstance<RealtimeTranslationProvider>;
  let voiceRepositoryMock: sinon.SinonStubbedInstance<VoiceRepository>;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    factoryMock = sandbox.createStubInstance(SpeechProviderFactory);
    loggerMock = sandbox.createStubInstance(WinstonLoggerService);

    ttsServiceMock = sandbox.createStubInstance(OpenAITextToSpeechProvider);
    sttServiceMock = sandbox.createStubInstance(OpenAISpeechToTextProvider);
    realtimeServiceMock = sandbox.createStubInstance(OpenAIRealtimeProvider);
    realtimeTranslationServiceMock = sandbox.createStubInstance(
      OpenAIRealtimeTranslationProvider,
    ) as sinon.SinonStubbedInstance<RealtimeTranslationProvider>;
    voiceRepositoryMock = sandbox.createStubInstance<VoiceRepository>(VoiceRepositoryImpl);

    factoryMock.getTtsProvider.returns(ttsServiceMock);
    factoryMock.getSttProvider.returns(sttServiceMock);
    factoryMock.getRealtimeSpeechProvider.returns(realtimeServiceMock);
    factoryMock.getRealtimeTranslationProvider.returns(realtimeTranslationServiceMock);
    factoryMock.listRealtimeTranslationLanguages.returns([{ code: "es", label: "Spanish" }]);

    speechService = new SpeechServiceImpl(
      factoryMock,
      loggerMock,
      voiceRepositoryMock,
      new SpeechAudioInspectorImpl(),
    );
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("synthesizeSpeech", () => {
    it("does not resubmit malformed enhanced output through the legacy method", async () => {
      type EnhancedSynthesis = NonNullable<TextToSpeechProvider["synthesizeSpeechResult"]>;
      ttsServiceMock.synthesizeSpeechResult = sandbox
        .stub<Parameters<EnhancedSynthesis>, ReturnType<EnhancedSynthesis>>()
        .resolves(undefined);
      await expect(speechService.synthesizeSpeechResult("hello", "user1")).to.be.rejected;
      sinon.assert.notCalled(ttsServiceMock.synthesizeSpeech);
    });

    it("preserves legacy custom binary metadata without changing the global Azure default", async () => {
      const audio = Buffer.from("custom-binary");
      ttsServiceMock.synthesizeSpeech.resolves(audio);
      const result = await speechService.synthesizeSpeechResult("hello", "user1");
      expect(result).to.deep.equal({
        audio,
        mimeType: "application/octet-stream",
        extension: "bin",
      });
      sinon.assert.calledOnceWithExactly(factoryMock.getTtsProvider, "azure");
    });

    it("rejects a model qualified for a different provider before execution", async () => {
      await expect(
        speechService.synthesizeSpeechResult(
          "hello",
          "user1",
          undefined,
          "azure",
          "google/gemini-3.8-flash-tts",
        ),
      ).to.be.rejected;
      sinon.assert.notCalled(ttsServiceMock.synthesizeSpeech);
    });

    it("preserves qualified native model IDs for buffer-only custom providers without discovery", async () => {
      ttsServiceMock.getModels = undefined;
      const audio = Buffer.from("custom-binary");
      ttsServiceMock.synthesizeSpeech.resolves(audio);
      const model = "custom/voice-model";
      expect(
        await speechService.synthesizeSpeech("hello", "user1", undefined, "custom", model),
      ).to.equal(audio);
      expect(
        (await speechService.synthesizeSpeechResult("hello", "user1", undefined, "custom", model))
          .audio,
      ).to.equal(audio);
      expect(
        ttsServiceMock.synthesizeSpeech.getCalls().every((call) => call.args[2] === model),
      ).to.equal(true);
    });

    it("should call synthesizeSpeech on the TTS service", async () => {
      const buffer = Buffer.from("audio");
      ttsServiceMock.synthesizeSpeech.resolves(buffer);

      const result = await speechService.synthesizeSpeech(
        "hello",
        "user1",
        "voice",
        "azure",
        "model",
        "instructions",
      );
      expect(result).to.equal(buffer);
      sinon.assert.calledOnceWithExactly(factoryMock.getTtsProvider, "azure");
      sinon.assert.calledOnceWithExactly(
        ttsServiceMock.synthesizeSpeech,
        "hello",
        "voice",
        "model",
        "instructions",
      );
    });
  });

  describe("recognizeSpeech", () => {
    it("should call recognizeSpeech on the STT service", async () => {
      sttServiceMock.recognizeSpeech.resolves("text");
      const buffer = Buffer.from("audio");
      const options = { fileName: "recording.wav", mimeType: "audio/wav" };

      const result = await speechService.recognizeSpeech(buffer, "openai", "model", options);
      expect(result).to.equal("text");
      sinon.assert.calledOnceWithExactly(factoryMock.getSttProvider, "openai");
      sinon.assert.calledOnceWithExactly(sttServiceMock.recognizeSpeech, buffer, "model", options);
    });
  });

  describe("processRealtimeTextData", () => {
    it("should call sendText on the realtime service", async () => {
      await speechService.processRealtimeTextData("hello", "conn1", "voice", "openai", "conv1");
      sinon.assert.calledOnceWithExactly(factoryMock.getRealtimeSpeechProvider, "openai");
      sinon.assert.calledOnceWithExactly(realtimeServiceMock.sendText, "hello", "conn1");
    });
  });

  describe("processRealtimeSpeechData", () => {
    it("should call sendAudio on the realtime service", async () => {
      const audio = new Uint8Array([1, 2, 3]);
      await speechService.processRealtimeSpeechData(audio, "conn2", "openai", "conv2");
      sinon.assert.calledOnceWithExactly(factoryMock.getRealtimeSpeechProvider, "openai");
      sinon.assert.calledOnceWithExactly(realtimeServiceMock.sendAudio, audio, "conn2");
    });
  });

  describe("continueRealtimeResponseAfterClientPlayback", () => {
    it("should call continueAfterClientPlayback on providers that support client playback continuations", async () => {
      const continueAfterClientPlayback = sandbox
        .stub<[string, string], Promise<void>>()
        .resolves();
      realtimeServiceMock.continueAfterClientPlayback = continueAfterClientPlayback;

      await speechService.continueRealtimeResponseAfterClientPlayback(
        "conn-playback",
        "xai",
        "continuation-1",
      );

      sinon.assert.calledOnceWithExactly(factoryMock.getRealtimeSpeechProvider, "xai");
      sinon.assert.calledOnceWithExactly(
        continueAfterClientPlayback,
        "conn-playback",
        "continuation-1",
      );
    });

    it("should reject providers that do not support client playback continuations", async () => {
      realtimeServiceMock.continueAfterClientPlayback = undefined;

      await expect(
        speechService.continueRealtimeResponseAfterClientPlayback(
          "conn-playback",
          "openai",
          "continuation-1",
        ),
      ).to.be.rejectedWith(
        "Realtime provider openai does not support client playback continuations",
      );
    });
  });

  describe("openConnectionToProvider", () => {
    it("should call openConnectionIfNotExists on the realtime service", async () => {
      const config: RealtimeSessionConfig = { useAudio: true };
      await speechService.openConnectionToProvider("conn3", "openai", config);
      sinon.assert.calledOnceWithExactly(factoryMock.getRealtimeSpeechProvider, "openai");
      sinon.assert.calledOnceWithExactly(
        realtimeServiceMock.openConnectionIfNotExists,
        "conn3",
        config,
      );
    });

    it("should log error if openConnectionIfNotExists throws", async () => {
      realtimeServiceMock.openConnectionIfNotExists.rejects(new Error("fail"));

      await expect(speechService.openConnectionToProvider("conn4", "openai")).to.be.rejectedWith(
        "fail",
      );

      sinon.assert.calledWith(
        loggerMock.error,
        sinon.match(/Error opening connection to provider/),
      );
    });
  });

  describe("openTranslationConnectionToProvider", () => {
    it("should call openTranslationConnectionIfNotExists on the realtime translation service", async () => {
      const config = { targetLanguage: "es" };
      await speechService.openTranslationConnectionToProvider("conn5", "openai", config);
      sinon.assert.calledOnceWithExactly(factoryMock.getRealtimeTranslationProvider, "openai");
      sinon.assert.calledOnceWithExactly(
        realtimeTranslationServiceMock.openTranslationConnectionIfNotExists,
        "conn5",
        config,
      );
    });
  });

  describe("listRealtimeTranslationLanguages", () => {
    it("should return realtime translation languages from the provider factory", () => {
      const languages = speechService.listRealtimeTranslationLanguages("openai");

      expect(languages).to.deep.equal([{ code: "es", label: "Spanish" }]);
      sinon.assert.calledOnceWithExactly(factoryMock.listRealtimeTranslationLanguages, "openai");
    });
  });

  describe("processRealtimeTranslationSpeechData", () => {
    it("should call sendTranslationAudio on the realtime translation service", async () => {
      const audio = new Uint8Array([1, 2, 3]);
      await speechService.processRealtimeTranslationSpeechData(audio, "conn6", "openai");
      sinon.assert.calledOnceWithExactly(factoryMock.getRealtimeTranslationProvider, "openai");
      sinon.assert.calledOnceWithExactly(
        realtimeTranslationServiceMock.sendTranslationAudio,
        audio,
        "conn6",
      );
    });
  });
});
