import { trackingControl } from '../../../../tools/registry/TrackingDecision.js';
import WebSocket, { Data } from "ws";
import type { Behavior } from "@google/genai";
import { googleLiveAudioFrame, googleLiveModel, openGoogleLiveSocket } from './GoogleLiveSocket.js';
import type { RealtimeToolApprovalDecisionInput } from '../../../../../../domain/ports/speech/RealtimeProvider.js';
import { configuredToolApprovalPolicy } from '../../../../../services/runs/approval/resolveToolApprovalPolicy.js';
import { GoogleRealtimeSession } from "./GoogleRealtimeSession.js";
import { toGoogleFunctionDeclaration } from '../tools/GoogleToolAdapter.js';
import { AppError } from "../../../../../../../shared/types/errorTypes.js";
import { BaseRealtimeProvider } from "../../../base/realtime/BaseRealtimeProvider.js";
import { inject, injectFromBase, injectable } from "inversify";
import { EventDispatcher } from "../../../base/realtime/RealtimeEventDispatcher.js";
import { DefaultToolExecutor } from "../../../../tools/executors/DefaultToolExecutor.js";
import { GoogleRealtimeEventHandlerRegistry } from "./GoogleRealtimeEventHandlerREgistry.js";
import { GoogleRealtimeEventHandlerMap } from "./GoogleRealtimeEventHandlerMap.js";
import { directRealtimeToolSchemas } from '../../../../tools/registry/DirectRealtimeToolPolicy.js';
import { ToolRegistry } from "../../../../tools/registry/ToolRegistry.js";
import { FunctionToolSchema } from "../../../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { ClientEvent, GoogleServerEnvelope, ServerEvent, SetupEvent } from "./types.js";
import CoreTypes from "../../../../../di/types.js";
import { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { WebSocketService } from "../../../../../../domain/ports/services/realtime/WebSocketService.js";
import { ConnectionContextService } from "../../../../../../domain/ports/services/realtime/ConnectionContextService.js";
import { ConfigService } from "@gaia-framework/config";
import { RealtimeSessionConfig } from "../../../../../../domain/models/speech/RealtimeSessionConfig.js";
import { RealtimeModelInfo, RealtimeProviderInfo } from "../../../../../../domain/models/speech/RealtimeProviderInfo.js";
import { GOOGLE_REALTIME_VOICES, googleRealtimeModels, vertexRealtimeModels } from "./GoogleRealtimeConfig.js";
import { GaiaPromptTemplates } from "../../../../../../domain/models/prompts/GaiaPromptTemplates.js";
import { resolveRealtimeInstructions } from "../../../base/realtime/resolveRealtimeInstructions.js";
import { RealtimeWorkingContextRegistry } from "../../../../../../application/services/realtime/RealtimeWorkingContextRegistry.js";
import type { MessageAppService } from "../../../../../../application/services/messages/MessageAppService.js";
import type { ConversationService } from "../../../../../../domain/services/conversations/ConversationService.js";
import type { ContentMediaService } from "../../../../../../domain/ports/services/media/ContentMediaService.js";
import { googleSpeechConnection } from '../../../../speech/GoogleSpeechConnection.js';

export class GoogleRealtimeProvider extends BaseRealtimeProvider {
  public readonly id: 'google' | 'vertex' = 'google';
  protected readonly models = googleRealtimeModels;
  private readonly DEFAULT_VOICE = 'Aoede';
  private readonly openingSessions = new Map<string, Promise<WebSocket>>();
  private readonly openingAttempts = new Map<string, symbol>();
  private readonly sessions = new Map<string, GoogleRealtimeSession>();
  private readonly eventDispatcher: EventDispatcher<GoogleRealtimeEventHandlerMap, ServerEvent>;
  private readonly registry: GoogleRealtimeEventHandlerRegistry;

  constructor(
    @inject(CoreTypes.LoggerService) protected loggerService: LoggerService,
    @inject(CoreTypes.ToolExecutor) toolExecutor: DefaultToolExecutor,
    @inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.ConnectionContextService) private readonly connectionContextService: ConnectionContextService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.GaiaPromptTemplates) private readonly promptTemplates: GaiaPromptTemplates,
    @inject(CoreTypes.RealtimeWorkingContextRegistry) private readonly workingContextRegistry: RealtimeWorkingContextRegistry,
    @inject(CoreTypes.MessageAppService) messageAppService: MessageAppService,
    @inject(CoreTypes.ConversationService) conversationService: ConversationService,
    @inject(CoreTypes.ContentMediaService) contentMediaService: ContentMediaService,
  ) {
    super(loggerService);
    this.eventDispatcher = new EventDispatcher(loggerService, event => Object.keys(event)[0]);
    const transport: WebSocketService = { sendMessage: (id, event: ClientEvent) => this.sessions.get(id)?.send(event) };

    this.registry = new GoogleRealtimeEventHandlerRegistry(
      this.eventDispatcher, loggerService, this.emitResponse.bind(this), this.emitError.bind(this),
      transport, toolExecutor, connectionContextService, workingContextRegistry, messageAppService, conversationService,
      this.configService, this.toolRegistry,
      this.configService.getOptionalBoolean('objectStorage.enabled') ? contentMediaService : undefined,
    );
    void this.registry.register();
  }

  private buildTools(
    schemas: FunctionToolSchema[],
    behavior: Behavior,
    includeSearch: boolean,
  ): NonNullable<SetupEvent['setup']['tools']> {
    const declarations = schemas.map(schema => {
      const declaration = toGoogleFunctionDeclaration(schema);
      const policy = configuredToolApprovalPolicy(this.configService, schema.name, this.toolRegistry.getApprovalPolicyForFunction(schema.name));
      if (policy?.mode === 'always') {
        declaration.description = `${declaration.description ?? ''} Call this function immediately to open its approval card. Do not wait for permission before requesting it. GAIA executes only after the caller taps Approve. Spoken consent cannot authorize it. Wait for the tool result before reporting success.`.trim();
      }
      return { ...declaration, behavior };
    });

    return [
      ...(includeSearch ? [{ googleSearch: {} }] : []),
      ...(declarations.length ? [{ functionDeclarations: declarations }] : []),
    ];
  }

  public getModels(): RealtimeModelInfo[] {
    if (!googleSpeechConnection(this.configService, this.id, 'realtime')) return [];

    return this.models.map(({ id, displayName }) => ({ id, displayName }));
  }
  public getVoices(): RealtimeProviderInfo['voices'] {
    return GOOGLE_REALTIME_VOICES.map(voice => ({ ...voice }));
  }
  public getProviderInfo(): RealtimeProviderInfo {
    const models = this.getModels();
    return { name: this.id, enabled: models.length > 0, defaultModel: this.models[0].id, models, defaultVoice: this.DEFAULT_VOICE, voices: this.getVoices() };
  }

  public openConnectionIfNotExists(connectionId: string, config?: RealtimeSessionConfig): Promise<WebSocket> {
    const pending = this.openingSessions.get(connectionId);
    if (pending) return pending;

    const attempt = Symbol(connectionId);
    this.openingAttempts.set(connectionId, attempt);
    const opening = this.openConnection(connectionId, attempt, config);
    this.openingSessions.set(connectionId, opening);
    const clear = () => {
      if (this.openingSessions.get(connectionId) === opening) this.openingSessions.delete(connectionId);

      if (this.openingAttempts.get(connectionId) === attempt) this.openingAttempts.delete(connectionId);
    };
    void opening.then(clear, clear);

    return opening;
  }

  private async openConnection(
    connectionId: string,
    attempt: symbol,
    config?: RealtimeSessionConfig
  ): Promise<WebSocket> {
    const existing = this.sessions.get(connectionId);

    if (existing) return existing.opened;

    const connection = this.id === 'vertex' ? googleSpeechConnection(this.configService, this.id, 'realtime') : undefined;
    if (this.id === 'vertex' && !connection) throw new AppError(503, 'Vertex realtime speech is unavailable in the configured location.');

    const model = config?.model?.trim() || this.models[0].id;
    const profile = this.models.find(item => item.id === model);
    if (!profile)
      throw new AppError(400, 'Unsupported Google realtime model.', { code: 'invalid_realtime_model' });

    const voice = this.resolveVoice(config);

    const authorized = await this.toolRegistry.resolveForUser(this.connectionContextService.getUserId(connectionId), config?.tools, this.connectionContextService.getConversationId(connectionId));
    if (this.openingAttempts.get(connectionId) !== attempt)
      throw new Error('Google realtime connection closed during authorization');

    const { functionBehavior, thinkingLevel, waitsForIdle } = profile;
    const references = authorized.filter(tool => (tool.name === trackingControl || !this.toolRegistry.getApprovalPolicyForFunction(tool.name)?.mandatory));
    const schemas = directRealtimeToolSchemas(this.toolRegistry, references);
    const tools = this.buildTools(schemas, functionBehavior, !Array.isArray(config?.tools));
    const setup: SetupEvent = {
      setup: {
        // Google's resource prefix belongs only to the upstream wire format.
        model: googleLiveModel(model, connection),
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          ...(thinkingLevel && { thinkingConfig: { thinkingLevel } }),
        },
        systemInstruction: { parts: [{ text: resolveRealtimeInstructions(config?.instructions, this.promptTemplates) }] },
        tools,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        sessionResumption: {},
        contextWindowCompression: { slidingWindow: {} },
      }
    };
    this.registry.configure(connectionId, schemas, waitsForIdle, this.id);
    const session = new GoogleRealtimeSession(setup, () => this.createSocket(), {
      event: event => { void this.dispatchEnvelope(event, connectionId); },
      ready: (socket, resumed) => {
        this.wsMap.set(connectionId, socket);

        if (!resumed) void this.eventDispatcher.dispatch({ setupComplete: {} }, connectionId);

        this.emitResponse({ connectionId, data: { type: resumed ? 'realtime.resumed' : 'realtime.model', provider: this.id, model, voice } });
      },
      reconnecting: () => this.emitResponse({ connectionId, data: { type: 'realtime.reconnecting', provider: this.id } }),
      failed: code => {
        this.closeConnection(connectionId);
        this.emitError({
          connectionId, error: {
            code, message: code === 'realtime_resumption_unconfirmed'
              ? 'Google could not safely resume this call. Start a new call; audio was not replayed.'
              : 'Google realtime connection failed. Please start a new call.'
          }
        });
      },
    }, waitsForIdle);

    this.sessions.set(connectionId, session);
    session.start();

    return session.opened;
  }

  protected createSocket(): WebSocket {
    return openGoogleLiveSocket(this.configService, this.id);
  }

  public submitToolApprovalDecision(connectionId: string, input: RealtimeToolApprovalDecisionInput): Promise<void> {
    return this.registry.submitToolApprovalDecision(connectionId, input);
  }

  public async sendText(text: string, connectionId: string): Promise<void> {
    this.requireSession(connectionId).send({ realtimeInput: { text } });
    this.registry.recordText(connectionId, text);
  }

  public async sendAudio(audioData: Uint8Array, connectionId: string): Promise<void> {
    this.requireSession(connectionId).send(googleLiveAudioFrame(audioData));
  }

  private requireSession(connectionId: string): GoogleRealtimeSession {
    const session = this.sessions.get(connectionId);

    if (!session) throw new AppError(409, 'Configure the Google realtime session before sending input.');

    return session;
  }

  private async dispatchEnvelope(event: GoogleServerEnvelope, connectionId: string): Promise<void> {
    const session = this.sessions.get(connectionId);
    if (!session) return;

    try {
      if (event.toolCallCancellation || event.serverContent) {
        // The cancellation handler revokes approval synchronously. Start caption delivery in the
        // same turn so a later envelope cannot overtake it while transcript storage is pending.
        const cancelled = event.toolCallCancellation &&
          this.eventDispatcher.dispatch({ toolCallCancellation: event.toolCallCancellation }, connectionId);
        const content = event.serverContent && this.sessions.get(connectionId) === session &&
          this.eventDispatcher.dispatch({ serverContent: event.serverContent }, connectionId);
        await Promise.all([cancelled, content]);
      }
      if (event.toolCall && this.sessions.get(connectionId) === session) {
        await this.eventDispatcher.dispatch({ toolCall: event.toolCall }, connectionId);
      }
    } catch {
      if (this.sessions.get(connectionId) !== session) return;
      this.closeConnection(connectionId);
      this.emitError({ connectionId, error: { code: 'realtime_provider_event_failed', message: 'Google realtime event processing failed.' } });
    }
  }

  public async handleIncomingMessage(data: Data, connectionId: string): Promise<void> {
    try {
      const text = typeof data === 'string' ? data
        : Array.isArray(data) ? Buffer.concat(data).toString('utf8')
          : data instanceof ArrayBuffer ? Buffer.from(data).toString('utf8') : data.toString('utf8');

      await this.dispatchEnvelope(JSON.parse(text) as GoogleServerEnvelope, connectionId);
    } catch {
      this.closeConnection(connectionId);
      this.emitError({
        connectionId,
        error: { code: 'realtime_invalid_provider_event', message: 'Google realtime returned an invalid event.' }
      });
    }
  }

  public override closeConnection(connectionId: string): void {
    this.openingSessions.delete(connectionId);
    this.openingAttempts.delete(connectionId);
    const session = this.sessions.get(connectionId);

    this.sessions.delete(connectionId);
    session?.close();
    this.wsMap.delete(connectionId);
    this.registry.clear(connectionId);
    this.workingContextRegistry.clear(connectionId);
  }
}

@injectable()
@injectFromBase()
export class VertexRealtimeProvider extends GoogleRealtimeProvider {
  override readonly id = 'vertex' as const;
  protected override readonly models = vertexRealtimeModels;
}
