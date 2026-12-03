import type { UserEvent, UserEventFamily } from "../../../domain/models/events/UserEvent.js";
import type { UserEventDispatchRequest } from "../../../domain/services/user-events/UserEventDispatcher.js";
import type { UserEventDeliveryClaim } from "../../../domain/ports/repositories/users/UserEventStore.js";

export interface UserEventStoreDao {
  append(event: UserEventDispatchRequest): Promise<UserEvent>;
  getLatestSequence(userId: string, family: UserEventFamily): Promise<number>;
  listAfter(userId: string, afterSequence: number, limit: number): Promise<UserEvent[]>;
  listPending(limit: number): Promise<UserEvent[]>;
  markDelivered(eventIds: string[]): Promise<void>;
  claimPending(options: {
    ownerId: string;
    limit: number;
    now: Date;
    leaseDurationMs: number;
  }): Promise<UserEventDeliveryClaim>;
  claimById(options: {
    eventId: string;
    ownerId: string;
    now: Date;
    leaseDurationMs: number;
  }): Promise<UserEventDeliveryClaim>;
  renewDeliveryLease(
    eventIds: string[],
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<number>;
  completeDelivery(
    eventIds: string[],
    leaseToken: string,
    deliveredAt: Date,
  ): Promise<number>;
  deferDelivery(options: {
    eventIds: string[];
    leaseToken: string;
    nextAttemptAt: Date;
    sanitizedError: string;
  }): Promise<number>;
}
