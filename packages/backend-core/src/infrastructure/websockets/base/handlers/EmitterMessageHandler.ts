import EventEmitter from "node:events";
import { injectable } from "inversify";
import { MessageHandlerContext } from "./HandlerContext.js";
import { MessageHandler } from "./MessageHandler.js";

/**
 * Abstract class for handling messages using an EventEmitter.
 * @template T - The type of the context object.
 */
@injectable()
export abstract class EmitterMessageHandler<T extends MessageHandlerContext> implements MessageHandler<T> {
  public emitter: EventEmitter;

  constructor() {
    this.emitter = new EventEmitter();
  }

  /**
   * Determines whether this handler can handle the given context.
   * @param context - The context object.
   * @returns A boolean indicating whether this handler can handle the given context.
   */
  abstract canHandle(context: T): boolean;

  /**
   * Handles the given context.
   * @param context - The context object.
   * @returns A Promise that resolves when the handling is complete.
   */
  abstract handle(context: T): Promise<any>;
}