import React, { useCallback, useEffect, useEffectEvent, useMemo, useRef } from 'react';
import type { UserEventFamily } from '@gaia-framework/browser-sdk';
import { useAuth, useUserSessionChannel } from '../hooks';
import type { UserEvent } from '../services/UserService';
import { UserEventsContext } from './UserEventsContext';
import type { UserEventDeliveryMetadata } from './UserEventsContext';
import logger from '../utils/logger';

type UserEventCursors = Partial<Record<UserEventFamily, number>>;

interface UserEventsProviderProps {
  children: React.ReactNode;
}

export const UserEventsProvider: React.FC<UserEventsProviderProps> = ({ children }) => {
  const { accessToken, useCookies } = useAuth();
  const { connectionGeneration, sendMessage, subscribe: subscribeSessionMessages } = useUserSessionChannel();
  const listenersRef = useRef(new Set<(event: UserEvent, metadata: UserEventDeliveryMetadata) => void | Promise<void>>());
  const liveCursorsRef = useRef<Record<UserEventFamily, number>>({
    conversation: 0,
    notification: 0,
    insight: 0,
  });
  const hydrationStateRef = useRef<{
    cursors: Record<UserEventFamily, number>;
    ready: Record<UserEventFamily, boolean>;
    subscribedOnce: boolean;
  }>({
    cursors: {
      conversation: 0,
      notification: 0,
      insight: 0,
    },
    ready: {
      conversation: false,
      notification: false,
      insight: true,
    },
    subscribedOnce: false,
  });
  const lastSubscribedGenerationRef = useRef<number | null>(null);

  const publishEvent = useEffectEvent(async (event: UserEvent, metadata: UserEventDeliveryMetadata) => {
    liveCursorsRef.current[event.family] = Math.max(liveCursorsRef.current[event.family], event.sequence);

    const listeners = Array.from(listenersRef.current);
    const results = await Promise.allSettled(
      listeners.map((listener) => Promise.resolve().then(() => listener(event, metadata))),
    );

    for (const result of results) {
      if (result.status === 'rejected') {
        logger.warn('[UserEventsProvider] User event listener failed', {
          eventId: event.id,
          eventType: event.type,
          family: event.family,
          reason: result.reason,
        });
      }
    }
  });

  const getEffectiveCursors = useCallback((): UserEventCursors => ({
    // The first Insights view hydrates from REST. Avoid replaying unrelated
    // events from the start of the account on every reconnect.
    insight: liveCursorsRef.current.insight || Math.min(
      hydrationStateRef.current.cursors.conversation,
      hydrationStateRef.current.cursors.notification,
    ),
    conversation: Math.max(
      hydrationStateRef.current.cursors.conversation,
      liveCursorsRef.current.conversation,
    ),
    notification: Math.max(
      hydrationStateRef.current.cursors.notification,
      liveCursorsRef.current.notification,
    ),
  }), []);

  const trySubscribe = useCallback(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    const hydrationState = hydrationStateRef.current;
    if (!hydrationState.subscribedOnce && (!hydrationState.ready.conversation || !hydrationState.ready.notification)) {
      return;
    }

    if (hydrationState.subscribedOnce && lastSubscribedGenerationRef.current === connectionGeneration) {
      return;
    }

    const cursors = getEffectiveCursors();
    hydrationState.subscribedOnce = true;
    lastSubscribedGenerationRef.current = connectionGeneration;

    sendMessage({
      type: 'user_events.subscribe',
      payload: {
        cursors,
      },
    });
  }, [accessToken, connectionGeneration, getEffectiveCursors, sendMessage, useCookies]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      liveCursorsRef.current = {
        conversation: 0,
        notification: 0,
        insight: 0,
      };
      hydrationStateRef.current = {
        cursors: {
          conversation: 0,
          notification: 0,
          insight: 0,
        },
        ready: {
          conversation: false,
          notification: false,
          insight: true,
        },
        subscribedOnce: false,
      };
      lastSubscribedGenerationRef.current = null;
      return;
    }

    return subscribeSessionMessages(async (message) => {
      if (message.type !== 'user_events.event') {
        return;
      }

      const payload = message.payload as { event?: UserEvent; replayed?: boolean } | undefined;
      const event = payload?.event;
      if (!event) {
        return;
      }

      await publishEvent(event, { replayed: payload?.replayed === true });
    });
  }, [accessToken, useCookies, subscribeSessionMessages]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    trySubscribe();
  }, [accessToken, useCookies, connectionGeneration, trySubscribe]);

  const subscribe = useCallback((listener: (event: UserEvent, metadata: UserEventDeliveryMetadata) => void | Promise<void>) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const setHydrationCursor = useCallback((family: UserEventFamily, sequence: number) => {
    hydrationStateRef.current.cursors[family] = Math.max(hydrationStateRef.current.cursors[family], sequence);
    hydrationStateRef.current.ready[family] = true;
    trySubscribe();
  }, [trySubscribe]);

  const contextValue = useMemo(() => ({
    subscribe,
    setHydrationCursor,
  }), [setHydrationCursor, subscribe]);

  return (
    <UserEventsContext.Provider
      value={contextValue}
    >
      {children}
    </UserEventsContext.Provider>
  );
};
