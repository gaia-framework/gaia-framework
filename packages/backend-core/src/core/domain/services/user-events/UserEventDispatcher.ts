import type { UserEvent } from "../../models/events/UserEvent.js";

export type UserEventDispatchRequest = Omit<UserEvent, "sequence">;
export type UserEventDispatcherMode = "direct" | "durable";

export interface UserEventDispatchOptions {
  awaitDelivery?: boolean;
}

export interface UserEventDispatcher {
  getDispatchMode(): UserEventDispatcherMode;
  dispatch(event: UserEventDispatchRequest, options?: UserEventDispatchOptions): Promise<UserEvent>;
}