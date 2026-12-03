import { inject, injectable } from "inversify";
import { WebSocketAdapter } from "../adapters/WebSocketAdapter.js";
import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { WebSocketController } from "./WebSocketController.js";
import { WebSocketMediator } from "../mediators/WebsocketMediator.js";
import { SpeechAppService } from "../../../core/application/services/media/SpeechAppService.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { LocalAgentToolService } from "../../../core/infrastructure/ai/tools/implementations/localagent/LocalAgentToolService.js";
import { RootTypes } from "../../di/types.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { WebSocketMessage } from "../types/types.js";
import { UserSessionWebSocketController } from './UserSessionWebSocketController.js';
import { ConnectedDeviceAppService } from '../../../modules/devices/application/services/ConnectedDeviceAppService.js';
import { DeviceTypes } from '../../../modules/devices/infrastructure/di/types.js';
import { SharedTypes } from "../../../shared/di/types.js";
import {
  BotDeliveryInvocationRouter,
  WorkspaceRunnerInvocationRouter,
} from "../../../shared/application/services/routing/RoutedSocketInvocationRouter.js";
import { createBotDeliveryTargetId } from '../routing/BotDeliveryRoute.js';
import { isWebSocketBotPlatform } from '../routing/WebSocketBotPlatformResolver.js';

@injectable()
export class WebSocketControllerImpl implements WebSocketController {
  constructor(
    @inject(CoreTypes.SpeechAppService) private readonly speechAppService: SpeechAppService,
    @inject(RootTypes.WebSocketAdapter) private socketAdapter: WebSocketAdapter,
    @inject(RootTypes.WebSocketMediator) private readonly webSocketMediator: WebSocketMediator,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.LocalAgentToolService) private readonly localAgentToolService: LocalAgentToolService,
    @inject(SharedTypes.WorkspaceRunnerInvocationRouter) private readonly workspaceRunnerRouter: WorkspaceRunnerInvocationRouter,
    @inject(SharedTypes.BotDeliveryInvocationRouter) private readonly botDeliveryRouter: BotDeliveryInvocationRouter,
    @inject(RootTypes.UserSessionWebSocketController) private readonly userSessionWebSocketController: UserSessionWebSocketController,
    @inject(DeviceTypes.ConnectedDeviceAppService) private readonly connectedDeviceAppService: ConnectedDeviceAppService,
  ) {
  }

  public setAdapter(adapter: WebSocketAdapter) {
    this.socketAdapter = adapter;

    this.socketAdapter.onConnection((socket) => this.handleConnection(socket));
    this.socketAdapter.onMessage((message, socket) => this.handleMessageReceived(message, socket));
    this.socketAdapter.onClose((socket) => this.handleClose(socket));
  }

  public async handleConnection(socket: SocketWrapper) {
    if (socket.route === 'session') {
      await this.userSessionWebSocketController.handleConnection(socket);
      return;
    }

    if (socket.route === "runner" && socket.runId) {
      await this.workspaceRunnerRouter.register(socket.runId, socket);
      this.loggerService.info(`Runner-agent connected for runId: ${socket.runId}`);
    }

    if (socket.route === 'bot'
      && socket.botServiceUserId
      && isWebSocketBotPlatform(socket.platform)) {
      const targetId = createBotDeliveryTargetId(socket.botServiceUserId, socket.platform);
      socket.ownerGeneration = await this.botDeliveryRouter.register(targetId, socket);
      this.loggerService.info('[BotDelivery] Receiver connected', { platform: socket.platform });
      return;
    }

    await this.webSocketMediator.storeSocketConnection(socket);

    if (socket.sessionId && socket.userId) {
      socket.conversationId = await this.localAgentToolService.getConversationId(socket.sessionId);
      await this.localAgentToolService.registerWebSocketConnection(socket);
    }

  }

  public async handleClose(socket: SocketWrapper) {
    if (socket.route === 'session') {
      await this.userSessionWebSocketController.handleClose(socket);
      return;
    }

    this.loggerService.info(`Client disconnected; closing session with connectionId: ${socket.connectionId}...`);

    if (socket.route === "runner" && socket.runId) {
      await this.workspaceRunnerRouter.unregister(socket.runId, socket);
      this.loggerService.info(`Runner-agent disconnected and removed from registry for runId: ${socket.runId}`);
    }

    if (socket.route === 'bot'
      && socket.botServiceUserId
      && isWebSocketBotPlatform(socket.platform)) {
      const targetId = createBotDeliveryTargetId(socket.botServiceUserId, socket.platform);
      await this.botDeliveryRouter.unregister(targetId, socket);
      this.loggerService.info('[BotDelivery] Receiver disconnected', { platform: socket.platform });
      return;
    }

    if (socket.sessionId && socket.userId) {
      const released = await this.localAgentToolService.removeWebSocketConnection(
        socket.sessionId,
        socket,
      );
      if (released) {
        await this.connectedDeviceAppService.markConnectionDisconnected(
          socket.sessionId,
          socket.ownerGeneration ?? 0,
        );
      }
    }

    await this.webSocketMediator.closeConnection(socket.connectionId, socket.platform);

    socket.close();
  }

  public async handleMessageReceived(
    message: WebSocketMessage,
    socket: SocketWrapper
  ): Promise<void> {
    try {
      this.loggerService.debug(`Typeof websocket message: ${typeof message}`);

      if (socket.route === 'session') {
        await this.userSessionWebSocketController.handleMessageReceived(message, socket);
        return;
      }

      await this.webSocketMediator.receiveMessageFromClient(message, socket);
    } catch (error) {
      const errorMessage = error instanceof Error
        ? error.message
        : 'Unknown websocket handling error';

      this.loggerService.error(`Error handling received websocket message: ${errorMessage}`);
      socket.send(JSON.stringify({
        type: 'error',
        data: `Error handling received websocket message: ${errorMessage}`,
      }));
    }
  }
}
