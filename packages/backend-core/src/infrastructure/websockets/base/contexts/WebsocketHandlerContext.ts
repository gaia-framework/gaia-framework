import { SocketWrapper } from "../../../../shared/types/SocketWrapper.js";
import { IncomingSocketMessage, OutgoingSocketMessage } from "../../types/types.js";
import { MessageHandlerContext } from "../handlers/HandlerContext.js";

/**
 * The type of message that can be sent over a WebSocket connection.
 * 
 * @typedef {'audio' | 'text' | 'json'} WebsocketMessageType
 */
export type WebsocketMessageType = 'audio' | 'text' | 'json';

/**
 * Represents the context of a WebSocket event handler.
 */
export interface WebSocketHandlerContext extends MessageHandlerContext {
  /**
   * The message associated with the WebSocket event.
   */
  message: IncomingSocketMessage | OutgoingSocketMessage;

  /**
   * The WebSocket wrapper object.
   */
  socket: SocketWrapper;

  /**
   * The type of WebSocket message.
   */
  messageType: WebsocketMessageType;
  
  /**
   * The unique identifier of the connection for this request.
   */
  connectionId: string;

  /**
   * The unique identifier of the conversation for this request.
   */
  conversationId?: string;
}