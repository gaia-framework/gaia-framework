import { inject, injectable } from "inversify";
import { UserEvent } from "../../../domain/models/events/UserEvent.js";
import {
  UserEventBus,
  UserEventListener,
} from "../../../domain/services/user-events/UserEventBus.js";
import CoreTypes from "../../di/types.js";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";

@injectable()
export class InMemoryUserEventBus implements UserEventBus {
  private readonly listeners = new Map<string, Set<UserEventListener>>();

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async publish(event: UserEvent): Promise<void> {
    const listeners = this.listeners.get(event.userId);
    if (!listeners || listeners.size === 0) {
      return;
    }

    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error: any) {
        this.loggerService.error("[InMemoryUserEventBus] Listener failed", {
          userId: event.userId,
          sequence: event.sequence,
          type: event.type,
          error: error?.message || String(error),
        });
      }
    }
  }

  async subscribe(
    userId: string,
    listener: UserEventListener,
  ): Promise<() => void> {
    let listeners = this.listeners.get(userId);

    if (!listeners) {
      listeners = new Set<UserEventListener>();
      this.listeners.set(userId, listeners);
    }

    listeners.add(listener);

    return () => {
      const current = this.listeners.get(userId);
      if (!current) {
        return;
      }

      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(userId);
      }
    };
  }
  async stop(): Promise<void> {
    this.listeners.clear();
  }
}
