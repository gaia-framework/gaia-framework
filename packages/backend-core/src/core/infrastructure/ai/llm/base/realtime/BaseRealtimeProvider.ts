import EventEmitter from 'node:events';
import WebSocket from 'ws';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { injectable } from 'inversify';
import { RealtimeProvider } from '../../../../../domain/ports/speech/RealtimeProvider.js';
import { RealtimeSessionConfig } from '../../../../../domain/models/speech/RealtimeSessionConfig.js';
import { RealtimeModelInfo, RealtimeProviderInfo } from '../../../../../domain/models/speech/RealtimeProviderInfo.js';
import { WebSocketErrorPayload, WebSocketResponsePayload } from '../../../../../../shared/types/WebSocketEventPayload.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

@injectable()
export abstract class BaseRealtimeProvider implements RealtimeProvider {
  public abstract readonly id: string;
  public abstract getProviderInfo(): RealtimeProviderInfo;
  public abstract getModels(): RealtimeModelInfo[];
  public abstract getVoices(): RealtimeProviderInfo['voices'];

  protected eventEmitter: EventEmitter;
  protected wsMap: Map<string, WebSocket> = new Map();
  private readonly pendingConnections = new Map<string, {
    promise: Promise<WebSocket>;
    controller: AbortController;
  }>();

  constructor(protected loggerService: LoggerService) {
    this.eventEmitter = new EventEmitter();
  }

  public abstract openConnectionIfNotExists(connectionId: string, config?: RealtimeSessionConfig): Promise<WebSocket>;
  public abstract sendText(text: string, connectionId: string): Promise<void>;
  public abstract sendAudio(audioData: Uint8Array, connectionId: string): Promise<void>;

  public on(eventName: string, listener: (data: any) => void): void {
    this.eventEmitter.on(eventName, listener);
  }

  public onResponse(listener: (payload: WebSocketResponsePayload) => void): void {
    this.eventEmitter.on('response', listener);
  }

  public onError(listener: (payload: WebSocketErrorPayload) => void): void {
    this.eventEmitter.on('error', listener);
  }

  public closeConnection(connectionId: string): void {
    this.pendingConnections.get(connectionId)?.controller.abort();
    this.pendingConnections.delete(connectionId);

    const ws = this.wsMap.get(connectionId);

    if (ws) {
      this.wsMap.delete(connectionId);
      ws.close();
      this.loggerService.info(`Closing WebSocket with connectionId: ${connectionId}`);
    } else {
      this.loggerService.warn(`No active WebSocket found with connectionId: ${connectionId}`);
    }
  }

  protected emitResponse(payload: WebSocketResponsePayload): void {
    this.eventEmitter.emit('response', payload);
  }

  protected openConnectionOnce(
    connectionId: string,
    open: (signal: AbortSignal) => Promise<WebSocket>,
  ): Promise<WebSocket> {
    const existing = this.pendingConnections.get(connectionId);

    if (existing) {
      return existing.promise;
    }

    const controller = new AbortController();
    const promise = new Promise<WebSocket>((resolve, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('Realtime connection was closed.')), { once: true });

      void Promise.resolve().then(() => {
        controller.signal.throwIfAborted();

        return open(controller.signal);
      }).then(resolve, reject);
    }).finally(() => {
      if (this.pendingConnections.get(connectionId)?.controller === controller) {
        this.pendingConnections.delete(connectionId);
      }
    });

    this.pendingConnections.set(connectionId, { promise, controller });

    return promise;
  }

  protected emitError(payload: WebSocketErrorPayload): void {
    this.eventEmitter.emit('error', payload);
  }

  protected encodeAudioToBase64(audioData: Uint8Array): string {
    return Buffer.from(audioData).toString('base64');
  }

  protected resolveRealtimeModel(model?: string | null): string {
    const providerInfo = this.getProviderInfo();
    const modelId = model?.trim() || providerInfo.defaultModel;
    if (providerInfo.models.some(candidate => candidate.id === modelId)) {
      return modelId;
    }

    throw new AppError(400, `Invalid realtime model '${modelId}' for provider '${providerInfo.name}'.`, {
      code: 'invalid_realtime_model',
      details: { provider: providerInfo.name, model: modelId },
    });
  }

  protected resolveVoice(config?: RealtimeSessionConfig): string {
    const providerInfo = this.getProviderInfo();
    const requestedVoice = config?.voice?.trim();

    if (!requestedVoice) {
      return providerInfo.defaultVoice;
    }

    const isValidVoice = providerInfo.voices.some(voice => voice.id === requestedVoice);
    if (!isValidVoice) {
      throw new AppError(400, `Invalid realtime voice '${requestedVoice}' for provider '${providerInfo.name}'.`, {
        code: 'invalid_realtime_voice',
        details: {
          provider: providerInfo.name,
          voice: requestedVoice,
        },
      });
    }

    return requestedVoice;
  }

  protected abstract handleIncomingMessage(data: WebSocket.Data, connectionId: string): Promise<void>;
}
