import { WebSocketHandlerContext } from "../contexts/WebsocketHandlerContext.js";
import { Command } from "./Command.js";

/**
 * Represents a command that can be executed over a WebSocket connection.
 */
export interface WebsocketCommand extends Command<WebSocketHandlerContext> {
  prefix: string;
  /**
   * Executes the command and sends data to the WebSocket connection.
   * @param context The WebSocket context.
   * @returns A Promise that resolves when the data is sent.
   */
  execute(context: WebSocketHandlerContext): Promise<any>;
}