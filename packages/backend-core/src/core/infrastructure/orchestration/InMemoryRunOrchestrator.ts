import { inject, injectable } from "inversify";
import { randomUUID } from "node:crypto";
import CoreTypes from "../di/types.js";
import { LoggerService } from "../../domain/ports/services/LoggerService.js";
import { RunEngine, StartRunInput } from "../../domain/services/runs/RunEngine.js";
import type { DispatchRunOptions, DispatchRunResult, RunOrchestrator } from "../../domain/services/runs/RunOrchestrator.js";
import { RunProcessingLeaseService } from "../../domain/services/runs/RunProcessingLeaseService.js";
import { executeWithRunProcessingLease } from "./leases/executeWithRunProcessingLease.js";
import { classifyAIExecutionFailure } from "../../domain/errors/AIExecutionFailure.js";

@injectable()
export class InMemoryRunOrchestrator implements RunOrchestrator {
  private readonly ownerId = `in-memory-orchestrator:${randomUUID()}`;
  private readonly handoffs = new Map<string, Promise<void>>();
  private readonly decisions = new Map<string, Promise<void>>();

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
    const approvalRequestId = options?.approvalRequestId;
    const handoff = this.reserveHandoff(input.runId, approvalRequestId);
    if (!handoff) return {};

    const execute = () => executeWithRunProcessingLease({
      runId: input.runId,
      ownerId: `${this.ownerId}:${randomUUID()}`,
      loggerService: this.loggerService,
      runProcessingLeaseService: this.runProcessingLeaseService,
      source: "InMemoryRunOrchestrator",
      work: async (executionControl) => {
        handoff.acquired(executionControl.abortSignal);
        const startRunStartedAt = Date.now();
        await this.runEngine.startRun({
          ...input,
          executionControl: approvalRequestId ? { ...executionControl, approvalRequestId } : executionControl,
        });
        this.loggerService.info("[InMemoryRunOrchestrator] startRun timing", {
          runId: input.runId,
          conversationId: input.conversationId,
          dispatchClass: options?.dispatchClass ?? null,
          durationMs: Date.now() - startRunStartedAt,
        });
      },
    });

    void (handoff.previous ? handoff.previous.then(execute) : execute()).then((leaseAcquired) => {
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
    }).finally(handoff.finish);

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

  private reserveHandoff(runId: string, approvalRequestId?: string) {
    const key = approvalRequestId && `${runId}:${approvalRequestId}`;
    if (key && this.decisions.has(key)) return;

    const previous = key ? this.handoffs.get(runId) : undefined;
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const finish = () => {
      if (this.handoffs.get(runId) === ready) this.handoffs.delete(runId);
      if (key && this.decisions.get(key) === ready) this.decisions.delete(key);
      release();
    };

    // Chain distinct decisions and coalesce repeats while waiting or executing.
    if (key) {
      this.decisions.set(key, ready);
      this.handoffs.set(runId, ready);
    }

    const acquired = (signal?: AbortSignal) => {
      // A competing ordinary delivery must acquire the lease before taking this slot.
      if (!key) this.handoffs.set(runId, ready);
      // A lost owner can be stuck in non-abortable work. Wake the successor so
      // it can try for its own lease, even if the predecessor never returns.
      signal?.addEventListener("abort", finish, { once: true });
    };

    return { previous, acquired, finish };
  }
}
