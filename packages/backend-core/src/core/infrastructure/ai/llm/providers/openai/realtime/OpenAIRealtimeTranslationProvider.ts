import EventEmitter from 'node:events';
import { inject, injectable } from 'inversify';
import WebSocket, { type ClientOptions } from 'ws';
import { ConfigService } from '@gaia-framework/config';
import { RealtimeTranslationLanguage } from '../../../../../../domain/models/speech/RealtimeTranslationLanguage.js';
import { RealtimeTranslationSessionConfig } from '../../../../../../domain/models/speech/RealtimeTranslationSessionConfig.js';
import { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import { RealtimeTranslationProvider } from '../../../../../../domain/ports/speech/RealtimeTranslationProvider.js';
import { AppError } from '../../../../../../../shared/types/errorTypes.js';
import { WebSocketErrorPayload, WebSocketResponsePayload } from '../../../../../../../shared/types/WebSocketEventPayload.js';
import CoreTypes from '../../../../../di/types.js';
import { EventDispatcher } from '../../../base/realtime/RealtimeEventDispatcher.js';
import { OpenAIRealtimeTranslationEventHandlerMap } from './OpenAIRealtimeTranslationEventHandlerMap.js';
import { OpenAIRealtimeTranslationEventHandlerRegistry } from './OpenAIRealtimeTranslationEventHandlerRegistry.js';
import { OpenAIRealtimeTranslationServerEvent } from './OpenAIRealtimeTranslationTypes.js';
import {
  DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL,
  openaiRealtimeTranslationModels,
} from './OpenAIRealtimeConfig.js';

interface TranslationSession {
  socket: WebSocket;
  opened: Promise<WebSocket>;
  ready: boolean;
  cancel(): void;
}

@injectable()
export class OpenAIRealtimeTranslationProvider implements RealtimeTranslationProvider {
  public readonly id = 'openai';

  private static readonly SUPPORTED_TRANSLATION_LANGUAGES: readonly RealtimeTranslationLanguage[] = [
    { code: 'zh', label: 'Chinese' },
    { code: 'en', label: 'English' },
    { code: 'fr', label: 'French' },
    { code: 'de', label: 'German' },
    { code: 'hi', label: 'Hindi' },
    { code: 'id', label: 'Indonesian' },
    { code: 'it', label: 'Italian' },
    { code: 'ja', label: 'Japanese' },
    { code: 'ko', label: 'Korean' },
    { code: 'pt', label: 'Portuguese' },
    { code: 'ru', label: 'Russian' },
    { code: 'es', label: 'Spanish' },
    { code: 'vi', label: 'Vietnamese' },
  ];

  private readonly DEFAULT_TRANSLATION_MODEL = 'gpt-realtime-translate';
  private readonly eventEmitter = new EventEmitter();
  private readonly sessions = new Map<string, TranslationSession>();
  private readonly realtimeTranslationModels = openaiRealtimeTranslationModels;
  private readonly eventDispatcher: EventDispatcher<OpenAIRealtimeTranslationEventHandlerMap, OpenAIRealtimeTranslationServerEvent>;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {
    this.eventDispatcher = new EventDispatcher<OpenAIRealtimeTranslationEventHandlerMap, OpenAIRealtimeTranslationServerEvent>(
      loggerService,
      (event: OpenAIRealtimeTranslationServerEvent) => event.type ?? ''
    );

    const registry = new OpenAIRealtimeTranslationEventHandlerRegistry(
      this.eventDispatcher,
      this.loggerService,
      this.emitResponse.bind(this),
      this.emitError.bind(this),
    );
    registry.register();
  }

  public capability() {
    return {
      id: this.id,
      configured: !!this.configService.getOptionalString('ai.llm.providers.openai.apiKey')?.trim(),
      models: this.realtimeTranslationModels.map(id => ({ id, label: 'GPT Realtime Translate' })),
      targetLanguages: this.listSupportedTranslationLanguages(),
      supportsNoiseReduction: true,
    };
  }

  public listSupportedTranslationLanguages(): readonly RealtimeTranslationLanguage[] {
    return OpenAIRealtimeTranslationProvider.SUPPORTED_TRANSLATION_LANGUAGES;
  }

  public on(eventName: string, listener: (data: any) => void): void {
    this.eventEmitter.on(eventName, listener);
  }

  public onResponse(listener: (payload: WebSocketResponsePayload) => void): void {
    this.eventEmitter.on('response', listener);
  }

  public onError(listener: (payload: WebSocketErrorPayload) => void): void {
    this.eventEmitter.on('error', listener);
  }

  public async openTranslationConnectionIfNotExists(
    connectionId: string,
    config: RealtimeTranslationSessionConfig,
  ): Promise<WebSocket> {
    const existing = this.sessions.get(connectionId);
    if (existing) return existing.opened;

    const targetLanguage = config.targetLanguage?.trim();
    if (!targetLanguage) {
      throw new AppError(400, 'Realtime translation target language is required.', {
        code: 'missing_realtime_translation_target_language',
      });
    }

    const modelToUse = config.model?.trim() || this.DEFAULT_TRANSLATION_MODEL;
    if (!this.realtimeTranslationModels.includes(modelToUse)) {
      throw new AppError(400, `Invalid model for OpenAI Realtime translation WebSocket: ${modelToUse}`, {
        code: 'invalid_realtime_translation_model',
        details: { provider: this.id, model: modelToUse },
      });
    }

    this.loggerService.debug(`Opening new OpenAI translation WebSocket connection with connectionId: ${connectionId}`);

    const url = 'wss://api.openai.com/v1/realtime/translations?model=' + encodeURIComponent(modelToUse);
    const socket = this.createWebSocket(url, {
      headers: { Authorization: 'Bearer ' + this.configService.getString('ai.llm.providers.openai.apiKey') },
      handshakeTimeout: 10000,
    });
    let onReady!: (socket: WebSocket) => void;
    let onClosed!: (reason: Error) => void;
    const opened = new Promise<WebSocket>((resolve, reject) => { onReady = resolve; onClosed = reject; });
    const stop = (error: Error, notify: boolean) => {
      if (this.sessions.get(connectionId) !== session) return;

      this.sessions.delete(connectionId);
      clearTimeout(timeout);
      onClosed(error);
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) socket.terminate();
      if (notify && session.ready) {
        this.emitError({ connectionId, error: { code: 'realtime_connection_lost', message: 'OpenAI translation connection closed. Start a new session.' } });
      }
    };
    const session: TranslationSession = { socket, opened, ready: false, cancel: () => stop(new Error('WebSocket closed'), false) };
    const timeout = setTimeout(() => stop(new Error('OpenAI translation setup timed out.'), false), 10000);
    this.sessions.set(connectionId, session);

    socket.on('open', () => {
      if (this.sessions.get(connectionId) !== session) return;
      socket.send(JSON.stringify({
        type: 'session.update',
        session: { audio: {
          input: {
            transcription: { model: DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL },
            ...(config.noiseReductionEnabled && { noise_reduction: { type: 'near_field' } }),
          },
          output: { language: targetLanguage },
        } },
      }));
    });
    socket.on('message', (data: WebSocket.Data) => {
      if (this.sessions.get(connectionId) !== session) return;
      const event = this.parseIncomingMessage(data, connectionId);
      if (!event) return;

      if (event.type === 'session.updated') {
        clearTimeout(timeout);
        session.ready = true;
        onReady(socket);
      } else if (event.type === 'error' && !session.ready) {
        stop(new Error(this.getEventErrorMessage(event)), false);
        return;
      }

      void this.eventDispatcher.dispatch(event, connectionId).catch(() => {
        stop(new Error('Unable to process translation event.'), true);
      });
    });
    socket.on('close', () => stop(new Error('WebSocket closed'), true));
    socket.on('error', (error) => stop(error, true));
    return opened;
  }

  protected createWebSocket(url: string, options: ClientOptions): WebSocket {
    return new WebSocket(url, options);
  }

  public async sendTranslationAudio(
    audioData: Uint8Array,
    connectionId: string
  ): Promise<void> {
    const session = this.sessions.get(connectionId);
    if (!session?.ready) {
      throw new AppError(400, 'Realtime translation session is not configured.', {
        code: 'realtime_translation_not_configured',
      });
    }

    const event = {
      type: 'session.input_audio_buffer.append',
      audio: Buffer.from(audioData).toString('base64'),
    };

    this.loggerService.debug(`Sending audio to OpenAI translation WebSocket with connectionId: ${connectionId}`);
    session.socket.send(JSON.stringify(event));
  }

  public closeConnection(connectionId: string): void {
    this.sessions.get(connectionId)?.cancel();
  }

  private parseIncomingMessage(data: WebSocket.Data, connectionId: string): { type?: string; error?: unknown } | undefined {
    try {
      return typeof data === 'string'
        ? JSON.parse(data)
        : JSON.parse(data.toString());
    } catch (error) {
      const message = `Error parsing OpenAI Realtime translation WebSocket message: ${error}`;
      this.loggerService.error(`${message} connectionId=${connectionId}`);
      this.emitError({ connectionId, error: message });
      return undefined;
    }
  }

  private getEventErrorMessage(event: { error?: unknown }): string {
    if (event.error && typeof event.error === 'object' && 'message' in event.error && typeof event.error.message === 'string') {
      return event.error.message;
    }

    return 'OpenAI realtime translation session error.';
  }

  private emitResponse(payload: WebSocketResponsePayload): void {
    this.eventEmitter.emit('response', payload);
  }

  private emitError(payload: WebSocketErrorPayload): void {
    this.eventEmitter.emit('error', payload);
  }
}
