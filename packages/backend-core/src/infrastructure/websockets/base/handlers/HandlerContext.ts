/**
 * Interface for the context object passed to handlers.
 */
export interface MessageHandlerContext {
  /**
   * The message object passed to the handler.
   */
  message: any;
  userId?: string;
  /**
   * Additional properties that can be added to the context object.
   */
  [key: string]: any;
}
