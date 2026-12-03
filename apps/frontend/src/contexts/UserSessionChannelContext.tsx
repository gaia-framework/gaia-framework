import { createContext } from 'react';

export type SessionChannelConnectionState = 'closed' | 'connecting' | 'open';

export interface SessionChannelMessage {
  type?: string;
  payload?: unknown;
  [key: string]: unknown;
}

export interface UserSessionChannelContextValue {
  connectionState: SessionChannelConnectionState;
  connectionGeneration: number;
  sendMessage: (message: Record<string, unknown>) => boolean;
  subscribe: (listener: (message: SessionChannelMessage) => void | Promise<void>) => () => void;
}

export const UserSessionChannelContext = createContext<UserSessionChannelContextValue | null>(null);