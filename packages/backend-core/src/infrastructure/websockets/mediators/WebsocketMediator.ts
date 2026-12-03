import { ConversationContextGuard, type ConversationContextLease } from '../../../core/application/services/projects/ConversationContextGuard.js';
import { inject, injectable, multiInject, optional } from "inversify";
import { VoiceSessionAppService } from '../../../core/application/services/voice/session/VoiceSessionAppService.js';
import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { WebSocketHandlerContext, WebsocketMessageType } from "../base/contexts/WebsocketHandlerContext.js";
import { OutgoingSocketMessage, WebSocketMessage } from "../types/types.js";
import { WebSocketMessageRouter } from "../routing/WebSocketMessageRouter.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { RootTypes } from "../../di/types.js";
import { Mediator } from "./Mediator.js";
import { ConversationAppService } from "../../../core/application/services/conversations/ConversationAppService.js";
import { RealtimeProvider } from "../../../core/domain/ports/speech/RealtimeProvider.js";
import { RealtimeTranslationProvider } from "../../../core/domain/ports/speech/RealtimeTranslationProvider.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { WebSocketConnectionContextStore } from "../store/WebSocketConnectionContextStore.js";
import { WebSocketConnectionContext } from "../base/contexts/WebSocketConnectionContext.js";
import { WebSocketErrorPayload, WebSocketResponsePayload } from "../../../shared/types/WebSocketEventPayload.js";

