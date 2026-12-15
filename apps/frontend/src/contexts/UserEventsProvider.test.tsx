import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UserEventsProvider } from './UserEventsProvider';
import { UserEventsContext } from './UserEventsContext';
import type { UserEvent } from '../services/UserService';
import type { UserEventDeliveryMetadata } from './UserEventsContext';
import logger from '../utils/logger';

const authState = {
  accessToken: 'token-1',
  useCookies: false,
};

const channelState = {
  connectionGeneration: 1,
  listener: null as null | ((message: any) => void | Promise<void>),
};

const sendMessageMock = vi.fn();

vi.mock('../hooks', async () => {
  const actual = await vi.importActual<typeof import('../hooks')>('../hooks');
  return {
    ...actual,
    useAuth: () => authState,
    useUserSessionChannel: () => ({
      connectionState: 'open' as const,
      connectionGeneration: channelState.connectionGeneration,
      sendMessage: sendMessageMock,
      subscribe: (listener: (message: any) => void | Promise<void>) => {
        channelState.listener = listener;
        return () => {
          channelState.listener = null;
        };
      },
    }),
  };
});

const buildUserEvent = (sequence: number): UserEvent => ({
  id: `event-${sequence}`,
  userId: 'user-1',
  sequence,
  family: 'notification',
  type: 'notification.created',
  aggregateType: 'notification',
  aggregateId: `notification-${sequence}`,
  payloadVersion: 1,
  payload: {
    notification: {
      id: `notification-${sequence}`,
      userId: 'user-1',
      type: 'notification.created',
      title: 'Title',
      preview: 'Preview',
      read: false,
      archived: false,
      priority: 'normal',
      createdAt: '2026-04-17T12:00:00.000Z',
      updatedAt: '2026-04-17T12:00:00.000Z',
    },
  },
  occurredAt: '2026-04-17T12:00:00.000Z',
  createdAt: '2026-04-17T12:00:00.000Z',
});

const Probe = ({ events, deliveries }: { events: UserEvent[]; deliveries: UserEventDeliveryMetadata[] }) => {
  const context = React.useContext(UserEventsContext);

  React.useEffect(() => {
    if (!context) {
      throw new Error('UserEventsContext unavailable');
    }

    return context.subscribe((event, metadata) => {
      events.push(event);
      deliveries.push(metadata);
    });
  }, [context, deliveries, events]);

  React.useEffect(() => {
    if (!context) {
      return;
    }

    context.setHydrationCursor('conversation', 0);
    context.setHydrationCursor('notification', 0);
  }, [context]);

  return null;
};

const FailureIsolationProbe = ({ events }: { events: UserEvent[] }) => {
  const context = React.useContext(UserEventsContext);

  React.useEffect(() => {
    if (!context) {
      throw new Error('UserEventsContext unavailable');
    }

    const unsubscribeFailing = context.subscribe(async () => {
      throw new Error('listener failed');
    });
    const unsubscribeHealthy = context.subscribe((event) => {
      events.push(event);
    });

    return () => {
      unsubscribeFailing();
      unsubscribeHealthy();
    };
  }, [context, events]);

  React.useEffect(() => {
    if (!context) {
      return;
    }

    context.setHydrationCursor('conversation', 0);
    context.setHydrationCursor('notification', 0);
  }, [context]);

  return null;
};

describe('UserEventsProvider', () => {
  beforeEach(() => {
    authState.accessToken = 'token-1';
    authState.useCookies = false;
    channelState.connectionGeneration = 1;
    channelState.listener = null;
    sendMessageMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('subscribes over the shared session channel and publishes websocket user events', async () => {
    const events: UserEvent[] = [];
    const deliveries: UserEventDeliveryMetadata[] = [];

    const rendered = render(
      <UserEventsProvider>
        <Probe events={events} deliveries={deliveries} />
      </UserEventsProvider>,
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
    expect(sendMessageMock.mock.calls[0][0]).toEqual({
      type: 'user_events.subscribe',
      payload: {
        cursors: {
          conversation: 0,
          insight: 0,
          notification: 0,
        },
      },
    });

    await act(async () => {
      await channelState.listener?.({
        type: 'user_events.event',
        payload: {
          replayed: false,
          event: buildUserEvent(10),
        },
      });
    });

    expect(events).toHaveLength(1);
    expect(events[0].sequence).toBe(10);
    expect(deliveries).toEqual([{ replayed: false }]);

    channelState.connectionGeneration = 2;
    rendered.rerender(
      <UserEventsProvider>
        <Probe events={events} deliveries={deliveries} />
      </UserEventsProvider>,
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledTimes(2));
    expect(sendMessageMock.mock.calls[1][0]).toEqual({
      type: 'user_events.subscribe',
      payload: {
        cursors: {
          conversation: 0,
          insight: 0,
          notification: 10,
        },
      },
    });
  });

  it('delivers user events to healthy listeners when another listener fails', async () => {
    const events: UserEvent[] = [];
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    render(
      <UserEventsProvider>
        <FailureIsolationProbe events={events} />
      </UserEventsProvider>,
    );

    await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());

    await act(async () => {
      await expect(channelState.listener?.({
        type: 'user_events.event',
        payload: {
          replayed: false,
          event: buildUserEvent(20),
        },
      })).resolves.toBeUndefined();
    });

    expect(events).toHaveLength(1);
    expect(events[0].sequence).toBe(20);
    expect(warnSpy).toHaveBeenCalledWith('[UserEventsProvider] User event listener failed', expect.objectContaining({
      eventId: 'event-20',
      eventType: 'notification.created',
      family: 'notification',
      reason: expect.any(Error),
    }));
  });
});
