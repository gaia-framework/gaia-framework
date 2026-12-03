import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { WebSocketAdapter } from "../adapters/WebSocketAdapter.js";

/**
 * Interface representing a WebSocket controller.
 */
export interface WebSocketController {
  /**
   * Sets the WebSocket adapter.
   * 
   * @param adapter - The WebSocket adapter to be set.
   */
  setAdapter(adapter: WebSocketAdapter): void;

  /**
   * Handles a new WebSocket connection.
   * 
   * @param socket - The socket wrapper representing the connection.
   * @returns A promise that resolves when the connection handling is complete.
   */
  handleConnection(socket: SocketWrapper): Promise<void>;

  /**
   * Handles the closing of a WebSocket connection.
   * 
   * @param socket - The socket wrapper representing the connection.
   */
  handleClose(socket: SocketWrapper): void | Promise<void>;
}
