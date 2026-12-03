import type { UserEvent, UserEventFamily } from "../../../models/events/UserEvent.js";
import type { UserEventDispatchRequest } from "../../../services/user-events/UserEventDispatcher.js";

export interface ListUserEventsAfterOptions {
  limit?: number;
}

export interface ListPendingUserEventsOptions {
  limit?: number;
}

export interface UserEventDeliveryClaim {
  leaseToken: string;
  events: UserEvent[];
}

export interface UserEventStore {
  append(event: UserEventDispatchRequest): Promise<UserEvent>;
  getLatestSequence(userId: string, family: UserEventFamily): Promise<number>;
  listAfter(userId: string, afterSequence: number, options?: ListUserEventsAfterOptions): Promise<UserEvent[]>;
  listPending(options?: ListPendingUserEventsOptions): Promise<UserEvent[]>;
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
