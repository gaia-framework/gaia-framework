import { ActionHandler } from "./dispatcher.js";

export class ActionRegistry {
  private handlers: Record<string, ActionHandler> = {};

  register(action: string, handler: ActionHandler) { this.handlers[action] = handler; }

  get(action: string): ActionHandler | undefined { return this.handlers[action]; }

  async handle(action: string, payload: any, context: any) {
    if (!this.handlers[action]) throw new Error(`Unknown action: ${action}`);
    await this.handlers[action](payload, context);
  }
}