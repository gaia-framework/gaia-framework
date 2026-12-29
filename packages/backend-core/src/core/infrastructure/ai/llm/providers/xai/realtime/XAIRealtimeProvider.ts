import { trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import { inject, injectable } from 'inversify';
import WebSocket, { ClientOptions } from 'ws';
import { BaseRealtimeProvider } from '../../../base/realtime/BaseRealtimeProvider.js';
import { EventDispatcher } from '../../../base/realtime/RealtimeEventDispatcher.js';
import { OpenAIRealtimeEventHandlerMap } from '../../openai/realtime/OpenAIRealtimeEventHandlerMap.js';
import { OpenAIRealtimeEventHandlerRegistry } from '../../openai/realtime/OpenAIRealtimeEventHandlerRegistry.js';
import { ServerEvent } from '../../openai/realtime/types.js';
import { DefaultToolExecutor } from '../../../../tools/executors/DefaultToolExecutor.js';
import { ToolRegistry } from '../../../../tools/registry/ToolRegistry.js';
import { RealtimeApiTool } from '../../../../../../domain/models/tools/LLMTool.js';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../../di/types.js';
import { WebSocketServiceImpl } from '../../../../../services/websocket/WebSocketServiceImpl.js';
import { LoggerService } from '../../../../../../domain/ports/services/LoggerService.js';
import { WebSocketService } from '../../../../../../domain/ports/services/realtime/WebSocketService.js';
import { ConnectionContextService } from '../../../../../../domain/ports/services/realtime/ConnectionContextService.js';
import { MessageAppService } from '../../../../../../application/services/messages/MessageAppService.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { SharedTypes } from '../../../../../../../shared/di/types.js';
import type { ConversationResponseNotificationService } from '../../../../../../../shared/application/services/notifications/ConversationResponseNotificationService.js';
import { RealtimeSessionConfig } from '../../../../../../domain/models/speech/RealtimeSessionConfig.js';
import { RealtimeModelInfo, RealtimeProviderInfo } from '../../../../../../domain/models/speech/RealtimeProviderInfo.js';
import { ToolReference } from '../../../../../../domain/models/tools/ToolReference.js';
import { XAI_REALTIME_VOICES, xaiRealtimeModels } from './XAIRealtimeConfig.js';
import { OpenAIRealtimeConversationHistorySender } from '../../openai/realtime/OpenAIRealtimeConversationHistorySender.js';
import type { RealtimeToolApprovalDecisionInput } from '../../../../../../domain/ports/speech/RealtimeProvider.js';
import { GaiaPromptTemplates } from '../../../../../../domain/models/prompts/GaiaPromptTemplates.js';
import { resolveRealtimeInstructions } from '../../../base/realtime/resolveRealtimeInstructions.js';
import { RealtimeWorkingContextRegistry } from '../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js';

@injectable()
export class XAIRealtimeProvider extends BaseRealtimeProvider {
  public readonly id = 'xai';
  private readonly DEFAULT_MODEL = 'grok-voice-think-fast-1.0';
  private readonly DEFAULT_VOICE = 'eve';

  private readonly eventDispatcher: EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>;
  private readonly conversationHistorySender = new OpenAIRealtimeConversationHistorySender();
  private readonly eventHandlerRegistry: OpenAIRealtimeEventHandlerRegistry;

  constructor(
    @inject(CoreTypes.LoggerService) protected loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.ConnectionContextService) private readonly connectionContextService: ConnectionContextService,
    @inject(CoreTypes.MessageAppService) private readonly messageAppService: MessageAppService,
    @inject(CoreTypes.ContentMediaService) private readonly contentMediaService: ContentMediaService,
    @inject(SharedTypes.ConversationResponseNotificationService)
    private readonly conversationResponseNotificationService: ConversationResponseNotificationService,
    @inject(CoreTypes.RealtimeWorkingContextRegistry) private readonly realtimeWorkingContextRegistry: RealtimeWorkingContextRegistry,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.GaiaPromptTemplates) private readonly promptTemplates: GaiaPromptTemplates,
  ) {
    super(loggerService);

    this.eventDispatcher = new EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>(
      loggerService,
      (event: ServerEvent) => event.type,
    );

    const webSocketService: WebSocketService = new WebSocketServiceImpl(
      (connectionId: string) => this.wsMap.get(connectionId),
      loggerService,
    );

    this.eventHandlerRegistry = new OpenAIRealtimeEventHandlerRegistry(
      this.eventDispatcher,
      this.loggerService,
      this.id,
      this.emitResponse.bind(this),
      this.emitError.bind(this),
      webSocketService,
      toolExecutor,
      this.toolRegistry,
      this.messageAppService,
      this.connectionContextService,
      this.contentMediaService,
      this.conversationResponseNotificationService,
      this.realtimeWorkingContextRegistry,
      {
        toolContinuationMode: 'after_client_playback',
        approvalDecisionMode: 'direct_tool_output',
        audioPersistenceEnabled: this.configService.getOptionalBoolean("objectStorage.enabled") ?? false,
      },
    );
    this.eventHandlerRegistry.register();
  }

  private getApprovalDecisionTool(): RealtimeApiTool {
    return {
      type: 'function' as const,
      name: 'submit_tool_approval_decision',
      description: "Submit the user's approval or rejection for one pending realtime tool approval request. Do not include the original tool name or arguments.",
      parameters: {
        type: 'object',
        properties: {
          approvalRequestId: {
            type: 'string',
            description: 'The ID of the pending realtime approval request.',
          },
          decision: {
            type: 'string',
            enum: ['approved', 'denied'],
            description: 'Whether the user approved or denied the pending action.',
          },
        },
        required: ['approvalRequestId', 'decision'],
      },
    };
  }

  private toTools(toolReferences?: ToolReference[] | null): RealtimeApiTool[] {
    if (Array.isArray(toolReferences) && toolReferences.length === 0) {
      return [];
    }

    const toolSchemas = directRealtimeToolSchemas(this.toolRegistry, toolReferences);

    const tools: RealtimeApiTool[] = toolSchemas.filter(fn => (fn.name === trackingControl || !this.toolRegistry.getApprovalPolicyForFunction(fn.name)?.mandatory)).map(fn => ({
      type: 'function' as const,
      ...fn,
    }));

    if (tools.length > 0 && !tools.some(tool => tool.name === 'submit_tool_approval_decision')) {
      tools.push(this.getApprovalDecisionTool());
    }

    return tools;
  }

  public async submitToolApprovalDecision(
    connectionId: string,
    input: RealtimeToolApprovalDecisionInput
  ): Promise<void> {
    await this.eventHandlerRegistry.submitToolApprovalDecision(connectionId, input);
  }

  public async continueAfterClientPlayback(connectionId: string, continuationId: string, cancelled?: boolean): Promise<void> {
    await this.eventHandlerRegistry.continueAfterClientPlayback(connectionId, continuationId, ...(cancelled ? [true] : []));
  }

  private resolveInstructions(instructions?: string | null): string {
    return resolveRealtimeInstructions(instructions, this.promptTemplates);
  }

  public getModels(): RealtimeModelInfo[] {
    return xaiRealtimeModels.map(model => ({ ...model }));
  }

  public getVoices(): RealtimeProviderInfo['voices'] {
    return XAI_REALTIME_VOICES.map(voice => ({ ...voice }));
  }

  public getProviderInfo(): RealtimeProviderInfo {
    return {
      name: this.id,
      enabled: true,
      defaultModel: this.DEFAULT_MODEL,
      models: this.getModels(),
      defaultVoice: this.DEFAULT_VOICE,
      voices: this.getVoices(),
    };
  }

  protected createWebSocket(
    url: string,
    options: ClientOptions,
  ): WebSocket {
    return new WebSocket(url, options);
  }

  private normalizeServerEvent(event: Record<string, unknown>): ServerEvent {
    if (event.type === 'conversation.item.created') {
      return {
        ...event,
        type: 'conversation.item.added',
      } as unknown as ServerEvent;
    }

    return event as unknown as ServerEvent;
  }

  public openConnectionIfNotExists(connectionId: string, config?: RealtimeSessionConfig): Promise<WebSocket> {
    return this.openConnectionOnce(connectionId, signal => this.openAuthorizedConnection(connectionId, signal, config));
  }

  private async openAuthorizedConnection(
    connectionId: string,
    signal: AbortSignal,
    config?: RealtimeSessionConfig,
  ): Promise<WebSocket> {
    const existing = this.wsMap.get(connectionId);

    if (existing) {
      return existing;
    }

    const authorizedTools = await this.toolRegistry.resolveForUser(this.connectionContextService.getUserId(connectionId), config?.tools, this.connectionContextService.getConversationId(connectionId));
    signal.throwIfAborted();

    return new Promise((resolve, reject) => {
      let isSettled = false;
      const modelToUse = config?.model ?? this.DEFAULT_MODEL;
      const useAudio = config?.useAudio ?? true;
      const tools = this.toTools(authorizedTools);
      this.eventHandlerRegistry.configureToolSelection(connectionId, tools.map(tool => tool.name));
      const instructions = this.resolveInstructions(config?.instructions);
      const voice = this.resolveVoice(config);

      const resolveConnection = (socket: WebSocket, reason: string): void => {
        if (isSettled) {
          return;
        }

        isSettled = true;
        const replayedItems = this.conversationHistorySender.send(socket, config?.conversationHistory);

        this.eventHandlerRegistry.registerProviderHistoryReplayItems(connectionId, replayedItems);
        this.loggerService.debug(`xAI realtime connection ready for connectionId: ${connectionId} via ${reason}`);
        resolve(socket);
      };

      const rejectConnection = (error: Error | string): void => {
        if (isSettled) {
          return;
        }

        isSettled = true;
        reject(error instanceof Error ? error : new Error(error));
      };

      if (!xaiRealtimeModels.some(model => model.id === modelToUse)) {
        const errorMessage = `Invalid model for xAI Realtime WebSocket: ${modelToUse}`;

        this.loggerService.error(errorMessage);
        rejectConnection(errorMessage);

        return;
      }

      const url = `wss://api.x.ai/v1/realtime?model=${encodeURIComponent(modelToUse)}`;
      const xaiWebSocket = this.createWebSocket(url, {
        headers: {
          Authorization: `Bearer ${this.configService.getString('ai.llm.providers.xai.apiKey')}`,
        },
      });

      this.wsMap.set(connectionId, xaiWebSocket);
      const isCurrentSocket = () => !signal.aborted && this.wsMap.get(connectionId) === xaiWebSocket;
      const abortConnection = () => {
        if (this.wsMap.get(connectionId) === xaiWebSocket) this.wsMap.delete(connectionId);

        xaiWebSocket.close();
        reject(new Error('Realtime connection was closed.'));
      };
      signal.addEventListener('abort', abortConnection, { once: true });

      xaiWebSocket.on('open', () => {
        if (!isCurrentSocket()) return;

        this.loggerService.info(`Connected to xAI with connectionId: ${connectionId}`);

        const session = useAudio
          ? {
            voice,
            instructions,
            turn_detection: { type: 'server_vad' },
            audio: {
              input: {
                format: {
                  type: 'audio/pcm',
                  rate: 24000,
                },
              },
              output: {
                format: {
                  type: 'audio/pcm',
                  rate: 24000,
                },
              },
            },
            tools,
            tool_choice: 'auto',
          }
          : {
            instructions,
            turn_detection: null,
            tools,
            tool_choice: 'auto',
          };

        xaiWebSocket.send(JSON.stringify({
          type: 'session.update',
          session,
        }));

      });

      xaiWebSocket.on('message', async (data: WebSocket.Data) => {
        if (!isCurrentSocket()) return;

        this.loggerService.debug(`Received message with connectionId: ${connectionId}`);

        let message: Record<string, unknown>;

        try {
          message = JSON.parse(data.toString()) as Record<string, unknown>;
        } catch (error) {
          this.loggerService.error('Failed to parse incoming xAI realtime message', {
            connectionId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });

          return;
        }

        if (message.type === 'session.updated') {
          resolveConnection(xaiWebSocket, String(message.type));
        }

        await this.handleIncomingMessage(data, connectionId);
      });

      xaiWebSocket.on('close', (code) => {
        signal.removeEventListener('abort', abortConnection);
        if (!isCurrentSocket()) return;

        const closeMessage = `xAI WebSocket closed with connectionId: ${connectionId} code: ${code}`;
        this.loggerService.warn(closeMessage);
        this.wsMap.delete(connectionId);
        this.eventHandlerRegistry.clearConnection(connectionId);
        rejectConnection(closeMessage);
      });

      xaiWebSocket.on('error', (error) => {
        signal.removeEventListener('abort', abortConnection);
        if (!isCurrentSocket()) return;

        this.loggerService.error('xAI realtime WebSocket error', {
          connectionId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        this.wsMap.delete(connectionId);
        this.eventHandlerRegistry.clearConnection(connectionId);
        rejectConnection(error);
      });
    });
  }

  public override closeConnection(connectionId: string): void {
    super.closeConnection(connectionId);
    this.eventHandlerRegistry.clearConnection(connectionId);
  }

  public async handleIncomingMessage(data: WebSocket.Data, connectionId: string): Promise<void> {
    let serverEvent: ServerEvent;

    try {
      const rawEvent = typeof data === 'string'
        ? JSON.parse(data)
        : JSON.parse(data.toString());
      serverEvent = this.normalizeServerEvent(rawEvent as Record<string, unknown>);
    } catch (error) {
      this.loggerService.error("xAI Realtime WebSocket returned malformed JSON.", {
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      this.emitError({
        connectionId,
        error: "xAI Realtime returned a malformed event.",
      });

      return;
    }

    this.loggerService.debug(`xAI Realtime WebSocket event type: ${serverEvent.type}`);
    this.loggerService.debug(`xAI Realtime WebSocket connectionId: ${connectionId}`);

    try {
      await this.eventDispatcher.dispatch(serverEvent, connectionId);
    } catch (error) {
      this.loggerService.error("xAI Realtime event handling failed.", {
        eventType: serverEvent.type,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      this.emitError({
        connectionId,
        error: "A realtime event could not be processed.",
      });
    }
  }

  public async sendText(text: string, connectionId: string): Promise<void> {
    this.loggerService.debug('Sending text to xAI Realtime WebSocket', { connectionId });
    this.loggerService.debug(`Connection ID: ${connectionId}`);

    const xaiWebSocket = await this.openConnectionIfNotExists(connectionId);

    xaiWebSocket.send(JSON.stringify({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text,
          },
        ],
      },
    }));

    xaiWebSocket.send(JSON.stringify({
      type: 'response.create',
    }));
  }

  public async sendAudio(audioData: Uint8Array, connectionId: string): Promise<void> {
    const xaiWebSocket = await this.openConnectionIfNotExists(connectionId);
    const base64AudioData = this.encodeAudioToBase64(audioData);

    xaiWebSocket.send(JSON.stringify({
      type: 'input_audio_buffer.append',
      audio: base64AudioData,
    }));
  }
}
import { directRealtimeToolSchemas } from '../../../../tools/registry/DirectRealtimeToolPolicy.js';
