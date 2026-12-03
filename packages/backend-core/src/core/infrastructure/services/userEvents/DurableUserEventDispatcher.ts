import { inject, injectable } from "inversify";
import type { UserEventStore } from "../../../domain/ports/repositories/users/UserEventStore.js";
import type { UserEvent } from "../../../domain/models/events/UserEvent.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { UserEventBus } from "../../../domain/services/user-events/UserEventBus.js";
import type {
  UserEventDispatcher,
  UserEventDispatchOptions,
  UserEventDispatchRequest,
  UserEventDispatcherMode,
} from "../../../domain/services/user-events/UserEventDispatcher.js";
import CoreTypes from "../../di/types.js";
import { randomUUID } from "node:crypto";
import { startLeaseHeartbeat } from "../../../../shared/runtime/leases/LeaseHeartbeat.js";
import type { ConfigService } from "@gaia-framework/config";

@injectable()
export class DurableUserEventDispatcher implements UserEventDispatcher {
  private readonly ownerId = `user-event-dispatcher:${process.pid}:${randomUUID()}`;

  constructor(
    @inject(CoreTypes.UserEventStore)
    private readonly userEventStore: UserEventStore,
    @inject(CoreTypes.UserEventBus)
    private readonly userEventBus: UserEventBus,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService)
    private readonly configService: ConfigService,
  ) {}

  getDispatchMode(): UserEventDispatcherMode {
    return "durable";
  }

  async dispatch(event: UserEventDispatchRequest, options?: UserEventDispatchOptions): Promise<UserEvent> {
    const storedEvent = await this.userEventStore.append(event);
    const awaitDelivery = options?.awaitDelivery ?? true;

    if (awaitDelivery) {
      await this.publishStoredEventBestEffort(storedEvent);
    } else {
      void this.publishStoredEventBestEffort(storedEvent);
    }

    return storedEvent;
  }

  private async publishStoredEventBestEffort(storedEvent: UserEvent): Promise<void> {
    try {
      await this.publishStoredEvent(storedEvent);
    } catch (error) {
      this.loggerService.warn("[DurableUserEventDispatcher] Failed to publish appended user event immediately; leaving it pending for worker replay", {
        eventId: storedEvent.id,
        sequence: storedEvent.sequence,
        reason: error instanceof Error ? error.name : "UnknownError",
      });
    }
  }

  private async publishStoredEvent(storedEvent: UserEvent): Promise<void> {
    const leaseDurationMs = this.configService.getOptionalNumber(
      "userEvents.claimLeaseDurationMs",
    ) ?? 30_000;
    const claim = await this.userEventStore.claimById({
      eventId: storedEvent.id,
      ownerId: this.ownerId,
      now: new Date(),
      leaseDurationMs,
    });
    if (claim.events.length === 0) {
      return;
    }
    const heartbeat = startLeaseHeartbeat({
      targetIds: [storedEvent.id],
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
    let failure: unknown;
    try {
      try {
        await this.userEventBus.publish(storedEvent);
      } catch (error) {
        failure = error;
      }

      try {
        await heartbeat.assertOwned();
        const updated = failure
          ? await this.userEventStore.deferDelivery({
              eventIds: [storedEvent.id],
              leaseToken: claim.leaseToken,
              nextAttemptAt: new Date(Date.now() + 1_000),
              sanitizedError: failure instanceof Error
                ? failure.name
                : "UnknownError",
            })
          : await this.userEventStore.completeDelivery(
              [storedEvent.id],
              claim.leaseToken,
              new Date(),
            );
        if (updated !== 1) {
          failure = new Error("user_event_delivery_lease_lost");
        } else {
          heartbeat.release(storedEvent.id);
        }
      } catch (leaseError) {
        failure ??= leaseError;
        // The lease expiry keeps the durable event recoverable.
      }
    } finally {
      await heartbeat.stop();
    }

    if (failure) {
      throw failure;
    }
  }
}
