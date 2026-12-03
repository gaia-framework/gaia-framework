import { expect } from "chai";
import sinon from "sinon";
import { WebsocketRealtimeTranslationCommand } from "./WebsocketRealtimeTranslationCommand.js";
import { SpeechAppService } from "../../../../core/application/services/media/SpeechAppService.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WinstonLoggerService } from "../../../../core/infrastructure/services/logging/WinstonLoggerService.js";
import { SpeechAppServiceImpl } from "../../../../core/application/services/media/SpeechAppServiceImpl.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { SocketWrapper } from "../../../../shared/types/SocketWrapper.js";

function createSocket(overrides: Partial<SocketWrapper> = {}): SocketWrapper {
  return {
    connectionId: overrides.connectionId ?? "conn-translation-1",
    route: overrides.route ?? "realtime/translations",
    platform: overrides.platform ?? "openai",
    userId: overrides.userId ?? "user-1",
    send: overrides.send ?? (() => {}),
    on: overrides.on ?? (() => {}),
    close: overrides.close ?? (() => {}),
    ...overrides,
  } as SocketWrapper;
}

function createJsonContext(socket: SocketWrapper, data: unknown): WebSocketHandlerContext {
  return {
    message: { data },
    socket,
    messageType: "json",
    connectionId: socket.connectionId,
  } as WebSocketHandlerContext;
}

