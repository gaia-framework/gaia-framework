import { WebSocketHandlerContext } from "../contexts/WebsocketHandlerContext.js";
import { BaseEmitterCommand } from "./BaseEmitterCommand.js";

/**
 * Represents a command that emits data to a WebSocket connection.
 */
export interface WebsocketEmitterCommand extends BaseEmitterCommand<WebSocketHandlerContext> {
  prefix: string;
  /**
   * Executes the command and sends data to the WebSocket connection.
   * @param context The WebSocket context.
   * @param callback An optional callback function to be called after the data is sent.
   * @returns A Promise that resolves when the data is sent.
   */
  execute(context: WebSocketHandlerContext, callback?: (data: any) => void): Promise<any>;
}