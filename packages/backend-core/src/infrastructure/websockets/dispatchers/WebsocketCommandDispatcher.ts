import { inject, injectable, multiInject } from "inversify";
import { WebsocketCommand } from "../base/commands/WebsocketCommand.js";
import { WebsocketEmitterCommand } from "../base/commands/WebsocketEmitterCommand.js";
import { WebSocketHandlerContext } from "../base/contexts/WebsocketHandlerContext.js";
import CoreTypes from "../../../core/infrastructure/di/types.js";
import { RootTypes } from "../../di/types.js";
import { CommandDispatcher } from "../base/commands/CommandDispatcher.js";
import { LoggerService } from "../../../core/domain/ports/services/LoggerService.js";

export type WebSocketCommandOption = WebsocketCommand | WebsocketEmitterCommand;

@injectable()
export class WebsocketCommandDispatcher implements CommandDispatcher<WebSocketCommandOption, WebSocketHandlerContext> {
  private readonly commandRegistry: Map<string, WebSocketCommandOption>;

  constructor(
    @multiInject(RootTypes.WebsocketCommandOption) commands: WebSocketCommandOption[],
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
  ) {
    this.commandRegistry = new Map(
      commands.map(cmd => [cmd.prefix, cmd])
    );
  }

  public getCommand(prefix: string): WebSocketCommandOption | undefined {
    return this.commandRegistry.get(prefix);
  }

  public hasCommand(prefix: string): boolean {
    return this.commandRegistry.has(prefix);
  }

  async execute(
    prefix: string,
    context: WebSocketHandlerContext,
    callback?: (data: any) => void
  ) {
    this.loggerService.debug(`Getting websocket command for prefix: ${prefix}`);

    const command = this.getCommand(prefix);
    if (!command) return;

    return await command.execute(context, callback);
  }
}