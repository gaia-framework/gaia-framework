import { inject, injectable } from "inversify";
import { WebsocketCommandDispatcher } from "../../dispatchers/WebsocketCommandDispatcher.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { RootTypes } from "../../../di/types.js";
import { EmitterMessageHandler } from "../../base/handlers/EmitterMessageHandler.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";

@injectable()
export class WebsocketRealtimeInputHandler extends EmitterMessageHandler<WebSocketHandlerContext> {
  constructor(
    @inject(RootTypes.WebsocketCommandManager) private readonly commandManager: WebsocketCommandDispatcher,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {
    super();
  }

  canHandle(context: WebSocketHandlerContext): boolean {
    this.loggerService.debug(`Checking if can handle realtime message: ${context.messageType}`);
    return context.socket.route === 'realtime' || context.socket.route === 'realtime/translations';
  }

  async handle(context: WebSocketHandlerContext) {
    const commandPrefix = context.socket.route === 'realtime/translations'
      ? 'realtime.translation'
      : 'realtime';

    return await this.commandManager.execute(commandPrefix, context);
  }
}