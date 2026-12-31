import { azureRealtimeConfig, azureRealtimeStartupError, azureSessionUpdate } from './AzureRealtimeConfig.js';
import { trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import { inject, injectable } from "inversify";
import WebSocket from 'ws';
import { directRealtimeToolSchemas } from "../../../../tools/registry/DirectRealtimeToolPolicy.js";
import { ToolExecutor } from "../../../../tools/base/ToolExecutor.js";
import { ToolRegistry } from "../../../../tools/registry/ToolRegistry.js";
import { RealtimeApiTool } from "../../../../../../domain/models/tools/LLMTool.js";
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
  private readonly eventDispatcher: EventDispatcher<OpenAIRealtimeEventHandlerMap, ServerEvent>;
  private readonly conversationHistorySender = new OpenAIRealtimeConversationHistorySender();
  private readonly eventHandlerRegistry: OpenAIRealtimeEventHandlerRegistry;

  constructor(
    @inject(CoreTypes.LoggerService) protected loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) toolExecutor: ToolExecutor,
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

  private toTools(toolReferences?: ToolReference[] | null): RealtimeApiTool[] {
    if (Array.isArray(toolReferences) && toolReferences.length === 0) {
      return [];
    }

    const toolSchemas = directRealtimeToolSchemas(this.toolRegistry, toolReferences);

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
      enabled: !!azureRealtimeConfig(this.configService),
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

    const endpoint = azureRealtimeConfig(this.configService);
    if (!endpoint) throw new Error('Azure Realtime requires a configured endpoint and key.');

    const tools = this.toTools(authorizedTools);
    const update = azureSessionUpdate(
      config?.useAudio ?? true,
      this.resolveVoice(config),
      this.resolveInstructions(config?.instructions),
      tools,
    );
    const socket = this.createWebSocket(endpoint.url, {
      headers: { 'api-key': endpoint.apiKey },
      handshakeTimeout: 15000,
      followRedirects: false,
    });
    this.eventHandlerRegistry.configureToolSelection(connectionId, tools.map(tool => tool.name));
    this.wsMap.set(connectionId, socket);

    return new Promise((resolve, reject) => {
      let phase: 'starting' | 'configuring' | 'ready' = 'starting';
      const current = () => this.wsMap.get(connectionId) === socket;
      const timeout = setTimeout(() => fail(new Error('Azure Realtime session setup timed out.')), 20000);

      const fail = (error: Error) => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', abort);
        if (!current()) return;

        this.wsMap.delete(connectionId);
        this.eventHandlerRegistry.clearConnection(connectionId);
        reject(error);
        socket.close();
      };
      const abort = () => fail(new Error('Realtime connection was closed.'));
      signal.addEventListener('abort', abort, { once: true });

      socket.on('message', (data: WebSocket.Data) => {
        if (!current() || signal.aborted) return;

        if (phase !== 'ready') {
          try {
            const event = JSON.parse(data.toString());
            if (event.type === 'error') {
              fail(new Error('Azure Realtime rejected the session configuration. Verify the deployment and voice settings.'));
              return;
            }
            if (phase === 'starting' && event.type === 'session.created') {
              // Check the backing model before sharing instructions, tools or conversation history.
              const actual = event.session?.model;
              if (actual !== model && !(typeof actual === 'string' && actual.startsWith(model + '-') && /^\d{4}-\d{2}-\d{2}$/.test(actual.slice(model.length + 1)))) {
                fail(new Error('The selected Azure deployment must serve gpt-realtime-2.1.'));
                return;
              }
              phase = 'configuring';
              socket.send(JSON.stringify(update));
            } else if (phase === 'configuring' && event.type === 'session.updated') {
              clearTimeout(timeout);
              const replayedItems = this.conversationHistorySender.send(socket, config?.conversationHistory);
              this.eventHandlerRegistry.registerProviderHistoryReplayItems(connectionId, replayedItems);
              phase = 'ready';
              resolve(socket);
            }
          } catch {
            fail(new Error('Could not initialize the Azure Realtime session.'));
            return;
          }
        }

        void this.handleIncomingMessage(data, connectionId);
      });

      socket.on('unexpected-response', (_request, response) => {
        response.resume();
        fail(azureRealtimeStartupError(response.statusCode));
      });
      socket.on('close', () => fail(new Error('WebSocket closed')));
      socket.on('error', () => fail(azureRealtimeStartupError()));
    });
  }

  public override closeConnection(connectionId: string): void {
    super.closeConnection(connectionId);
    this.eventHandlerRegistry.clearConnection(connectionId);
  }

  protected createWebSocket(url: string, options: WebSocket.ClientOptions): WebSocket {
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
        output_modalities: ["text"],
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