@injectable()
export class WebSocketMediator implements Mediator {
  private readonly contextLeases = new Map<string, ConversationContextLease>();
  private readonly contextAbortControllers = new Map<string, AbortController>();

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @multiInject(CoreTypes.RealtimeProvider) private readonly realtimeSpeechProviders: RealtimeProvider[],
    @multiInject(CoreTypes.RealtimeTranslationProvider) private readonly realtimeTranslationProviders: RealtimeTranslationProvider[],
    @inject(RootTypes.WebSocketMessageRouter) private readonly messageRouter: WebSocketMessageRouter,
    @inject(CoreTypes.ConversationAppService) private readonly conversationAppService: ConversationAppService,
    @inject(RootTypes.WebSocketConnectionContextStore) private readonly contextStore: WebSocketConnectionContextStore,
    @inject(CoreTypes.VoiceSessionAppServiceFactory) @optional() private readonly voiceSessions?: () => VoiceSessionAppService,
    @inject(CoreTypes.ConversationContextGuard) private readonly contextGuard?: ConversationContextGuard,
  ) {
    this.subscribeToEvents();
  }

  async receiveMessageFromClient(
    message: WebSocketMessage,
    socket: SocketWrapper,
  ): Promise<void> {
    socket.abortSignal?.throwIfAborted();
    const context: WebSocketHandlerContext = this.createHandlerContext(message, socket);

    this.loggerService.debug(`ConnectionId for WebSocket message request: ${context.connectionId}`);

    const response = await this.messageRouter.routeMessage(context);

    if (socket.abortSignal?.aborted) return;

    if (!response) {
      this.loggerService.debug(`No response from websocket message handler`);

      return;
    }

    const connectionContext: WebSocketConnectionContext = { socket: context.socket };

    await this.sendMessageToClient(response, connectionContext);
  }

  async sendMessageToClient(
    message: OutgoingSocketMessage,
    context: WebSocketConnectionContext,
    conversationId?: string,
    sourceConversationIdOverride?: string,
  ): Promise<void> {
    const websocketContext = context as WebSocketConnectionContext;
    const socket = websocketContext.socket as SocketWrapper;
    this.loggerService.info(
      `Sending message to client from mediator: type=${message.type}`
    );

    let sourceConversationId;

    if (conversationId) {
      if (sourceConversationIdOverride) {
        sourceConversationId = sourceConversationIdOverride;
      } else {
        const conversation = await this.conversationAppService.getConversationById(conversationId);
        sourceConversationId = conversation?.sourceConversationId;
      }
    }

    if (conversationId) {
      socket.send(JSON.stringify({
        message,
        conversationId: conversationId,
        ...(sourceConversationId && { sourceConversationId }),
      }));

      return;
    }

    socket.send(JSON.stringify(message));
  }

  public async closeConnection(connectionId: string, platform?: string): Promise<void> {
    this.loggerService.info(`Closing session for connectionId: ${connectionId}`);

    const context = this.contextStore.get(connectionId);
    const route = context?.socket.route;
    const selectedPlatform = platform ?? context?.socket.platform;
    const translationAlreadyClosed = route === 'realtime/translations' && context?.socket.abortSignal?.aborted;
    this.cancelRealtimeConnection(connectionId);
    this.contextAbortControllers.delete(connectionId);
    const lease = this.contextLeases.get(connectionId);
    this.contextLeases.delete(connectionId);

    try {
      if (!translationAlreadyClosed) await this.closeProviderConnection(connectionId, selectedPlatform, route);
    } catch (error) {
      lease?.abandon();
      throw error;
    }
    await lease?.release();
  }

  private async closeProviderConnection(connectionId: string, platform?: string, route?: string): Promise<void> {
    if (route === 'live') {
      await this.voiceSessions?.().close(connectionId);
      return;
    }
    if (!platform) return;

    const providers = route === 'realtime/translations'
      ? this.realtimeTranslationProviders
      : this.realtimeSpeechProviders;
    const provider = providers.find(service => service.id === platform);

    if (provider) {
      provider.closeConnection(connectionId);
      this.loggerService.info(`Closed session for platform: ${platform}, connectionId: ${connectionId}`);
    } else {
      this.loggerService.warn(`No service found for platform: ${platform}, connectionId: ${connectionId}`);
    }
  }

  private cancelRealtimeConnection(connectionId: string): void {
    this.contextAbortControllers.get(connectionId)?.abort();
    this.removeSocketConnection(connectionId);
  }

  public async storeSocketConnection(socket: SocketWrapper): Promise<void> {
    this.loggerService.info(`Storing socket connection with connectionId: ${socket.connectionId}`);

    if (socket.route === 'realtime/translations') this.trackTranslationConnection(socket);

    if (socket.route === 'realtime') {
      // Match SpeechServiceImpl's default so teardown also cancels implicit OpenAI setup.
      socket.platform ??= 'openai';
      const controller = new AbortController();
      socket.abortSignal = controller.signal;
      this.contextAbortControllers.set(socket.connectionId, controller);
      socket.on('close', () => this.cancelRealtimeConnection(socket.connectionId));

      try {
        if (socket.conversationId) {
          const lease = await this.contextGuard!.hold(socket.connectionId, socket.conversationId, socket.userId, () => {
            // Invalidate pending hydration and queued commands before provider teardown or fence release.
            this.cancelRealtimeConnection(socket.connectionId);
            const provider = this.realtimeSpeechProviders.find(item => item.id === socket.platform);
            try {
              provider?.closeConnection(socket.connectionId);
            } finally {
              socket.close(1011, 'Conversation context lease ended. Reconnect to continue.');
            }
          });
          if (controller.signal.aborted) {
            await lease.release();
            throw new Error('Realtime connection closed during context admission.');
          }
          this.contextLeases.set(socket.connectionId, lease);
        }
      } catch (error) {
        this.cancelRealtimeConnection(socket.connectionId);
        this.contextAbortControllers.delete(socket.connectionId);
        throw error;
      }
    }

    this.contextStore.set(socket.connectionId, { socket });
  }

  private trackTranslationConnection(socket: SocketWrapper): void {
    socket.platform ??= 'openai';
    const controller = new AbortController();
    socket.abortSignal = controller.signal;
    this.contextAbortControllers.set(socket.connectionId, controller);
    socket.on('close', () => {
      if (controller.signal.aborted) return;
      controller.abort();
      // A disconnect must cancel an unacknowledged provider setup before the message queue drains.
      void this.closeProviderConnection(socket.connectionId, socket.platform, socket.route).catch(error => {
        this.loggerService.error('Failed to close the realtime translation provider connection.', error);
      });
    });
  }

  public removeSocketConnection(connectionId: string): void {
    this.loggerService.info(`Removing socket connection with connectionId: ${connectionId}`);
    this.contextStore.remove(connectionId);
  }

  private subscribeToEvents(): void {
    this.realtimeSpeechProviders.forEach(service => {
      service.on('response', this.handleRealtimeSpeechResponse.bind(this));
      service.on('error', this.handleRealtimeSpeechError.bind(this));
    });

    this.realtimeTranslationProviders.forEach(service => {
      service.on('response', this.handleRealtimeSpeechResponse.bind(this));
      service.on('error', this.handleRealtimeSpeechError.bind(this));
    });

  }

  private createHandlerContext(
    message: WebSocketMessage,
    socket: SocketWrapper
  ): WebSocketHandlerContext {
    let data: WebSocketMessage | null = null;
    let type: WebsocketMessageType | null = null;

    if (typeof message === 'object' && !Buffer.isBuffer(message)) {
      data = message;
      type = 'json';
    } else if (typeof message === 'string') {
      try {
        data = JSON.parse(message);
        type = 'json';
      } catch (error: any) {
        this.loggerService.error(`Error parsing JSON message in websocket: ${error.message}`);

        throw new Error(`Failed to parse JSON message in websocket: ${error.message}`, { cause: error });
      }
    } else if (Buffer.isBuffer(message)) {
      data = message;
      type = 'audio';
    }

    if (!data) {
      this.loggerService.error(`Unsupported message data received in websocket`);

      throw new Error('Unsupported message data received in websocket');
    }

    if (!type) {
      this.loggerService.error(`Unsupported message type received in websocket`);

      throw new Error('Unsupported message type received in websocket');
    }

    const context: WebSocketHandlerContext = {
      message: {
        data,
      },
      socket,
      messageType: type as WebsocketMessageType,
      connectionId: socket.connectionId,
      conversationId: socket.conversationId,
    };

    return context;
  }

  private getClientContextByConnectionId(connectionId: string): WebSocketConnectionContext | undefined {
    this.loggerService.debug(`Getting client context for connectionId: ${connectionId}`);

    return this.contextStore.get(connectionId);
  }

  private handleRealtimeSpeechResponse(payload: WebSocketResponsePayload): void {
    this.loggerService.debug(`Received voice response for connectionId: ${payload.connectionId}`);

    const clientContext = this.getClientContextByConnectionId(payload.connectionId);

    if (clientContext) {
      this.loggerService.debug(`Sending voice response to client for connectionId: ${payload.connectionId}`);
      this.sendMessageToClient(payload.data, clientContext).catch(() => {
        this.loggerService.warn(`Failed to deliver voice response for connectionId: ${payload.connectionId}`);
      });
    }
  }

  private handleRealtimeSpeechError(payload: WebSocketErrorPayload): void {
    this.loggerService.error(`Received voice error: ${JSON.stringify(payload.error)} for connectionId: ${payload.connectionId}`);

    const clientContext = this.getClientContextByConnectionId(payload.connectionId);

    if (clientContext) {
      this.loggerService.debug(`Sending voice error to client for connectionId: ${payload.connectionId}`);
      this.sendMessageToClient({ type: 'error', data: payload.error }, clientContext).catch(() => {
        this.loggerService.warn(`Failed to deliver voice error for connectionId: ${payload.connectionId}`);
      });
    }
  }

}