describe("WebsocketRealtimeTranslationCommand", () => {
  let speechAppService: sinon.SinonStubbedInstance<SpeechAppService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;
  let contextStore: WebSocketConnectionContextStore;
  let command: WebsocketRealtimeTranslationCommand;

  beforeEach(() => {
    speechAppService = sinon.createStubInstance(SpeechAppServiceImpl);
    loggerService = sinon.createStubInstance(WinstonLoggerService);
    contextStore = new WebSocketConnectionContextStore();
    speechAppService.listRealtimeTranslationLanguages.returns([
      { code: "zh", label: "Chinese" },
      { code: "en", label: "English" },
      { code: "fr", label: "French" },
      { code: "de", label: "German" },
      { code: "hi", label: "Hindi" },
      { code: "id", label: "Indonesian" },
      { code: "it", label: "Italian" },
      { code: "ja", label: "Japanese" },
      { code: "ko", label: "Korean" },
      { code: "pt", label: "Portuguese" },
      { code: "ru", label: "Russian" },
      { code: "es", label: "Spanish" },
      { code: "vi", label: "Vietnamese" },
    ]);
    command = new WebsocketRealtimeTranslationCommand(speechAppService, loggerService, contextStore);
  });

  it("stores translation config and acknowledges realtime.translation.configure", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.translation.configure",
      payload: {
        targetLanguage: " es ",
        model: "gpt-realtime-translate",
        noiseReductionEnabled: true,
      },
    }));

    expect(result).to.deep.equal({
      type: "realtime.translation.configured",
      data: {
        platform: "openai",
        targetLanguage: "es",
        sourceLanguage: null,
        model: "gpt-realtime-translate",
        noiseReductionEnabled: true,
      },
    });
    expect(contextStore.get(socket.connectionId)?.realtimeTranslationConfig).to.deep.equal({
      targetLanguage: "es",
      sourceLanguage: undefined,
      model: "gpt-realtime-translate",
      noiseReductionEnabled: true,
    });
    sinon.assert.calledOnceWithExactly(
      speechAppService.openTranslationConnectionToProvider,
      socket.connectionId,
      "openai",
      {
        targetLanguage: "es",
        sourceLanguage: undefined,
        model: "gpt-realtime-translate",
        noiseReductionEnabled: true,
      }
    );
    sinon.assert.calledOnceWithExactly(speechAppService.listRealtimeTranslationLanguages, "openai");
  });

  it('keeps an active translation session attached to its configured language', async () => {
    const socket = createSocket({ platform: 'google' });
    contextStore.set(socket.connectionId, { socket, realtimeTranslationConfig: { targetLanguage: 'es' } });

    const result = await command.execute(createJsonContext(socket, {
      type: 'realtime.translation.configure', payload: { targetLanguage: 'fr' },
    }));

    expect(result?.type).to.equal('error');
    expect(contextStore.get(socket.connectionId)?.realtimeTranslationConfig?.targetLanguage).to.equal('es');
    sinon.assert.notCalled(speechAppService.openTranslationConnectionToProvider);
  });

  it('leaves a disconnected socket removed when provider setup fails late', async () => {
    const socket = createSocket({ platform: 'google' });
    contextStore.set(socket.connectionId, { socket });

    let fail!: (error: Error) => void;
    speechAppService.openTranslationConnectionToProvider.returns(new Promise((_resolve, reject) => { fail = reject; }));

    const configuring = command.execute(createJsonContext(socket, {
      type: 'realtime.translation.configure', payload: { targetLanguage: 'es' },
    }));
    expect(contextStore.get(socket.connectionId)?.realtimeTranslationConfig).to.be.undefined;
    contextStore.remove(socket.connectionId);
    fail(new Error('Disconnected before provider setup'));
    expect(await configuring).to.be.undefined;
    expect(contextStore.get(socket.connectionId)).to.be.undefined;
  });

  it('clears the old configuration if opening its replacement provider session fails', async () => {
    const socket = createSocket({ platform: 'google' });
    contextStore.set(socket.connectionId, { socket, realtimeTranslationConfig: { targetLanguage: 'es' } });
    speechAppService.openTranslationConnectionToProvider.rejects(new Error('Provider unavailable'));

    const result = await command.execute(createJsonContext(socket, {
      type: 'realtime.translation.configure', payload: { targetLanguage: 'es' },
    }));

    expect(result?.type).to.equal('error');
    expect(contextStore.get(socket.connectionId)?.realtimeTranslationConfig).to.be.undefined;
  });

  it("rejects audio before translation configure", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute({
      message: { data: new Uint8Array([1, 2, 3]) },
      socket,
      messageType: "audio",
      connectionId: socket.connectionId,
    } as WebSocketHandlerContext);

    expect(result).to.deep.equal({
      type: "error",
      data: "Realtime translation session not configured. Send realtime.translation.configure before streaming audio."
    });
    sinon.assert.notCalled(speechAppService.processRealtimeTranslationSpeechData);
  });

  it("sends audio to the translation app service after configure", async () => {
    const socket = createSocket();
    const audio = new Uint8Array([1, 2, 3]);
    contextStore.set(socket.connectionId, {
      socket,
      realtimeTranslationConfig: { targetLanguage: "fr" },
    });

    await command.execute({
      message: { data: audio },
      socket,
      messageType: "audio",
      connectionId: socket.connectionId,
    } as WebSocketHandlerContext);

    sinon.assert.calledOnceWithExactly(
      speechAppService.processRealtimeTranslationSpeechData,
      audio,
      socket.connectionId,
      "openai"
    );
  });

  it("requires targetLanguage", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.translation.configure",
      payload: {},
    }));

    expect(result).to.deep.equal({
      type: "error",
      data: "Realtime translation targetLanguage is required."
    });
    sinon.assert.notCalled(speechAppService.openTranslationConnectionToProvider);
  });

  it("rejects unsupported targetLanguage", async () => {
    const socket = createSocket();
    contextStore.set(socket.connectionId, { socket });

    const result = await command.execute(createJsonContext(socket, {
      type: "realtime.translation.configure",
      payload: {
        targetLanguage: "ar",
      },
    }));

    expect(result).to.deep.equal({
      type: "error",
      data: "Unsupported realtime translation targetLanguage \"ar\" for provider \"openai\". Supported target languages: zh, en, fr, de, hi, id, it, ja, ko, pt, ru, es, vi."
    });
    sinon.assert.notCalled(speechAppService.openTranslationConnectionToProvider);
    sinon.assert.calledOnceWithExactly(speechAppService.listRealtimeTranslationLanguages, "openai");
  });
});