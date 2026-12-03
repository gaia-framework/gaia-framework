import { createContext } from 'react';
import type { UserEvent } from '../services/UserService';
import type { UserEventFamily } from '@gaia-framework/browser-sdk';

export interface UserEventDeliveryMetadata {
  replayed: boolean;
}

export interface UserEventsContextValue {
  subscribe: (listener: (event: UserEvent, metadata: UserEventDeliveryMetadata) => void | Promise<void>) => () => void;
  setHydrationCursor: (family: UserEventFamily, sequence: number) => void;
}

export const UserEventsContext = createContext<UserEventsContextValue | null>(null);