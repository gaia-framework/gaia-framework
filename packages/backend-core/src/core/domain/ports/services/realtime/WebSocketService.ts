/**
 * Interface representing a WebSocket service.
 */
export interface WebSocketService {
  sendMessage(connectionId: string, message: any): void;
}
