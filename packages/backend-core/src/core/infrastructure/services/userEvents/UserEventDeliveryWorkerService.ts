import { inject, injectable, optional } from "inversify";
import type { UserEventStore } from "../../../domain/ports/repositories/users/UserEventStore.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { UserEventBus } from "../../../domain/services/user-events/UserEventBus.js";
import CoreTypes from "../../di/types.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";

@injectable()
export class UserEventDeliveryWorkerService {
  constructor(
    @inject(CoreTypes.UserEventStore)
    private readonly userEventStore: UserEventStore,
    @inject(CoreTypes.UserEventBus)
    private readonly userEventBus: UserEventBus,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.MetricsService) @optional()
    private readonly metricsService?: MetricsService,
  ) {}

  async runCycle(
    ownerId: string,
    batchSize: number,
    leaseDurationMs = 30_000,
  ): Promise<number> {
    const claim = await this.userEventStore.claimPending({
      ownerId,
      limit: batchSize,
      now: new Date(),
      leaseDurationMs,
    });
    const deliveredIds: string[] = [];
    this.metricsService?.incrementCounter(
      "user_event_delivery_claims_total",
      claim.events.length,
    );
    const heartbeat = startLeaseHeartbeat({
      targetIds: claim.events.map(event => event.id),
      leaseDurationMs,
      renew: (eventIds, leaseExpiresAt) =>
        this.userEventStore.renewDeliveryLease(
          eventIds,
          claim.leaseToken,
          leaseExpiresAt,
        ),
      lostError: "user_event_delivery_lease_lost",
      renewalError: "user_event_delivery_lease_renewal_failed",
    });

    try {
      for (const event of claim.events) {
        await heartbeat.assertOwned();
        try {
          await this.userEventBus.publish(event);
        } catch (error) {
          this.metricsService?.incrementCounter(
            "user_event_delivery_retries_total",
          );
          await heartbeat.assertOwned();
          const deferred = await this.userEventStore.deferDelivery({
            eventIds: [event.id],
            leaseToken: claim.leaseToken,
            nextAttemptAt: new Date(Date.now() + 1_000),
            sanitizedError: error instanceof Error ? error.name : "UnknownError",
          });
          if (deferred !== 1) {
            throw new Error("user_event_delivery_lease_lost", { cause: error });
          }
          heartbeat.release(event.id);
          continue;
        }

        await heartbeat.assertOwned();
        const completed = await this.userEventStore.completeDelivery(
          [event.id],
          claim.leaseToken,
          new Date(),
        );
        if (completed !== 1) {
          throw new Error("user_event_delivery_lease_lost");
        }
        heartbeat.release(event.id);
        deliveredIds.push(event.id);
      }
    } finally {
      await heartbeat.stop();
    }

    if (claim.events.length > 0) {
      this.loggerService.debug("[UserEventDeliveryWorker] Delivered pending user events", {
        deliveredCount: deliveredIds.length,
        claimedCount: claim.events.length,
        lastSequence: claim.events.at(-1)?.sequence ?? null,
      });
    }

    return deliveredIds.length;
  }
}
