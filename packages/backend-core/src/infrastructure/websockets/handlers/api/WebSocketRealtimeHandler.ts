import { inject, injectable } from "inversify";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { RootTypes } from "../../../di/types.js";
import { EmitterMessageHandler } from "../../base/handlers/EmitterMessageHandler.js";
import { MessageHandler } from "../../base/handlers/MessageHandler.js";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";

@injectable()
export class WebSocketRealtimeHandler extends EmitterMessageHandler<WebSocketHandlerContext> {
  private readonly handlers: MessageHandler<WebSocketHandlerContext>[];
  
  constructor(
    @inject(RootTypes.WebsocketRealtimeInputHandler) realtimeInputHandler: EmitterMessageHandler<WebSocketHandlerContext>,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) {
    super();
    
    this.handlers = [realtimeInputHandler];
  }

  canHandle(context: WebSocketHandlerContext): boolean {
    return context.socket.route === 'realtime' || context.socket.route === 'realtime/translations';
  }

  async handle(context: WebSocketHandlerContext) {
    for (const handler of this.handlers) {
      if (handler.canHandle(context)) {
        return await handler.handle(context);
      }
    }

    this.loggerService.error(`No handler found for message: ${JSON.stringify(context.message)}`);
  }
}