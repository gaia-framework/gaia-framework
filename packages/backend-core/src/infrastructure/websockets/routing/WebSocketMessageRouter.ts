import { injectable, inject, optional } from "inversify";
import { WebSocketVoiceHandler } from '../handlers/api/WebSocketVoiceHandler.js';
import { WebSocketHandlerContext } from "../base/contexts/WebsocketHandlerContext.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { RootTypes } from "../../di/types.js";
import { EmitterMessageHandler } from "../base/handlers/EmitterMessageHandler.js";
import { MessageHandler } from "../base/handlers/MessageHandler.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";
import { WebSocketBotDeliveryResponseHandler } from '../handlers/bot/WebSocketBotDeliveryResponseHandler.js';

@injectable()
export class WebSocketMessageRouter {
  constructor(
    @inject(RootTypes.WebsocketRealtimeHandler) private readonly realtimeHandler: EmitterMessageHandler<WebSocketHandlerContext>,
    @inject(RootTypes.WebSocketLocalAgentHandler) private readonly localAgentHandler: EmitterMessageHandler<WebSocketHandlerContext>,
    @inject(RootTypes.WebSocketRunnerAgentResponseHandler) private readonly runnerAgentResponseHandler: EmitterMessageHandler<WebSocketHandlerContext>,
    @inject(RootTypes.WebSocketBotDeliveryResponseHandler)
    private readonly botDeliveryResponseHandler: WebSocketBotDeliveryResponseHandler,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(RootTypes.WebSocketVoiceHandler) @optional() private readonly voiceHandler?: WebSocketVoiceHandler,
  ) {}

  private getHandlers(): MessageHandler<WebSocketHandlerContext>[] {
    return [
      this.realtimeHandler,
      this.localAgentHandler,
      this.runnerAgentResponseHandler,
      this.botDeliveryResponseHandler,
      ...(this.voiceHandler ? [this.voiceHandler] : []),
    ];
  }

  public async routeMessage(context: WebSocketHandlerContext): Promise<any> {
    this.loggerService.debug(`Routing websocket from route: ${context.socket.route}`);

    for (const handler of this.getHandlers()) {
      if (handler.canHandle(context)) {
        return await handler.handle(context);
      }
    }

    this.loggerService.error(`No handler found for route: ${context.socket.route}.`);
  }
}
