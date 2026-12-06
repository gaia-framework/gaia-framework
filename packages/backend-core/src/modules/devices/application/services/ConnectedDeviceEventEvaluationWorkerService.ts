import { inject, injectable, optional } from "inversify";
import { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import { ConnectedDeviceRepository } from "../../domain/ports/repositories/ConnectedDeviceRepository.js";
import { DeviceTypes } from "../../infrastructure/di/types.js";
import { ConnectedDeviceEventWatcherService } from "./ConnectedDeviceEventWatcherService.js";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";

import { watcherEventIntakeType, type WatcherEventIntake } from "./WatcherEventIntake.js";

const MAX_RETRY_DELAY_MS = 60_000;

type EventEvaluationClaim = Awaited<ReturnType<ConnectedDeviceRepository["claimEventEvaluations"]>>;
type EventEvaluationClaimItem = EventEvaluationClaim["items"][number];
type EventEvaluationLeaseHeartbeat = ReturnType<typeof startLeaseHeartbeat>;

@injectable()
export class ConnectedDeviceEventEvaluationWorkerService {
  constructor(
    @inject(DeviceTypes.ConnectedDeviceRepository)
    private readonly repository: ConnectedDeviceRepository,
    @inject(DeviceTypes.ConnectedDeviceEventWatcherService)
    private readonly watcherService: ConnectedDeviceEventWatcherService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) @optional()
    private readonly metricsService?: MetricsService,
    @inject(watcherEventIntakeType) @optional()
    private readonly watcherIntake?: WatcherEventIntake,
  ) {}

  async runCycle(
    ownerId: string,
    batchSize: number,
    leaseDurationMs: number,
    abortSignal?: AbortSignal,
  ): Promise<number> {
    const claim = await this.repository.claimEventEvaluations({
      ownerId,
      limit: batchSize,
      now: new Date(),
      leaseDurationMs,
    });
    return this.processClaim(claim, leaseDurationMs, abortSignal);
  }

  async processEvent(
    eventId: string,
    ownerId: string,
    leaseDurationMs: number,
    abortSignal?: AbortSignal,
  ): Promise<boolean> {
    const claim = await this.repository.claimEventEvaluationById({
      eventId,
      ownerId,
      now: new Date(),
      leaseDurationMs,
    });
    return (await this.processClaim(
      claim,
      leaseDurationMs,
      abortSignal,
    )) > 0;
  }

  private async processClaim(
    claim: EventEvaluationClaim,
    leaseDurationMs: number,
    abortSignal?: AbortSignal,
  ): Promise<number> {
    let completed = 0;
    this.metricsService?.incrementCounter(
      "connected_device_event_evaluation_claims_total",
      claim.items.length,
    );
    const heartbeat = startLeaseHeartbeat({
      targetIds: claim.items.map(item => item.event.id),
      leaseDurationMs,
      renew: (eventIds, leaseExpiresAt) =>
        this.repository.renewEventEvaluationLease(
          eventIds,
          claim.leaseToken,
          leaseExpiresAt,
        ),
      lostError: "connected_device_event_evaluation_lease_lost",
      renewalError: "connected_device_event_evaluation_lease_renewal_failed",
    });
    const evaluationSignal = abortSignal
      ? AbortSignal.any([heartbeat.signal, abortSignal])
      : heartbeat.signal;

    try {
      for (const item of claim.items) {
        if (await this.processClaimItem(item, claim.leaseToken, heartbeat, evaluationSignal, abortSignal)) {
          completed += 1;
        }
      }
    } finally {
      await heartbeat.stop();
    }
    return completed;
  }

  private async processClaimItem(
    item: EventEvaluationClaimItem,
    leaseToken: string,
    heartbeat: EventEvaluationLeaseHeartbeat,
    evaluationSignal: AbortSignal,
    abortSignal?: AbortSignal,
  ): Promise<boolean> {
    evaluationSignal.throwIfAborted();
    await heartbeat.assertOwned();
    const evaluationError = await this.evaluateClaimedEvent(item, evaluationSignal);
    if (abortSignal?.aborted) {
      throw abortSignal.reason ?? new Error("connected_device_event_evaluation_aborted");
    }
    await heartbeat.assertOwned();
    if (evaluationError) {
      await this.deferClaimedEvent(item, leaseToken, evaluationError);
      heartbeat.release(item.event.id);
      return false;
    }
    const completedCount = await this.repository.completeEventEvaluations(
      [item.event.id],
      leaseToken,
      new Date(),
    );
    if (completedCount !== 1) throw new Error("connected_device_event_evaluation_lease_lost");
    heartbeat.release(item.event.id);
    return true;
  }

  private async evaluateClaimedEvent(
    item: EventEvaluationClaimItem,
    evaluationSignal: AbortSignal,
  ): Promise<unknown> {
    try {
      await this.watcherIntake?.ingestEvent(item.event, evaluationSignal);
      if (item.event.expiresAt && item.event.expiresAt <= new Date()) {
        this.metricsService?.incrementCounter("connected_device_event_evaluation_expired_total");
      } else {
        await this.watcherService.evaluateEvent(item.event, evaluationSignal);
      }
      return undefined;
    } catch (error) {
      return error;
    }
  }

  private async deferClaimedEvent(
    item: EventEvaluationClaimItem,
    leaseToken: string,
    evaluationError: unknown,
  ): Promise<void> {
    this.metricsService?.incrementCounter("connected_device_event_evaluation_retries_total");
    const retryDelayMs = Math.min(
      MAX_RETRY_DELAY_MS,
      1_000 * (2 ** Math.min(Math.max(item.attempts - 1, 0), 6)),
    );
    const deferred = await this.repository.deferEventEvaluation({
      eventId: item.event.id,
      leaseToken,
      nextAttemptAt: new Date(Date.now() + retryDelayMs),
      sanitizedError: this.sanitizeError(evaluationError),
    });
    if (deferred !== 1) throw new Error("connected_device_event_evaluation_lease_lost");
    this.loggerService.warn(
      "[ConnectedDeviceEventEvaluationWorker] Deferred event evaluation",
      { attempt: item.attempts, retryDelayMs },
    );
  }

  private sanitizeError(error: unknown): string {
    if (error instanceof Error) {
      return error.name || "connected_device_event_evaluation_failed";
    }
    return "connected_device_event_evaluation_failed";
  }
}
