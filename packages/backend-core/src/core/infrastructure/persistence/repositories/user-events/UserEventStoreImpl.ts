import { inject, injectable } from "inversify";
import type {
  ListPendingUserEventsOptions,
  ListUserEventsAfterOptions,
  UserEventStore,
} from "../../../../domain/ports/repositories/users/UserEventStore.js";
import type { UserEvent, UserEventFamily } from "../../../../domain/models/events/UserEvent.js";
import type { UserEventDispatchRequest } from "../../../../domain/services/user-events/UserEventDispatcher.js";
import type { UserEventStoreDao } from "../../dao/UserEventStoreDao.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class UserEventStoreImpl implements UserEventStore {
  constructor(
    @inject(CoreTypes.UserEventStoreDao)
    private readonly userEventStoreDao: UserEventStoreDao,
  ) {}

  append(event: UserEventDispatchRequest): Promise<UserEvent> {
    return this.userEventStoreDao.append(event);
  }

  getLatestSequence(userId: string, family: UserEventFamily): Promise<number> {
    return this.userEventStoreDao.getLatestSequence(userId, family);
  }

  listAfter(userId: string, afterSequence: number, options?: ListUserEventsAfterOptions): Promise<UserEvent[]> {
    return this.userEventStoreDao.listAfter(userId, afterSequence, options?.limit ?? 250);
  }

  listPending(options?: ListPendingUserEventsOptions): Promise<UserEvent[]> {
    return this.userEventStoreDao.listPending(options?.limit ?? 250);
  }

  markDelivered(eventIds: string[]): Promise<void> {
    return this.userEventStoreDao.markDelivered(eventIds);
  }

  claimPending(options: Parameters<UserEventStoreDao["claimPending"]>[0]) {
    return this.userEventStoreDao.claimPending(options);
  }

  claimById(options: Parameters<UserEventStoreDao["claimById"]>[0]) {
    return this.userEventStoreDao.claimById(options);
  }

  renewDeliveryLease(
    eventIds: string[],
    leaseToken: string,
    leaseExpiresAt: Date,
  ): Promise<number> {
    return this.userEventStoreDao.renewDeliveryLease(
      eventIds,
      leaseToken,
      leaseExpiresAt,
    );
  }

  completeDelivery(
    eventIds: string[],
    leaseToken: string,
    deliveredAt: Date,
  ): Promise<number> {
    return this.userEventStoreDao.completeDelivery(
      eventIds,
      leaseToken,
      deliveredAt,
    );
  }

  deferDelivery(options: Parameters<UserEventStoreDao["deferDelivery"]>[0]) {
    return this.userEventStoreDao.deferDelivery(options);
  }
}
