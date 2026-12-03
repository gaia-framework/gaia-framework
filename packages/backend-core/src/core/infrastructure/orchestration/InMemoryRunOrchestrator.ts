import { inject, injectable } from "inversify";
import { randomUUID } from "node:crypto";
import CoreTypes from "../di/types.js";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import { RunEngine, StartRunInput } from "../../domain/services/runs/RunEngine.js";
import { DispatchRunOptions } from "../../domain/services/runs/RunOrchestrator.js";
import {
  DispatchRunResult,
  RunOrchestrator,
} from "../../domain/services/runs/RunOrchestrator.js";
import { RunProcessingLeaseService } from "../../domain/services/runs/RunProcessingLeaseService.js";
import { executeWithRunProcessingLease } from "./leases/executeWithRunProcessingLease.js";
import { classifyAIExecutionFailure } from "../../domain/errors/AIExecutionFailure.js";

@injectable()
export class InMemoryRunOrchestrator implements RunOrchestrator {
  private readonly ownerId = `in-memory-orchestrator:${randomUUID()}`;

  constructor(
    @inject(CoreTypes.RunEngine)
    private readonly runEngine: RunEngine,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.RunProcessingLeaseService)
    private readonly runProcessingLeaseService: RunProcessingLeaseService,
  ) {}

  async dispatchRun(
    input: StartRunInput,
    options?: DispatchRunOptions,
  ): Promise<DispatchRunResult> {
    const startedAt = Date.now();
    const timings: Record<string, number> = {};

    this.loggerService.info("[InMemoryRunOrchestrator] Dispatching run in-process", {
      runId: input.runId,
      conversationId: input.conversationId,
      dispatchClass: options?.dispatchClass ?? null,
    });

    const executionStartedAt = Date.now();
    void executeWithRunProcessingLease({
      runId: input.runId,
      ownerId: `${this.ownerId}:${randomUUID()}`,
      loggerService: this.loggerService,
      runProcessingLeaseService: this.runProcessingLeaseService,
      source: "InMemoryRunOrchestrator",
      work: async (executionControl) => {
        const startRunStartedAt = Date.now();
        await this.runEngine.startRun({
          ...input,
          executionControl,
        });
        this.loggerService.info("[InMemoryRunOrchestrator] startRun timing", {
          runId: input.runId,
          conversationId: input.conversationId,
          dispatchClass: options?.dispatchClass ?? null,
          durationMs: Date.now() - startRunStartedAt,
        });
      },
    }).then((leaseAcquired) => {
      this.loggerService.info("[InMemoryRunOrchestrator] background execution timing", {
        runId: input.runId,
        conversationId: input.conversationId,
        dispatchClass: options?.dispatchClass ?? null,
        leaseAcquired,
        durationMs: Date.now() - executionStartedAt,
      });
    }).catch((error: unknown) => {
      const failure = classifyAIExecutionFailure(error);
      this.loggerService.error("[InMemoryRunOrchestrator] Run execution failed", {
        runId: input.runId,
        code: failure.code,
        category: failure.category,
      });
    });

    timings.scheduleBackgroundExecution = Date.now() - startedAt;

    this.loggerService.info("[InMemoryRunOrchestrator] dispatchRun timing", {
      runId: input.runId,
      conversationId: input.conversationId,
      dispatchClass: options?.dispatchClass ?? null,
      timings,
      durationMs: Date.now() - startedAt,
    });

    return {};
  }
}
