import assert from "node:assert/strict";
import { expect } from "chai";
import sinon from "sinon";
import { SpeechAppServiceImpl } from "./SpeechAppServiceImpl.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import { SpeechService } from "../../../domain/services/media/SpeechService.js";
import { WinstonLoggerService } from "../../../infrastructure/services/logging/WinstonLoggerService.js";
import { SpeechServiceImpl } from "../../../domain/services/media/SpeechServiceImpl.js";
import { RealtimeSessionConfig } from "../../../domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeTranslationSessionConfig } from "../../../domain/models/speech/RealtimeTranslationSessionConfig.js";
import { RealtimeConversationContextService } from "../realtime/RealtimeConversationContextService.js";
import { SpeechAudioInspectorImpl } from "../../../infrastructure/ai/speech/tts/SpeechAudioInspectorImpl.js";

describe("SpeechAppServiceImpl", () => {
  let loggerStub: sinon.SinonStubbedInstance<LoggerService>;
  let speechServiceStub: sinon.SinonStubbedInstance<SpeechService>;
  let realtimeConversationContextServiceStub: sinon.SinonStubbedInstance<RealtimeConversationContextService>;
  let service: SpeechAppServiceImpl;

  beforeEach(() => {
    loggerStub = sinon.createStubInstance(WinstonLoggerService);
    speechServiceStub = sinon.createStubInstance(SpeechServiceImpl);
    realtimeConversationContextServiceStub = {
      prepareContext: sinon.stub().resolves({
        instructions: "hydrated instructions",
        conversationHistory: [],
        timelineReplay: { items: [] },
      }),
    } as unknown as sinon.SinonStubbedInstance<RealtimeConversationContextService>;
    service = new SpeechAppServiceImpl(
      loggerStub,
      speechServiceStub,
      realtimeConversationContextServiceStub,
      new SpeechAudioInspectorImpl(),
    );
  });

  describe("synthesize", () => {
    it("should log and delegate to speechService.synthesizeSpeech", async () => {
      const buffer = Buffer.from("audio");
      speechServiceStub.synthesizeSpeech.resolves(buffer);

      const result = await service.synthesize(
        "hello",
        "user1",
        "voice",
        "platform",
        "model",
        "instructions",
      );

      expect(loggerStub.info.called).to.equal(false);
      expect(
        speechServiceStub.synthesizeSpeech.calledOnceWith(
          "hello",
          "user1",
          "voice",
          "platform",
          "model",
          "instructions",
        ),
      ).to.equal(true);
      expect(result).to.equal(buffer);
    });
  });

  describe("recognize", () => {
    it("should log and delegate to speechService.recognizeSpeech", async () => {
      speechServiceStub.recognizeSpeech.resolves("recognized text");
      const audio = Buffer.from("audio");
      const options = { fileName: "recording.wav", mimeType: "audio/wav" };
      const result = await service.recognize(audio, "groq", "whisper-large-v3", options);

      expect(loggerStub.info.calledOnce).to.equal(true);
      expect(
        speechServiceStub.recognizeSpeech.calledOnceWithExactly(
          audio,
          "groq",
          "whisper-large-v3",
          options,
        ),
      ).to.equal(true);
      expect(result).to.equal("recognized text");
    });
  });

  describe("processRealtimeTextData", () => {
    it("should log and delegate to speechService.processRealtimeTextData", async () => {
      speechServiceStub.processRealtimeTextData.resolves();
      await service.processRealtimeTextData("text", "connId", "voice", "platform");
      expect(loggerStub.debug.calledTwice).to.equal(true);
      expect(
        speechServiceStub.processRealtimeTextData.calledOnceWith(
          "text",
          "connId",
          "voice",
          "platform",
        ),
      ).to.equal(true);
    });
  });

  describe("processRealtimeSpeechData", () => {
    it("should log and delegate to speechService.processRealtimeSpeechData", async () => {
      speechServiceStub.processRealtimeSpeechData.resolves();
      const audio = new Uint8Array([1, 2, 3]);
      await service.processRealtimeSpeechData(audio, "connId", "platform", "convId");
      expect(loggerStub.debug.calledTwice).to.equal(true);
      expect(
        speechServiceStub.processRealtimeSpeechData.calledOnceWith(
          audio,
          "connId",
          "platform",
          "convId",
        ),
      ).to.equal(true);
    });
  });

  describe("continueRealtimeResponseAfterClientPlayback", () => {
    it("should delegate to speechService.continueRealtimeResponseAfterClientPlayback", async () => {
      speechServiceStub.continueRealtimeResponseAfterClientPlayback.resolves();

      await service.continueRealtimeResponseAfterClientPlayback("connId", "xai", "continuation-1");

      expect(
        speechServiceStub.continueRealtimeResponseAfterClientPlayback.calledOnceWith(
          "connId",
          "xai",
          "continuation-1",
        ),
      ).to.equal(true);
    });
  });

  describe("openConnectionToProvider", () => {
    it("should log and delegate to speechService.openConnectionToProvider", async () => {
      speechServiceStub.openConnectionToProvider.resolves();
      const config: RealtimeSessionConfig = { useAudio: true };
      await service.openConnectionToProvider(
        "connId",
        "platform",
        "user-1",
        "conversation-1",
        config,
      );
      expect(loggerStub.info.calledOnce).to.equal(true);
      expect(
        realtimeConversationContextServiceStub.prepareContext.calledOnceWith({
          userId: "user-1",
          conversationId: "conversation-1",
          instructions: undefined,
          useUserInstructions: undefined,
          model: undefined,
        }),
      ).to.equal(true);
      expect(
        speechServiceStub.openConnectionToProvider.calledOnceWith("connId", "platform", {
          useAudio: true,
          instructions: "hydrated instructions",
          conversationHistory: [],
          timelineReplay: { items: [] },
        }),
      ).to.equal(true);
    });
  });

  it("does not open a provider after cancelled context hydration settles late", async () => {
    const controller = new AbortController();
    let hydrate!: (value: Awaited<ReturnType<RealtimeConversationContextService["prepareContext"]>>) => void;
    realtimeConversationContextServiceStub.prepareContext.returns(new Promise(resolve => { hydrate = resolve; }));
    const opening = service.openConnectionToProvider("connection", "openai", "owner", "chat", {}, controller.signal);
    const rejected = assert.rejects(opening, /aborted/);

    controller.abort();
    await rejected;
    hydrate({ instructions: "old project instructions", conversationHistory: [], timelineReplay: { items: [] } });
    await Promise.resolve();

    sinon.assert.notCalled(speechServiceStub.openConnectionToProvider);
  });

  it("rejects already cancelled setup before reading conversation context", async () => {
    const controller = new AbortController();
    controller.abort();

    await assert.rejects(service.openConnectionToProvider("connection", "openai", "owner", "chat", {}, controller.signal), /aborted/);

    sinon.assert.notCalled(realtimeConversationContextServiceStub.prepareContext);
    sinon.assert.notCalled(speechServiceStub.openConnectionToProvider);
  });

  describe("openTranslationConnectionToProvider", () => {
    it("should log and delegate to speechService.openTranslationConnectionToProvider", async () => {
      speechServiceStub.openTranslationConnectionToProvider.resolves();
      const config: RealtimeTranslationSessionConfig = { targetLanguage: "es" };
      await service.openTranslationConnectionToProvider("connId", "openai", config);
      expect(loggerStub.info.calledOnce).to.equal(true);
      expect(
        speechServiceStub.openTranslationConnectionToProvider.calledOnceWith(
          "connId",
          "openai",
          config,
        ),
      ).to.equal(true);
    });
  });

  describe("listRealtimeTranslationLanguages", () => {
    it("should delegate to speechService.listRealtimeTranslationLanguages", () => {
      speechServiceStub.listRealtimeTranslationLanguages.returns([
        { code: "es", label: "Spanish" },
      ]);

      const languages = service.listRealtimeTranslationLanguages("openai");

      expect(languages).to.deep.equal([{ code: "es", label: "Spanish" }]);
      expect(speechServiceStub.listRealtimeTranslationLanguages.calledOnceWith("openai")).to.equal(
        true,
      );
    });
  });

  describe("processRealtimeTranslationSpeechData", () => {
    it("should delegate to speechService.processRealtimeTranslationSpeechData", async () => {
      speechServiceStub.processRealtimeTranslationSpeechData.resolves();
      const audio = new Uint8Array([1, 2, 3]);
      await service.processRealtimeTranslationSpeechData(audio, "connId", "openai");
      expect(
        speechServiceStub.processRealtimeTranslationSpeechData.calledOnceWith(
          audio,
          "connId",
          "openai",
        ),
      ).to.equal(true);
    });
  });
});
