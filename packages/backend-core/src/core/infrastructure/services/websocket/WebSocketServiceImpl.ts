import WebSocket from 'ws';
import { WebSocketService } from '../../../domain/ports/services/realtime/WebSocketService.js';
import { LoggerService } from '../../../../index.js';

/**
 * Service for managing WebSocket connections and sending messages.
 * 
 * @implements {WebSocketService}
 */
export class WebSocketServiceImpl implements WebSocketService {
  /**
   * Constructs a new instance of the WebsocketService.
   * 
   * @param getWebSocket - A function that takes a connection ID as a parameter and returns a WebSocket instance or undefined.
   */
  constructor(
    private readonly getWebSocket: (connectionId: string) => WebSocket | undefined,
    private readonly loggerService: LoggerService,
  ) {}

  /**
   * Sends a message to the WebSocket connection identified by the given connection ID.
   *
   * @param connectionId - The unique identifier for the WebSocket connection.
   * @param message - The message to be sent. It will be serialized to a JSON string.
   * 
   * @remarks
   * If the WebSocket connection is not found, a warning will be logged to the console.
   */
  sendMessage(connectionId: string, message: any): void {
    const ws = this.getWebSocket(connectionId);
    if (ws) {
      ws.send(JSON.stringify(message));
    } else {
      this.loggerService.warn(`WebSocket not found for connectionId: ${connectionId}`);
    }
  }
}