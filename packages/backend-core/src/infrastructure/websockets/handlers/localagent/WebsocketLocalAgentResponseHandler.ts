import { inject, injectable } from "inversify";
import { WebsocketCommandDispatcher } from "../../dispatchers/WebsocketCommandDispatcher.js";
import { WebSocketHandlerContext } from "../../base/contexts/WebsocketHandlerContext.js";
import { RootTypes } from "../../../di/types.js";
import { MessageHandler } from "../../base/handlers/MessageHandler.js";

@injectable()
export class WebsocketLocalAgentResponseHandler implements MessageHandler<WebSocketHandlerContext> {
  constructor(
    @inject(RootTypes.WebsocketCommandManager) private readonly commandManager: WebsocketCommandDispatcher,
  ) {}

  canHandle(context: WebSocketHandlerContext): boolean {
    return Boolean(context.message.data?.id);
  }

  async handle(context: WebSocketHandlerContext) {
    await this.commandManager.execute('agentResponse', context);
  }
}
