import { MessageHandlerContext } from "./HandlerContext.js";

/**
 * Interface for message handlers.
 * @template T - The type of the context object that the handler can handle.
 */
export interface MessageHandler<T extends MessageHandlerContext> {
  /**
   * Determines if the handler can handle the given context.
   * @param context - The context object to check.
   * @returns A boolean indicating if the handler can handle the context.
   */
  canHandle(context: T): boolean;

  /**
   * Handles the given context.
   * @param context - The context object to handle.
   * @returns A promise that resolves when the handling is complete.
   */
  handle(context: T): Promise<any>;
}