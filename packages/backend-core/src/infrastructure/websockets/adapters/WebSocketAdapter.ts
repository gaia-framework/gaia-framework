import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { WebSocketMessage } from "../types/types.js";

/**
 * Interface representing a WebSocket adapter.
 * This adapter provides methods to setup, disconnect, and handle WebSocket connections.
 *
 * @interface WebSocketAdapter
 */
export interface WebSocketAdapter {
  setup(): void;
  disconnect(): void | Promise<void>;
  onConnection(callback: (socket: SocketWrapper) => void | Promise<void>): void;
  onMessage(callback: (message: WebSocketMessage, socket: SocketWrapper) => void | Promise<void>): void;
  onClose(callback: (socket: SocketWrapper) => void | Promise<void>): void;
}
