import { expect } from "chai";
import { TextToSpeechProvider } from "../../ports/speech/TextToSpeechProvider.js";
import { SpeechToTextProvider } from "../../ports/speech/SpeechToTextProvider.js";
import { SpeechCloningProvider } from "../../ports/speech/SpeechCloningProvider.js";
import { RealtimeProvider } from "../../ports/speech/RealtimeProvider.js";
import { RealtimeTranslationProvider } from "../../ports/speech/RealtimeTranslationProvider.js";
import { SpeechProviderFactory } from "./SpeechProviderFactory.js";
import { LiveTranscriptionProvider } from '../../ports/speech/LiveTranscriptionProvider.js';

function liveProvider(id: string, model: string, configured = true): LiveTranscriptionProvider {
  return {
    capability: () => ({ id, configured, access: 'unverified', models: [{ id: `${id}/${model}`, providerModel: model, displayName: model, modes: ['live'], formats: [], settings: [] }] }),
    limits: () => ({ sessionMs: 600000, idleMs: 120000, finalizationMs: 30000, maxFrameBytes: 65536 }),
    connect: async () => { throw new Error('Not used by selection'); },
  };
}

describe("SpeechProviderFactory", () => {
  let ttsMock: TextToSpeechProvider;
  let sttMock: SpeechToTextProvider;
  let cloningMock: SpeechCloningProvider;
  let realtimeMock: RealtimeProvider;
  let realtimeTranslationMock: RealtimeTranslationProvider;
  let factory: SpeechProviderFactory;

  beforeEach(() => {
    ttsMock = { id: "tts1" } as TextToSpeechProvider;
    sttMock = { id: "stt1" } as SpeechToTextProvider;
    cloningMock = { id: "clone1" } as SpeechCloningProvider;
    realtimeMock = { id: "rt1" } as RealtimeProvider;
    realtimeTranslationMock = {
      id: "translation1",
      listSupportedTranslationLanguages: () => [{ code: "es", label: "Spanish" }],
      openTranslationConnectionIfNotExists: async () => ({}) as never,
      sendTranslationAudio: async () => undefined,
      on: () => undefined,
      onResponse: () => undefined,
      onError: () => undefined,
      closeConnection: () => undefined,
    } as RealtimeTranslationProvider;

    factory = new SpeechProviderFactory(
      [ttsMock],
      [sttMock],
      [cloningMock],
      [realtimeMock],
      [realtimeTranslationMock]
    );
  });

  it("should return the correct TTS service", () => {
    expect(factory.getTtsProvider("tts1")).to.equal(ttsMock);
  });
  it('resolves live providers by qualified or bare model without changing legacy defaults', () => {
    const google = liveProvider('google', 'gemini-3.5-transcribe-live');
    const openai = liveProvider('openai', 'gpt-live-transcribe');
    const selection = new SpeechProviderFactory([], [], [], [], [], [google, openai]);
    expect(selection.resolveLiveTranscription().provider).to.equal(openai);
    expect(selection.resolveLiveTranscription('google/gemini-3.5-transcribe-live').provider).to.equal(google);
    expect(selection.resolveLiveTranscription('gemini-3.5-transcribe-live').provider).to.equal(google);
    expect(() => selection.resolveLiveTranscription('openai/gemini-3.5-transcribe-live')).to.throw('Unknown live transcription model');
    expect(selection.listLiveTranscriptionCapabilities().map(provider => provider.id)).to.deep.equal(['google', 'openai']);
  });

  it('uses configured Google for omitted models without substituting explicit OpenAI selections', () => {
    const google = liveProvider('google', 'gemini-3.5-transcribe-live');
    const openai = liveProvider('openai', 'gpt-live-transcribe', false);
    for (const providers of [[google], [openai, google]]) {
      const selection = new SpeechProviderFactory([], [], [], [], [], providers);
      expect(selection.resolveLiveTranscription().provider).to.equal(google);
    }
    const selection = new SpeechProviderFactory([], [], [], [], [], [openai, google]);
    expect(selection.resolveLiveTranscription('openai/gpt-live-transcribe').provider).to.equal(openai);
  });

  it('rejects omitted models when no live provider is configured or bound', () => {
    for (const providers of [[], [liveProvider('google', 'gemini-3.5-transcribe-live', false)]]) {
      const selection = new SpeechProviderFactory([], [], [], [], [], providers);
      expect(() => selection.resolveLiveTranscription()).to.throw('No configured live transcription model');
    }
  });

  it("should throw if TTS service not found", () => {
    expect(() => factory.getTtsProvider("unknown")).to.throw("No TTS service found with the name: unknown");
  });

  it("should return the correct STT service", () => {
    expect(factory.getSttProvider("stt1")).to.equal(sttMock);
  });

  it("should throw if STT service not found", () => {
    expect(() => factory.getSttProvider("unknown")).to.throw("No STT service found with the name: unknown");
  });

  it("should aggregate only advertised speech models", () => {
    const sttModel = {
      id: "stt1/model",
      providerModel: "model",
      displayName: "Model",
      provider: "stt1",
      type: "speech_to_text" as const,
    };
    const ttsModel = {
      id: "tts1/model",
      providerModel: "model",
      displayName: "Model",
      provider: "tts1",
      type: "text_to_speech" as const,
    };
    sttMock.getModels = () => [sttModel];
    ttsMock.getModels = () => [ttsModel];

    expect(factory.listSpeechToTextModels()).to.deep.equal([sttModel]);
    expect(factory.listTextToSpeechModels()).to.deep.equal([ttsModel]);

    const offline = { id: "offline", getModels: () => { throw new Error("unavailable"); } };
    const partial = new SpeechProviderFactory(
      [{ ...ttsMock, ...offline }, ttsMock],
      [sttMock, { ...sttMock, ...offline }],
      [], [], [],
    );
    expect(partial.listSpeechToTextModels()).to.deep.equal([sttModel]);
    expect(partial.listTextToSpeechModels()).to.deep.equal([ttsModel]);
  });

  it("should skip providers without model catalogs", () => {
    expect(factory.listSpeechToTextModels()).to.deep.equal([]);
    expect(factory.listTextToSpeechModels()).to.deep.equal([]);
  });

  it("should return the correct cloning service", () => {
    expect(factory.getCloningProvider("clone1")).to.equal(cloningMock);
  });

  it("should throw if cloning service not found", () => {
    expect(() => factory.getCloningProvider("unknown")).to.throw("No cloning service found with the name: unknown");
  });

  it("should return the correct realtime speech service", () => {
    const result = factory.getRealtimeSpeechProvider("rt1");
    expect(result).to.equal(realtimeMock);
  });

  it("should list realtime provider metadata", () => {
    const providerInfo = {
      name: "rt1",
      enabled: true,
      defaultModel: "model-1",
      models: [{ id: "model-1", displayName: "Model 1" }],
      defaultVoice: "voice-1",
      voices: [{ id: "voice-1", displayName: "Voice 1" }],
    };
    realtimeMock.getProviderInfo = () => providerInfo;

    expect(factory.listRealtimeProviders()).to.deep.equal([providerInfo]);
  });

  it("should throw if realtime speech service not found", () => {
    expect(() => factory.getRealtimeSpeechProvider("unknown"))
      .to.throw("No realtime speech service found with the name: unknown");
  });

  it("should return the correct realtime translation service", () => {
    const result = factory.getRealtimeTranslationProvider("translation1");
    expect(result).to.equal(realtimeTranslationMock);
  });

  it("should list realtime translation languages from the provider", () => {
    expect(factory.listRealtimeTranslationLanguages("translation1")).to.deep.equal([
      { code: "es", label: "Spanish" },
    ]);
  });

  it("should throw if realtime translation service not found", () => {
    expect(() => factory.getRealtimeTranslationProvider("unknown"))
      .to.throw("No realtime translation service found with the name: unknown");
  });
});
