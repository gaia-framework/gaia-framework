import { inject, injectable } from "inversify";
import type { UserEvent } from "../../../domain/models/events/UserEvent.js";
import type { UserEventBus } from "../../../domain/services/user-events/UserEventBus.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type {
  UserEventDispatcher,
  UserEventDispatchOptions,
  UserEventDispatchRequest,
  UserEventDispatcherMode,
} from "../../../domain/services/user-events/UserEventDispatcher.js";
import type { UserEventSequenceGenerator } from "../../../domain/services/user-events/UserEventSequenceGenerator.js";
import CoreTypes from "../../di/types.js";

@injectable()
export class DirectUserEventDispatcher implements UserEventDispatcher {
  constructor(
    @inject(CoreTypes.UserEventBus)
    private readonly userEventBus: UserEventBus,
    @inject(CoreTypes.UserEventSequenceGenerator)
    private readonly userEventSequenceGenerator: UserEventSequenceGenerator,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  getDispatchMode(): UserEventDispatcherMode {
    return "direct";
  }

  async dispatch(event: UserEventDispatchRequest, options?: UserEventDispatchOptions): Promise<UserEvent> {
    const publishedEvent: UserEvent = {
      ...event,
      sequence: await this.userEventSequenceGenerator.next(event.userId),
      occurredAt: event.occurredAt ?? event.createdAt,
    };

    if (options?.awaitDelivery === false) {
      this.loggerService.debug("[DirectUserEventDispatcher] Ignoring awaitDelivery=false because direct dispatch has no durable replay path", {
        eventId: publishedEvent.id,
        userId: publishedEvent.userId,
        sequence: publishedEvent.sequence,
      });
    }

    await this.userEventBus.publish(publishedEvent);
    return publishedEvent;
  }
}