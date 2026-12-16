import { trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import { inject, injectable } from "inversify";
import WebSocket from 'ws';
import { FunctionToolSchema } from "../../../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { ToolExecutor } from "../../../../tools/base/ToolExecutor.js";
import { ToolRegistry } from "../../../../tools/registry/ToolRegistry.js";
import { LLMTool, RealtimeApiTool } from "../../../../../../domain/models/tools/LLMTool.js";
import { ConfigService } from "@gaia-framework/config";
import { BaseRealtimeProvider } from "../../../base/realtime/BaseRealtimeProvider.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { OpenAIRealtimeEventHandlerMap } from "../../openai/realtime/OpenAIRealtimeEventHandlerMap.js";
import { OpenAIRealtimeEventHandlerRegistry } from "../../openai/realtime/OpenAIRealtimeEventHandlerRegistry.js";
import { ServerEvent } from "../../openai/realtime/types.js";
import CoreTypes from "../../../../../di/types.js";
import { WebSocketServiceImpl } from "../../../../../services/websocket/WebSocketServiceImpl.js";
import { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import { MessageAppService } from "../../../../../../application/services/messages/MessageAppService.js";
import type { ContentMediaService } from "../../../../../../domain/ports/services/media/ContentMediaService.js";
import { SharedTypes } from '../../../../../../../shared/di/types.js';
import type { ConversationResponseNotificationService } from '../../../../../../../shared/application/services/notifications/ConversationResponseNotificationService.js';
import { RealtimeSessionConfig } from "../../../../../../domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeModelInfo, RealtimeProviderInfo } from "../../../../../../domain/models/speech/RealtimeProviderInfo.js";
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { DEFAULT_OPENAI_REALTIME_MODEL, OPENAI_REALTIME_VOICES, openaiRealtimeModels } from "../../openai/realtime/OpenAIRealtimeConfig.js";
import { OpenAIRealtimeConversationHistorySender } from "../../openai/realtime/OpenAIRealtimeConversationHistorySender.js";
import type { RealtimeToolApprovalDecisionInput } from "../../../../../../domain/ports/speech/RealtimeProvider.js";
import { GaiaPromptTemplates } from "../../../../../../domain/models/prompts/GaiaPromptTemplates.js";
import { resolveRealtimeInstructions } from "../../../base/realtime/resolveRealtimeInstructions.js";
import { RealtimeWorkingContextRegistry } from '../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js';

@injectable()
export class AzureRealtimeProvider extends BaseRealtimeProvider {
  public readonly id: string = "azure";
  private readonly DEFAULT_VOICE = 'marin';
  private eventDispatcher: EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>;
  private conversationHistorySender = new OpenAIRealtimeConversationHistorySender();
  private eventHandlerRegistry: OpenAIRealtimeEventHandlerRegistry;

  constructor(
    @inject(CoreTypes.LoggerService) protected loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) toolExecutor: ToolExecutor,
    @inject(CoreTypes.ToolRegistry) private toolRegistry: ToolRegistry,
    @inject(CoreTypes.ConnectionContextService) private connectionContextService: ConnectionContextService,
    @inject(CoreTypes.MessageAppService) private messageAppService: MessageAppService,
    @inject(CoreTypes.ContentMediaService) private contentMediaService: ContentMediaService,
    @inject(SharedTypes.ConversationResponseNotificationService)
    private conversationResponseNotificationService: ConversationResponseNotificationService,
    @inject(CoreTypes.RealtimeWorkingContextRegistry) private realtimeWorkingContextRegistry: RealtimeWorkingContextRegistry,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.GaiaPromptTemplates) private readonly promptTemplates: GaiaPromptTemplates,
  ) {
    super(loggerService);
    
    this.eventDispatcher = new EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>(
      loggerService,
      (event: ServerEvent) => event.type
    );

    const webSocketService: WebSocketService = new WebSocketServiceImpl(
      (connectionId: string) => this.wsMap.get(connectionId),
      loggerService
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
        audioPersistenceEnabled: this.configService.getOptionalBoolean("objectStorage.enabled") ?? false,
      },
    );
    this.eventHandlerRegistry.register();
  }

  private getApprovalDecisionTool(): RealtimeApiTool {
    return {
      type: "function" as const,
      name: "submit_tool_approval_decision",
      description: "Submit the user's approval or rejection for one pending realtime tool approval request. Do not include the original tool name or arguments.",
      parameters: {
        type: "object",
        properties: {
          approvalRequestId: {
            type: "string",
            description: "The ID of the pending realtime approval request.",
          },
          decision: {
            type: "string",
            enum: ["approved", "denied"],
            description: "Whether the user approved or denied the pending action.",
          },
        },
        required: ["approvalRequestId", "decision"],
      },
    };
  }

  private toTools(toolReferences?: ToolReference[] | null): LLMTool[] {
    if (Array.isArray(toolReferences) && toolReferences.length === 0) {
      return [];
    }

    const toolSchemas: FunctionToolSchema[] = Array.isArray(toolReferences)
      ? this.toolRegistry.getSchemasForReferences(toolReferences.map(tool => tool.name))
      : this.toolRegistry.getAllSchemas();

    const tools: RealtimeApiTool[] = toolSchemas.filter(fn => (fn.name === trackingControl || !this.toolRegistry.getApprovalPolicyForFunction(fn.name)?.mandatory)).map(fn => ({
      type: "function" as const,
      ...fn,
    }));

    if (tools.length > 0 && !tools.some(tool => tool.name === "submit_tool_approval_decision")) {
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

  private resolveInstructions(instructions?: string | null): string {
    return resolveRealtimeInstructions(instructions, this.promptTemplates);
  }

  public getModels(): RealtimeModelInfo[] {
    return openaiRealtimeModels.map(model => ({ ...model }));
  }

  public getVoices(): RealtimeProviderInfo['voices'] {
    return OPENAI_REALTIME_VOICES.map(voice => ({
      id: voice,
      displayName: voice.charAt(0).toUpperCase() + voice.slice(1),
    }));
  }

  public getProviderInfo(): RealtimeProviderInfo {
    return {
      name: this.id,
      enabled: true,
      defaultModel: DEFAULT_OPENAI_REALTIME_MODEL,
      models: this.getModels(),
      defaultVoice: this.DEFAULT_VOICE,
      voices: this.getVoices(),
    };
  }

  /**
   * Lazily open a WebSocket connection to Azure for the given connectionId.
   * @param connectionId 
   */
  public openConnectionIfNotExists(connectionId: string, config?: RealtimeSessionConfig): Promise<WebSocket> {
    return this.openConnectionOnce(connectionId, signal => this.openAuthorizedConnection(connectionId, signal, config));
  }

  private async openAuthorizedConnection(
    connectionId: string,
    signal: AbortSignal,
    config?: RealtimeSessionConfig,
  ): Promise<WebSocket> {
    const model = this.resolveRealtimeModel(config?.model);

    if (this.wsMap.has(connectionId)) {
      this.loggerService.debug(`Reusing existing WebSocket connection with connectionId: ${connectionId}`);

      return this.wsMap.get(connectionId)!;
    }

    this.loggerService.info(`Opening new Azure WebSocket connection with connectionId: ${connectionId}`);

    const authorizedTools = await this.toolRegistry.resolveForUser(this.connectionContextService.getUserId(connectionId), config?.tools, this.connectionContextService.getConversationId(connectionId));
    signal.throwIfAborted();

    return new Promise((resolve, reject) => {
      const azureRealtime = this.configService.get('ai.llm.providers.azure.endpoints.realtimeWss') as { endpoint: string; endpointKey: string };
      const useAudio = config?.useAudio ?? true;
      const tools = this.toTools(authorizedTools);
      this.eventHandlerRegistry.configureToolSelection(connectionId, authorizedTools.map(tool => tool.name));
      const instructions = this.resolveInstructions(config?.instructions);
      const voice = this.resolveVoice(config);
      let url = `${azureRealtime.endpoint}?api-version=2024-10-01-preview&deployment=${model}&api-key=${azureRealtime.endpointKey}`;
      const azureWs = this.createWebSocket(url);

      this.wsMap.set(connectionId, azureWs);
      const isCurrentSocket = () => !signal.aborted && this.wsMap.get(connectionId) === azureWs;
      const abortConnection = () => {
        if (this.wsMap.get(connectionId) === azureWs) this.wsMap.delete(connectionId);

        azureWs.close();
        reject(new Error('Realtime connection was closed.'));
      };
      signal.addEventListener('abort', abortConnection, { once: true });

      azureWs.on('open', () => {
        if (!isCurrentSocket()) return;

        this.loggerService.info(`Connected to Azure OpenAI with connectionId: ${connectionId}`);

        if (useAudio) {
          azureWs.send(JSON.stringify({
            type: "session.update",
            session: {
              turn_detection: { type: "server_vad" },
              input_audio_transcription: { model: "whisper-1" },
              voice,
              tools,
              tool_choice: 'auto',
              instructions,
            }
          }));
        } else {
          azureWs.send(JSON.stringify({
            type: "session.update",
            session: {
              modalities: ["text"],
              tools,
              tool_choice: 'auto',
              instructions,
            }
          }));
        }

        // Don't resolve until session here. Wait till it is created
        // from Azure with a session.created event
      });

      azureWs.on('message', async (data: any) => {
        if (!isCurrentSocket()) return;

        this.loggerService.info(`Received message with connectionId: ${connectionId}`);

        let message;

        try {
          message = JSON.parse(data.toString());
        } catch (error) {
          this.loggerService.error('Failed to parse incoming realtime message', {
            connectionId,
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });

          return;
        }

        if (message.type === 'session.created') {
          this.loggerService.info(`Session created for connectionId: ${connectionId}`);
          const replayedItems = this.conversationHistorySender.send(azureWs, config?.conversationHistory);
          this.eventHandlerRegistry.registerProviderHistoryReplayItems(connectionId, replayedItems);
          resolve(azureWs);
        }

        await this.handleIncomingMessage(data, connectionId);
      });

      azureWs.on('close', () => {
        signal.removeEventListener('abort', abortConnection);
        if (!isCurrentSocket()) return;

        this.loggerService.warn(`Azure WebSocket closed with connectionId: ${connectionId}`);
        this.wsMap.delete(connectionId);
        this.eventHandlerRegistry.clearConnection(connectionId);
        reject(new Error('WebSocket closed'));
      });

      azureWs.on('error', (error) => {
        signal.removeEventListener('abort', abortConnection);
        if (!isCurrentSocket()) return;

        this.loggerService.error('Azure realtime WebSocket error', {
          connectionId,
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
        this.wsMap.delete(connectionId);
        this.eventHandlerRegistry.clearConnection(connectionId);
        reject(error);
      });
    });
  }

  public override closeConnection(connectionId: string): void {
    super.closeConnection(connectionId);
    this.eventHandlerRegistry.clearConnection(connectionId);
  }

  protected createWebSocket(url: string): WebSocket {
    return new WebSocket(url);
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

  public async handleIncomingMessage(data: WebSocket.Data, connectionId: string): Promise<void> {
    let serverEvent: ServerEvent;
    try {
      const event = typeof data === 'string' ? JSON.parse(data) : JSON.parse(data.toString());
      serverEvent = this.normalizeServerEvent(event as Record<string, unknown>);
    } catch (e) {
      this.loggerService.error("Azure OpenAI Realtime WebSocket returned malformed JSON.", {
        errorName: e instanceof Error ? e.name : "UnknownError",
      });
      this.emitError({
        connectionId,
        error: "Azure OpenAI Realtime returned a malformed event.",
      });
      return;
    }

    this.loggerService.debug(`Azure OpenAI Realtime WebSocket event type: ${serverEvent.type}`);
    this.loggerService.debug(`Azure OpenAI Realtime WebSocket connectionId: ${connectionId}`);

    try {
      await this.eventDispatcher.dispatch(serverEvent, connectionId);
    } catch (error) {
      this.loggerService.error("Azure OpenAI Realtime event handling failed.", {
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
    this.loggerService.debug('Sending text to Azure OpenAI Realtime WebSocket', { connectionId });
    this.loggerService.debug(`Connection ID: ${connectionId}`);

    const azureWs = await this.openConnectionIfNotExists(connectionId);

    azureWs.send(JSON.stringify({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: text
          }
        ]
      }
    }));

    azureWs.send(JSON.stringify({
      type: "response.create",
      response: {
        modalities: ["text"],
      }
    }));
  }

  public async sendAudio(audioData: Uint8Array, connectionId: string): Promise<void> {
    const azureWs = await this.openConnectionIfNotExists(connectionId);
    this.loggerService.debug(`Azure Websocket connectionId: ${connectionId}`);

    const base64AudioData = this.encodeAudioToBase64(audioData);
    const event = {
      type: 'input_audio_buffer.append',
      audio: base64AudioData
    };

    this.loggerService.debug(`Sending audio to Azure OpenAI Realtime WebSocket with connectionId: ${connectionId}`);

    azureWs.send(JSON.stringify(event));
  }
}
