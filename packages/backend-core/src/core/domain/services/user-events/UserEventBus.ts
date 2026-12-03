import { UserEvent } from "../../models/events/UserEvent.js";

export type UserEventListener = (event: UserEvent) => void;

export interface UserEventBus {
  publish(event: UserEvent): Promise<void>;
  subscribe(userId: string, listener: UserEventListener): Promise<() => void>;
  stop?(): Promise<void>;
}
