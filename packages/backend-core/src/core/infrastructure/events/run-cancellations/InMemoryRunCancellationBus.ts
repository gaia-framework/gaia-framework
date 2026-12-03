import { inject, injectable } from "inversify";
import { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import {
  RunCancellationBus,
  RunCancellationListener,
} from "../../../domain/services/runs/RunCancellationBus.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class InMemoryRunCancellationBus implements RunCancellationBus {
  private readonly listeners = new Map<string, Set<RunCancellationListener>>();

  constructor(
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async publish(runId: string): Promise<void> {
    const listeners = this.listeners.get(runId);
    const listenerCount = listeners?.size || 0;

    this.loggerService.debug("[InMemoryRunCancellationBus] Publishing cancellation", {
      runId,
      listenerCount,
    });

    if (!listeners || listeners.size === 0) {
      return;
    }

    for (const listener of listeners) {
      try {
        listener();
      } catch (error: any) {
        this.loggerService.error("[InMemoryRunCancellationBus] Cancellation listener failed", {
          runId,
          error: error?.message || String(error),
        });
      }
    }
  }

  async subscribe(
    runId: string,
    listener: RunCancellationListener,
  ): Promise<() => void> {
    let listeners = this.listeners.get(runId);

    if (!listeners) {
      listeners = new Set<RunCancellationListener>();
      this.listeners.set(runId, listeners);
    }

    listeners.add(listener);

    this.loggerService.debug("[InMemoryRunCancellationBus] Listener subscribed", {
      runId,
      listenerCount: listeners.size,
    });

    return () => {
      const current = this.listeners.get(runId);
      if (!current) {
        return;
      }

      current.delete(listener);

      this.loggerService.debug("[InMemoryRunCancellationBus] Listener unsubscribed", {
        runId,
        listenerCount: current.size,
      });

      if (current.size === 0) {
        this.listeners.delete(runId);
      }
    };
  }
  async stop(): Promise<void> {
    this.listeners.clear();
  }
}
