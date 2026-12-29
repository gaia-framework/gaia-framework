import { trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import { AppError } from "../../../../../../../shared/types/errorTypes.js";
import { inject, injectable } from "inversify";
import WebSocket, { ClientOptions } from 'ws';
import { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { ToolRegistry } from "../../../../tools/registry/ToolRegistry.js";
import { BaseRealtimeProvider } from "../../../base/realtime/BaseRealtimeProvider.js";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { ServerEvent } from "./types.js";
import { OpenAIRealtimeEventHandlerMap } from "./OpenAIRealtimeEventHandlerMap.js";
import { OpenAIRealtimeEventHandlerRegistry } from "./OpenAIRealtimeEventHandlerRegistry.js";
import { ConfigService } from "@gaia-framework/config";
import { RealtimeApiTool } from "../../../../../../domain/models/tools/LLMTool.js";
import CoreTypes from "../../../../../di/types.js";
import { WebSocketServiceImpl } from "../../../../../services/websocket/WebSocketServiceImpl.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import {
  DEFAULT_OPENAI_REALTIME_MODEL,
  DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL,
  OPENAI_REALTIME_VOICES,
  openaiRealtimeModels,
} from "./OpenAIRealtimeConfig.js";
import { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import { MessageAppService } from "../../../../../../application/services/messages/MessageAppService.js";
import type { ContentMediaService } from "../../../../../../domain/ports/services/media/ContentMediaService.js";
import { SharedTypes } from '../../../../../../../shared/di/types.js';
import type { ConversationResponseNotificationService } from '../../../../../../../shared/application/services/notifications/ConversationResponseNotificationService.js';
import { RealtimeSessionConfig } from "../../../../../../domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeModelInfo, RealtimeProviderInfo } from "../../../../../../domain/models/speech/RealtimeProviderInfo.js";
import { ToolReference } from "../../../../../../domain/models/tools/ToolReference.js";
import { OpenAIRealtimeConversationHistorySender } from "./OpenAIRealtimeConversationHistorySender.js";
import type { RealtimeToolApprovalDecisionInput } from "../../../../../../domain/ports/speech/RealtimeProvider.js";
import { GaiaPromptTemplates } from '../../../../../../domain/models/prompts/GaiaPromptTemplates.js';
import { resolveRealtimeInstructions } from '../../../base/realtime/resolveRealtimeInstructions.js';
import { RealtimeWorkingContextRegistry } from '../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js';

@injectable()
export class OpenAIRealtimeProvider extends BaseRealtimeProvider {
  public readonly id: string = "openai";
  private readonly DEFAULT_VOICE = 'marin';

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

  private toTools(toolReferences?: ToolReference[] | null, authenticated = true): RealtimeApiTool[] {
    if (Array.isArray(toolReferences) && toolReferences.length === 0) {
      return [];
    }

    const toolSchemas = directRealtimeToolSchemas(this.toolRegistry, toolReferences);

    const tools: RealtimeApiTool[] = toolSchemas.filter(fn => (fn.name === trackingControl || !this.toolRegistry.getApprovalPolicyForFunction(fn.name)?.mandatory)
      && (authenticated || !this.toolRegistry.findToolForFunction(fn.name)?.isAvailableForUser)).map(fn => ({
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

  protected createWebSocket(url: string, options: ClientOptions): WebSocket {
    return new WebSocket(url, options);
  }

  /**
   * Lazily open a WebSocket connection to OpenAI for the given connectionId.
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
    const modelToUse = this.resolveRealtimeModel(config?.model);

    if (this.wsMap.has(connectionId)) {
      this.loggerService.debug(`Reusing existing OpenAI WebSocket connection with connectionId: ${connectionId}`);

      return this.wsMap.get(connectionId)!;
    }

    this.loggerService.debug(`Opening new OpenAI WebSocket connection with connectionId: ${connectionId}`);

    const authorizedTools = await this.toolRegistry.resolveForUser(this.connectionContextService.getUserId(connectionId), config?.tools, this.connectionContextService.getConversationId(connectionId));
    signal.throwIfAborted();

    return new Promise((resolve, reject) => {
      const useAudio = config?.useAudio ?? true;
      const tools = this.toTools(authorizedTools);
      this.eventHandlerRegistry.configureToolSelection(connectionId, tools.map(tool => tool.name));
      const instructions = this.resolveInstructions(config?.instructions);
      const voice = this.resolveVoice(config);

      const url = `wss://api.openai.com/v1/realtime?model=${modelToUse}`;
      const openaiWebSocket = this.createWebSocket(url, {
        headers: {
          "Authorization": `Bearer ${this.configService.getString('ai.llm.providers.openai.apiKey')}`,
        },
      });

      this.wsMap.set(connectionId, openaiWebSocket);
      const isCurrentSocket = () => !signal.aborted && this.wsMap.get(connectionId) === openaiWebSocket;
      const abortConnection = () => {
        if (this.wsMap.get(connectionId) === openaiWebSocket) this.wsMap.delete(connectionId);

        openaiWebSocket.close();
        reject(new Error('Realtime connection was closed.'));
      };
      signal.addEventListener('abort', abortConnection, { once: true });

      openaiWebSocket.on('open', () => {
        if (!isCurrentSocket()) return;

        this.loggerService.info(`Connected to OpenAI with connectionId: ${connectionId}`);

        if (useAudio) {
          openaiWebSocket.send(JSON.stringify({
            type: "session.update",
            session: {
              type: "realtime",
              output_modalities: ["audio"],
              audio: {
                input: {
                  format: {
                    type: 'audio/pcm',
                    rate: 24000,
                  },
                  transcription: {
                    model: DEFAULT_OPENAI_REALTIME_TRANSCRIPTION_MODEL
                  },
                  turn_detection: {
                    type: "server_vad"
                  }
                },
                output: {
                  format: {
                    type: 'audio/pcm',
                    rate: 24000
                  },
                  voice,
                }
              },
              tools,
              tool_choice: 'auto',
              instructions,
            }
          }));
        } else {
          openaiWebSocket.send(JSON.stringify({
            type: "session.update",
            session: {
              type: "realtime",
              output_modalities: ["text"],
              tools,
              tool_choice: 'auto',
              instructions,
            }
          }));
        }


        // Don't resolve session here. Wait until its created from OpenAI
        // with a session.created event
      });

      openaiWebSocket.on('message', async (data: any) => {
        if (!isCurrentSocket()) return;

        this.loggerService.debug(`Received message with connectionId: ${connectionId}`);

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
          this.loggerService.debug(`Session created for connectionId: ${connectionId}`);
          const replayedItems = this.conversationHistorySender.send(openaiWebSocket, config?.conversationHistory);

          this.eventHandlerRegistry.registerProviderHistoryReplayItems(connectionId, replayedItems);
          resolve(openaiWebSocket);
        }

        await this.handleIncomingMessage(data, connectionId);
      });

      openaiWebSocket.on('close', () => {
        signal.removeEventListener('abort', abortConnection);
        if (!isCurrentSocket()) return;

        this.loggerService.warn(`OpenAI WebSocket closed with connectionId: ${connectionId}`);
        this.wsMap.delete(connectionId);
        this.eventHandlerRegistry.clearConnection(connectionId);
        reject(new Error('WebSocket closed'));
      });

      openaiWebSocket.on('error', (error) => {
        signal.removeEventListener('abort', abortConnection);
        if (!isCurrentSocket()) return;

        this.loggerService.error('OpenAI realtime WebSocket error', {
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

  public async handleIncomingMessage(
    data: WebSocket.Data,
    connectionId: string
  ): Promise<void> {
    let serverEvent: ServerEvent;

    try {
      const event = typeof data === 'string'
        ? JSON.parse(data)
        : JSON.parse(data.toString());
      serverEvent = event as ServerEvent;
    } catch (e) {
      this.loggerService.error("OpenAI Realtime WebSocket returned malformed JSON.", {
        errorName: e instanceof Error ? e.name : "UnknownError",
      });
      this.emitError({
        connectionId: connectionId,
        error: "OpenAI Realtime returned a malformed event."
      });

      return;
    }

    this.loggerService.debug(`OpenAI Realtime WebSocket event type: ${serverEvent.type}`);
    this.loggerService.debug(`OpenAI Realtime WebSocket connectionId: ${connectionId}`);

    try {
      await this.eventDispatcher.dispatch(serverEvent, connectionId);
    } catch (error) {
      this.loggerService.error("OpenAI Realtime event handling failed.", {
        eventType: serverEvent.type,
        errorName: error instanceof Error ? error.name : "UnknownError",
      });
      this.emitError({
        connectionId,
        error: "A realtime event could not be processed.",
      });
    }
  }

  public async sendText(
    text: string,
    connectionId: string
  ): Promise<void> {
    this.loggerService.debug('Sending text to OpenAI Realtime WebSocket', { connectionId });
    this.loggerService.debug(`Connection ID: ${connectionId}`);

    const openaiWebSocket = await this.openConnectionIfNotExists(connectionId);

    openaiWebSocket.send(JSON.stringify({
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

    openaiWebSocket.send(JSON.stringify({
      type: "response.create",
    }));
  }

  public async sendAudio(
    audioData: Uint8Array,
    connectionId: string
  ): Promise<void> {
    const openaiWebSocket = await this.openConnectionIfNotExists(connectionId);

    const base64AudioData = this.encodeAudioToBase64(audioData);
    const event = {
      type: 'input_audio_buffer.append',
      audio: base64AudioData
    };

    this.loggerService.debug(`Sending audio to OpenAI Realtime WebSocket with connectionId: ${connectionId}`);

    openaiWebSocket.send(JSON.stringify(event));
  }

  public async createRealtimeSession(config?: RealtimeSessionConfig): Promise<string> {
    const model = this.resolveRealtimeModel(config?.model);
    const body = {
      session: {
        type: "realtime",
        model,
        output_modalities: [config?.useAudio === false ? 'text' : 'audio'],
        ...(config?.useAudio === false ? {} : { audio: { output: { voice: this.resolveVoice(config) } } }),
        tools: this.toTools(config?.tools, false),
        tool_choice: 'auto',
        instructions: this.resolveInstructions(config?.instructions)
      }
    };

    const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.configService.getString('ai.llm.providers.openai.apiKey')}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    this.assertBootstrapResponse(response);

    const data: unknown = await response.json().catch(() => undefined);

    if (!data || typeof data !== 'object' || !('value' in data)
      || typeof data.value !== 'string' || !data.value.trim()) {
      throw new AppError(502, 'Realtime provider returned an invalid client secret.', {
        code: 'realtime_provider_invalid_response',
      });
    }

    return data.value;
  }

  public async generateEphemeralSessionToken(config?: RealtimeSessionConfig): Promise<string> {
    const model = this.resolveRealtimeModel(config?.model);
    const body = {
      model,
      voice: this.resolveVoice(config),
      tools: this.toTools(config?.tools, false),
      tool_choice: 'auto',
      instructions: this.resolveInstructions(config?.instructions)
    };

    const response = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.configService.getString('ai.llm.providers.openai.apiKey')}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const data: any = await response.json();

    return data.client_secret.value;
  }

  public async handleWebRtcOffer(
    offer: any,
    config?: RealtimeSessionConfig
  ): Promise<string> {
    const baseUrl = "https://api.openai.com/v1/realtime/calls";
    const modelToUse = this.resolveRealtimeModel(config?.model);
    const url = `${baseUrl}?model=${modelToUse}&voice=${this.resolveVoice(config)}`;
    const sdpResponse = await fetch(url, {
      method: "POST",
      body: offer,
      headers: {
        Authorization: `Bearer ${await this.createRealtimeSession(config)}`,
        "Content-Type": "application/sdp"
      },
    });

    this.assertBootstrapResponse(sdpResponse);
    const sdp = await sdpResponse.text();

    if (!sdp.trim()) {
      throw new AppError(502, 'Realtime provider returned an empty SDP answer.', {
        code: 'realtime_provider_invalid_response',
      });
    }

    return sdp;
  }

  private assertBootstrapResponse(response: Response): void {
    if (!response.ok) {
      // Provider error bodies can contain request details; expose only the upstream status.
      void response.body?.cancel().catch(() => undefined);
      throw new AppError(502, 'Realtime provider could not complete the bootstrap request.', {
        code: 'realtime_provider_request_failed',
        details: { provider: 'openai', upstreamStatus: response.status },
      });
    }
  }
}
import { directRealtimeToolSchemas } from '../../../../tools/registry/DirectRealtimeToolPolicy.js';
