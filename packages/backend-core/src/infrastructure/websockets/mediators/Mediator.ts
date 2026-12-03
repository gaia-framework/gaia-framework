import { SocketWrapper } from "../../../shared/types/SocketWrapper.js";
import { WebSocketConnectionContext } from "../base/contexts/WebSocketConnectionContext.js";
import { WebSocketMessage } from "../types/types.js";

/**
 * Interface representing a mediator that handles communication between different parts of the system.
 */
export interface Mediator {
  receiveMessageFromClient(
    message: WebSocketMessage,
    socket: SocketWrapper,
  ): Promise<void>;
  
  /**
   * Sends a message to the client.
   *
   * @param outputMessage - The message to be sent to the client.
   * @param context - The context in which the message is being sent. This can be either an `MessageHandlerContext`
   */
  sendMessageToClient(
    outputMessage: any,
    context: WebSocketConnectionContext,
    conversationId?: string,
    sourceConversationIdOverride?: string,
  ): Promise<void>;

  closeConnection(
    connectionId: string,
    platform?: string
  ): Promise<void>;

  storeSocketConnection(socket: SocketWrapper): Promise<void>;
  removeSocketConnection(connectionId: string): void;
}