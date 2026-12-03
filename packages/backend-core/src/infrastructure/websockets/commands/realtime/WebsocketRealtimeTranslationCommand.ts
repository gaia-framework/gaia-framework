import { inject, injectable } from "inversify";
import { BaseEmitterCommand } from "../../base/commands/BaseEmitterCommand.js";
import { WebsocketEmitterCommand } from "../../base/commands/WebsocketEmitterCommand.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { SpeechAppService } from "../../../../core/application/services/media/SpeechAppService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { WebSocketConnectionContextStore } from "../../store/WebSocketConnectionContextStore.js";
import { RootTypes } from "../../../di/types.js";
import { RealtimeTranslationSessionConfig } from "../../../../core/domain/models/speech/RealtimeTranslationSessionConfig.js";

@injectable()
export class WebsocketRealtimeTranslationCommand extends BaseEmitterCommand<WebSocketHandlerContext> implements WebsocketEmitterCommand {
  public readonly prefix = 'realtime.translation';

  constructor(
    @inject(CoreTypes.SpeechAppService) private readonly speechAppService: SpeechAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(RootTypes.WebSocketConnectionContextStore) private readonly contextStore: WebSocketConnectionContextStore
  ) {
    super();
  }

  async execute(context: WebSocketHandlerContext) {
    context.socket.abortSignal?.throwIfAborted();
    const platform = context.socket.platform ?? 'openai';
    const messageData = context.message.data;
    const connectionContext = this.contextStore.get(context.connectionId);

    this.loggerService.info('[WebsocketRealtimeTranslationCommand] Handling realtime translation message', {
      connectionId: context.connectionId,
      platform,
      messageType: context.messageType,
      hasRealtimeTranslationConfig: Boolean(connectionContext?.realtimeTranslationConfig),
      jsonType: context.messageType === 'json' && typeof messageData === 'object' && messageData && 'type' in messageData
        ? String(messageData.type)
        : null,
    });

    if (context.messageType === 'audio') {
      if (!connectionContext?.realtimeTranslationConfig) {
        return {
          type: 'error',
          data: 'Realtime translation session not configured. Send realtime.translation.configure before streaming audio.'
        };
      }

      const audioData: Uint8Array = context.message.data;
      await this.speechAppService.processRealtimeTranslationSpeechData(
        audioData,
        context.connectionId,
        platform
      );
      return;
    }

    if (context.messageType === 'json') {
      if (!this.isRealtimeTranslationConfigureMessage(messageData)) {
        return {
          type: 'error',
          data: 'Realtime translation route only accepts realtime.translation.configure JSON messages and binary audio.'
        };
      }

      const realtimeTranslationConfig = this.toRealtimeTranslationSessionConfig(messageData.payload);
      if (!realtimeTranslationConfig.targetLanguage) {
        return {
          type: 'error',
          data: 'Realtime translation targetLanguage is required.'
        };
      }

      const previous = connectionContext?.realtimeTranslationConfig;
      if (previous && (previous.targetLanguage !== realtimeTranslationConfig.targetLanguage
        || previous.model !== realtimeTranslationConfig.model
        || previous.sourceLanguage !== realtimeTranslationConfig.sourceLanguage
        || !!previous.noiseReductionEnabled !== !!realtimeTranslationConfig.noiseReductionEnabled)) {
        return { type: 'error', data: 'Start a new realtime translation session to change its settings.' };
      }

      const supportedLanguages = this.speechAppService.listRealtimeTranslationLanguages(platform);
      const supportedLanguageCodes = supportedLanguages.map(language => language.code);

      if (!supportedLanguageCodes.includes(realtimeTranslationConfig.targetLanguage)) {
        return {
          type: 'error',
          data: `Unsupported realtime translation targetLanguage "${realtimeTranslationConfig.targetLanguage}" for provider "${platform}". Supported target languages: ${supportedLanguageCodes.join(', ')}.`
        };
      }

      this.loggerService.info('[WebsocketRealtimeTranslationCommand] Received realtime.translation.configure', {
        connectionId: context.connectionId,
        platform,
        targetLanguage: realtimeTranslationConfig.targetLanguage,
        sourceLanguage: realtimeTranslationConfig.sourceLanguage ?? null,
        model: realtimeTranslationConfig.model ?? null,
        noiseReductionEnabled: realtimeTranslationConfig.noiseReductionEnabled ?? null,
      });

      try {
        context.socket.platform = platform;
        await this.speechAppService.openTranslationConnectionToProvider(
          context.connectionId,
          platform,
          realtimeTranslationConfig
        );
        context.socket.abortSignal?.throwIfAborted();
        if (this.contextStore.get(context.connectionId)?.socket !== context.socket) return;
        this.contextStore.set(context.connectionId, { socket: context.socket, realtimeTranslationConfig });
      } catch (error) {
        const current = this.contextStore.get(context.connectionId);
        if (context.socket.abortSignal?.aborted || current?.socket !== context.socket) return;
        if (previous && current.realtimeTranslationConfig === previous) {
          this.contextStore.set(context.connectionId, { ...current, realtimeTranslationConfig: undefined });
        }

        const errorMessage = error instanceof Error
          ? error.message
          : 'Failed to configure realtime translation session.';

        this.loggerService.error(`Failed to configure realtime translation session: ${errorMessage}`);

        return {
          type: 'error',
          data: `Failed to configure realtime translation session: ${errorMessage}`
        };
      }

      return {
        type: 'realtime.translation.configured',
        data: {
          platform,
          targetLanguage: realtimeTranslationConfig.targetLanguage,
          sourceLanguage: realtimeTranslationConfig.sourceLanguage ?? null,
          model: realtimeTranslationConfig.model ?? null,
          noiseReductionEnabled: realtimeTranslationConfig.noiseReductionEnabled ?? null,
        }
      };
    }
  }

  private isRealtimeTranslationConfigureMessage(messageData: unknown): messageData is { type: 'realtime.translation.configure'; payload?: unknown } {
    return Boolean(
      messageData
      && typeof messageData === 'object'
      && 'type' in messageData
      && messageData.type === 'realtime.translation.configure'
    );
  }

  private toRealtimeTranslationSessionConfig(payload?: unknown): RealtimeTranslationSessionConfig {
    const maybePayload = payload && typeof payload === 'object'
      ? payload as Partial<RealtimeTranslationSessionConfig>
      : undefined;

    return {
      targetLanguage: typeof maybePayload?.targetLanguage === 'string' ? maybePayload.targetLanguage.trim() : '',
      sourceLanguage: typeof maybePayload?.sourceLanguage === 'string' && maybePayload.sourceLanguage.trim().length > 0
        ? maybePayload.sourceLanguage.trim()
        : undefined,
      model: typeof maybePayload?.model === 'string' && maybePayload.model.trim().length > 0
        ? maybePayload.model.trim()
        : undefined,
      noiseReductionEnabled: typeof maybePayload?.noiseReductionEnabled === 'boolean'
        ? maybePayload.noiseReductionEnabled
        : undefined,
    };
  }
}