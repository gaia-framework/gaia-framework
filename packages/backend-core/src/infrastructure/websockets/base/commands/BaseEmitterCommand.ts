import EventEmitter from "node:events";
import { injectable } from "inversify";
import { Command } from "./Command.js";

/**
 * Interface for objects that contain an EventEmitter instance.
 */
export interface Emitter {
  emitter: EventEmitter;
}

/**
 * Base class for commands that emit events.
 * @template TContext The type of the context object that the command requires.
 */
@injectable()
export abstract class BaseEmitterCommand<TContext> implements Command<TContext>, Emitter {
  public emitter: EventEmitter;

  constructor() {
    this.emitter = new EventEmitter()
  }

  /**
   * Executes the command with the given context object.
   * @param context The context object that the command requires.
   * @returns A Promise that resolves when the command has completed.
   */
  public abstract execute(context: TContext): Promise<any>;
}