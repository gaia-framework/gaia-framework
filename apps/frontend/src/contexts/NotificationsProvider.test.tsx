import { act, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { NotificationsProvider } from './NotificationsProvider';
import { NotificationsContext } from './NotificationsContext';

const {
  listNotificationsMock,
  getNotificationPreferencesMock,
  subscribeMock,
  capturedHandler,
  notificationsServiceMock,
  setHydrationCursorMock,
  toastInfoMock,
} = vi.hoisted(() => ({
  listNotificationsMock: vi.fn().mockResolvedValue({
    notifications: [],
    unreadCount: 0,
    continuation: {
      userEvents: {
        cursor: 0,
      },
    },
  }),
  getNotificationPreferencesMock: vi.fn().mockResolvedValue({
    userId: 'user-1',
    createdAt: '2026-04-17T12:00:00.000Z',
    updatedAt: '2026-04-17T12:00:00.000Z',
    categories: {
      scheduled_tasks: { toast: false, push: false },
      security: { toast: false, push: false },
      account_recovery: { toast: false, push: false },
      integrations: { toast: true, push: false },
      conversation_responses: { toast: false, push: false },
       tool_approvals: { toast: false, push: false },
    },
  }),
  subscribeMock: vi.fn(),
  capturedHandler: { current: null as null | ((event: any, metadata: { replayed: boolean }) => void | Promise<void>) },
  notificationsServiceMock: {
    listNotifications: vi.fn(),
    getNotification: vi.fn(),
    getNotificationPreferences: vi.fn(),
    createNotification: vi.fn(),
    updateNotificationPreferences: vi.fn(),
    markAllNotificationsRead: vi.fn().mockResolvedValue({
      updatedCount: 1,
      unreadCount: 0,
      updatedAt: '2026-04-17T12:01:00.000Z',
    }),
    markNotificationRead: vi.fn().mockImplementation(async (notificationId: string) => ({
      id: notificationId,
      type: 'integration.reconnect_required',
      title: 'Notification read',
      preview: 'Notification was marked as read.',
      createdAt: '2026-04-17T12:00:00.000Z',
      updatedAt: '2026-04-17T12:00:00.000Z',
      userId: 'user-1',
      read: true,
      archived: false,
      priority: 'normal',
    })),
    markNotificationUnread: vi.fn(),
    archiveNotification: vi.fn(),
    deleteNotification: vi.fn(),
  },
  setHydrationCursorMock: vi.fn(),
  toastInfoMock: vi.fn(),
}));

notificationsServiceMock.listNotifications = listNotificationsMock;
notificationsServiceMock.getNotificationPreferences = getNotificationPreferencesMock;

vi.mock('../hooks', () => ({
  useAuth: () => ({ accessToken: 'token', useCookies: false, currentUser: { id: 'user-1' } }),
  useUserEvents: () => ({
    subscribe: (handler: (event: any, metadata: { replayed: boolean }) => void | Promise<void>) => {
      capturedHandler.current = handler;
      subscribeMock(handler);
      return () => {
        capturedHandler.current = null;
      };
    },
    setHydrationCursor: setHydrationCursorMock,
  }),
}));

vi.mock('../hooks/useServices', () => ({
  useServices: () => ({
    notificationsService: notificationsServiceMock,
  }),
}));

vi.mock('react-toastify', () => ({
  toast: {
    info: toastInfoMock,
  },
}));

const Consumer = () => {
  const context = React.useContext(NotificationsContext);

  if (!context) {
    return null;
  }

  return (
    <div>
      <span data-testid="unread-count">{context.unreadCount}</span>
      <button onClick={() => void context.createNotification({ type: 'media.video_saved', title: 'Video saved', preview: 'Your clip is ready.' })}>Report saved video</button>
      <span data-testid="preferences-state">{context.notificationPreferences ? 'ready' : 'loading'}</span>
    </div>
  );
};

const LocationState = () => {
  const location = useLocation();
  return <span data-testid="location-search">{location.search}</span>;
};

const renderWithRouter = (initialEntries: string[] = ['/']) => render(
  <MemoryRouter initialEntries={initialEntries}>
    <NotificationsProvider>
      <Consumer />
      <LocationState />
    </NotificationsProvider>
  </MemoryRouter>,
);

const renderWithRouterInStrictMode = (initialEntries: string[] = ['/']) => render(
  <React.StrictMode>
    <MemoryRouter initialEntries={initialEntries}>
      <NotificationsProvider>
        <Consumer />
        <LocationState />
      </NotificationsProvider>
    </MemoryRouter>
  </React.StrictMode>,
);

describe('NotificationsProvider', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });
  });

  it('shows a toast for created notifications when the category toast preference is enabled', async () => {
    renderWithRouter();

    await waitFor(() => expect(getNotificationPreferencesMock).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId('preferences-state')).toHaveTextContent('ready'));
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.created',
        payload: {
          notification: {
            id: 'notification-1',
            type: 'integration.reconnect_required',
            title: 'Reconnect GitHub',
            preview: 'Reconnect GitHub in settings.',
            createdAt: '2026-04-17T12:00:00.000Z',
            updatedAt: '2026-04-17T12:00:00.000Z',
            userId: 'user-1',
            read: false,
            archived: false,
            priority: 'high',
          },
        },
      }, { replayed: false });
    });

    await waitFor(() => expect(toastInfoMock).toHaveBeenCalled());
    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
  });

  it('shows a toast for scheduled task notifications when the scheduled task toast preference is enabled', async () => {
    getNotificationPreferencesMock.mockResolvedValueOnce({
      userId: 'user-1',
      createdAt: '2026-04-17T12:00:00.000Z',
      updatedAt: '2026-04-17T12:00:00.000Z',
      categories: {
        scheduled_tasks: { toast: true, push: false },
        security: { toast: false, push: false },
        account_recovery: { toast: false, push: false },
        integrations: { toast: false, push: false },
        conversation_responses: { toast: false, push: false },
        tool_approvals: { toast: false, push: false },
      },
    });

    renderWithRouter();

    await waitFor(() => expect(getNotificationPreferencesMock).toHaveBeenCalled());
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.created',
        payload: {
          notification: {
            id: 'notification-2',
            type: 'scheduled_task.completed',
            title: 'Nightly run completed',
            preview: 'The nightly run completed successfully.',
            createdAt: '2026-04-17T12:05:00.000Z',
            updatedAt: '2026-04-17T12:05:00.000Z',
            userId: 'user-1',
            read: false,
            archived: false,
            priority: 'normal',
          },
        },
      }, { replayed: false });
    });

    await waitFor(() => expect(toastInfoMock).toHaveBeenCalled());
  });

  it.each([
    ['enabled', { toast: true, push: false }, 1],
    ['disabled', { toast: false, push: false }, 0],
    ['missing from an older server', undefined, 0],
  ] as const)('keeps the watcher alert in the bell when toast is %s', async (_label, channel, expectedToasts) => {
    getNotificationPreferencesMock.mockResolvedValueOnce({ categories: channel ? { watchers: channel } : {} });
    renderWithRouter();
    await waitFor(() => expect(screen.getByTestId('preferences-state')).toHaveTextContent('ready'));

    const notification = {
      id: 'watcher-alert', userId: 'user-1', type: 'watcher.match', title: 'Buffalo',
      preview: '49°F', action: { type: 'open_watcher', href: '/watchers?watcher=weather' },
      createdAt: '2026-12-06T04:00:00Z', updatedAt: '2026-12-06T04:00:00Z',
      read: false, archived: false, priority: 'normal',
    };
    await act(async () => {
      await capturedHandler.current?.({ type: 'notification.created', payload: { notification } }, { replayed: false });
      await capturedHandler.current?.({ type: 'notification.created', payload: { notification } }, { replayed: true });
    });

    expect(toastInfoMock).toHaveBeenCalledTimes(expectedToasts);
    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
  });

  it.each([
    ['/library', true, 0],
    ['/', false, 0],
    ['/', true, 1],
  ] as const)('delivers video completion on %s with background toasts %s', async (path, enabled, expected) => {
    getNotificationPreferencesMock.mockResolvedValueOnce({
      categories: { scheduled_tasks: { toast: enabled, push: false } },
    });
    renderWithRouter([path]);
    await waitFor(() => expect(screen.getByTestId('preferences-state')).toHaveTextContent('ready'));

    const notification = {
      id: 'saved-1', type: 'media.video_saved', title: 'Video saved', sourceId: 'clip-1',
      read: false, archived: false, createdAt: new Date().toISOString(),
    };
    notificationsServiceMock.createNotification.mockResolvedValueOnce(notification);
    await act(async () => { screen.getByRole('button', { name: 'Report saved video' }).click(); });
    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
    expect(toastInfoMock).toHaveBeenCalledTimes(expected);
    await act(async () => {
      const event = { type: 'notification.created', payload: { notification } };
      await capturedHandler.current?.(event, { replayed: false });
      await capturedHandler.current?.(event, { replayed: true });
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
    expect(toastInfoMock).toHaveBeenCalledTimes(expected);
    if (expected) {
      render(<MemoryRouter>{toastInfoMock.mock.calls[0][0]}</MemoryRouter>);
      expect(screen.getByRole('link', { name: 'View video' })).toHaveAttribute('href', '/library?video=clip-1&notificationId=saved-1');
    }
  });

  it.each(['/', '/conversations/unconfirmed'])('holds proactive toasts in new or unverified chat %s', async (path) => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    getNotificationPreferencesMock.mockResolvedValueOnce({ categories: { insights: { toast: true, push: false } } });
    renderWithRouter([path]);
    await waitFor(() => expect(screen.getByTestId('preferences-state')).toHaveTextContent('ready'));
    const notification = { id: 'alert', type: 'insight.available', action: { type: 'open_insight', targetId: 'i' } };
    await act(async () => {
      await capturedHandler.current?.({ type: 'notification.created', payload: { notification } }, { replayed: false });
    });
    expect(toastInfoMock).not.toHaveBeenCalled();
    focus.mockRestore();
  });

  it('shows one redacted, local insight link in the foreground and never during replay', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    getNotificationPreferencesMock.mockResolvedValueOnce({ categories: { insights: { toast: true, push: false } } });
    renderWithRouter(['/tasks']);
    await waitFor(() => expect(screen.getByTestId('preferences-state')).toHaveTextContent('ready'));

    const notification = {
      id: 'insight-alert', type: 'insight.available', title: 'Private title', preview: 'Private note',
      action: { type: 'open_insight', targetId: 'i-1', href: 'https://untrusted.test' },
    };
    const event = { type: 'notification.created', payload: { notification } };
    await act(async () => {
      await capturedHandler.current?.(event, { replayed: true });
      expect(toastInfoMock).not.toHaveBeenCalled();
      await capturedHandler.current?.(event, { replayed: false });
      await capturedHandler.current?.(event, { replayed: false });
    });
    focus.mockRestore();

    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    render(<MemoryRouter>{toastInfoMock.mock.calls[0][0]}</MemoryRouter>);
    expect(screen.queryByText('Private note')).toBeNull();
    expect(screen.getByRole('link', { name: 'View Insights' })).toHaveAttribute('href', '/insights/i-1?notificationId=insight-alert');
  });

  it('shows one toast for a live workflow notification and keeps its replay in the same inbox entry', async () => {
    getNotificationPreferencesMock.mockResolvedValueOnce({
      categories: { workflows: { toast: true, push: false } },
    });
    renderWithRouter();
    await waitFor(() => expect(screen.getByTestId('preferences-state')).toHaveTextContent('ready'));

    const notification = {
      id: 'workflow-alert',
      userId: 'user-1',
      type: 'workflow.notification',
      title: 'Review complete',
      preview: 'The result is ready',
      action: { type: 'open_workflow_run', targetId: 'run-1', href: '/workflow-executions/run-1' },
      createdAt: '2026-12-06T04:00:00Z',
      updatedAt: '2026-12-06T04:00:00Z',
      read: false,
      archived: false,
      priority: 'normal',
    };

    await act(async () => {
      const event = { type: 'notification.created', payload: { notification } };
      await capturedHandler.current?.(event, { replayed: false });
      await capturedHandler.current?.(event, { replayed: true });
    });

    expect(toastInfoMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');

    render(<MemoryRouter>{toastInfoMock.mock.calls[0][0]}</MemoryRouter>);
    expect(screen.getByRole('link', { name: 'View workflow run' })).toHaveAttribute(
      'href',
      '/workflow-executions/run-1?notificationId=workflow-alert',
    );
  });

  it('does not show a toast for replayed notification.created events during websocket catch-up', async () => {
    getNotificationPreferencesMock.mockResolvedValueOnce({
      userId: 'user-1',
      createdAt: '2026-04-17T12:00:00.000Z',
      updatedAt: '2026-04-17T12:00:00.000Z',
      categories: {
        scheduled_tasks: { toast: true, push: false },
        security: { toast: false, push: false },
        account_recovery: { toast: false, push: false },
        integrations: { toast: false, push: false },
        conversation_responses: { toast: false, push: false },
        tool_approvals: { toast: false, push: false },
      },
    });

    renderWithRouter();

    await waitFor(() => expect(getNotificationPreferencesMock).toHaveBeenCalled());
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.created',
        payload: {
          notification: {
            id: 'notification-replayed',
            type: 'scheduled_task.completed',
            title: 'Nightly run completed',
            preview: 'The nightly run completed successfully.',
            createdAt: '2026-04-17T12:05:00.000Z',
            updatedAt: '2026-04-17T12:05:00.000Z',
            userId: 'user-1',
            read: false,
            archived: false,
            priority: 'normal',
          },
        },
      }, { replayed: true });
    });

    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
  });

  it.each(['matching', 'different assignment', 'other owner', 'archived'])(
    'validates an assignment notification before marking it read (%s)', async (scenario) => {
      const id = crypto.randomUUID();
      const target = crypto.randomUUID();
      notificationsServiceMock.getNotification.mockResolvedValueOnce({
        id, archived: scenario === 'archived', read: false,
        userId: scenario === 'other owner' ? 'other' : 'user-1',
        type: 'activity.updated',
        action: { type: 'open_activity', targetId: scenario === 'different assignment' ? crypto.randomUUID() : target },
      });
      renderWithRouterInStrictMode(['/activity/' + target + '?notificationId=' + id + '&view=review']);
      await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('?view=review'));
      expect(notificationsServiceMock.getNotification).toHaveBeenCalledWith(id);
      const marked = notificationsServiceMock.markNotificationRead.mock.calls.some(([value]) => value === id);
      expect(marked).toBe(scenario === 'matching');
    },
  );

  it('marks a push-clicked notification as read from the route query and clears the query marker', async () => {
    renderWithRouter(['/conversations/conversation-1?notificationId=notification-42']);

    await waitFor(() => expect(notificationsServiceMock.markNotificationRead).toHaveBeenCalledWith('notification-42'));
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(''));
    expect(screen.getByTestId('unread-count')).toHaveTextContent('0');
  });

  it('cleans up a withdrawn insight marker without dropping other route state', async () => {
    notificationsServiceMock.markNotificationRead.mockRejectedValueOnce(new Error('withdrawn'));
    renderWithRouterInStrictMode(['/insights/expired?notificationId=stale-item&view=briefing']);

    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent(/^\?view=briefing$/));
    expect(notificationsServiceMock.markNotificationRead).toHaveBeenCalledWith('stale-item');
  });

  it('keeps unread count authoritative when a loaded notification is marked read from a larger server total', async () => {
    listNotificationsMock.mockResolvedValueOnce({
      notifications: [
        {
          id: 'notification-1',
          type: 'integration.reconnect_required',
          title: 'Reconnect GitHub',
          preview: 'Reconnect GitHub in settings.',
          createdAt: '2026-04-17T12:00:00.000Z',
          updatedAt: '2026-04-17T12:00:00.000Z',
          userId: 'user-1',
          read: false,
          archived: false,
          priority: 'high',
        },
      ],
      unreadCount: 13,
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });

    renderWithRouter();

    await waitFor(() => expect(screen.getByTestId('unread-count')).toHaveTextContent('13'));
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.read',
        payload: {
          notificationId: 'notification-1',
          updatedAt: '2026-04-17T12:01:00.000Z',
        },
      }, { replayed: false });
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('12');
  });

  it('suppresses same-conversation foreground toast for conversation response notifications', async () => {
    getNotificationPreferencesMock.mockResolvedValueOnce({
      userId: 'user-1',
      createdAt: '2026-04-17T12:00:00.000Z',
      updatedAt: '2026-04-17T12:00:00.000Z',
      categories: {
        scheduled_tasks: { toast: false, push: false },
        security: { toast: false, push: false },
        account_recovery: { toast: false, push: false },
        integrations: { toast: false, push: false },
        conversation_responses: { toast: true, push: false },
        tool_approvals: { toast: false, push: false },
      },
    });

    renderWithRouter(['/conversations/conversation-1']);

    await waitFor(() => expect(getNotificationPreferencesMock).toHaveBeenCalled());
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.created',
        payload: {
          notification: {
            id: 'notification-conversation-1',
            type: 'conversation_response.completed',
            title: 'New conversation response',
            preview: 'Assistant replied.',
            createdAt: '2026-04-17T12:05:00.000Z',
            updatedAt: '2026-04-17T12:05:00.000Z',
            userId: 'user-1',
            read: false,
            archived: false,
            priority: 'normal',
            action: {
              type: 'open_conversation',
              targetId: 'conversation-1',
            },
            metadata: {
              conversationId: 'conversation-1',
            },
          },
        },
      }, { replayed: false });
    });

    expect(toastInfoMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
  });

  it('does not double-decrement unread count when a local mark-read mutation is echoed over the websocket', async () => {
    notificationsServiceMock.markNotificationRead.mockResolvedValueOnce({
      id: 'notification-1',
      type: 'integration.reconnect_required',
      title: 'Notification read',
      preview: 'Notification was marked as read.',
      createdAt: '2026-04-17T12:00:00.000Z',
      updatedAt: '2026-04-17T12:01:00.000Z',
      userId: 'user-1',
      read: true,
      archived: false,
      priority: 'normal',
    });

    listNotificationsMock.mockResolvedValueOnce({
      notifications: [
        {
          id: 'notification-1',
          type: 'integration.reconnect_required',
          title: 'Reconnect GitHub',
          preview: 'Reconnect GitHub in settings.',
          createdAt: '2026-04-17T12:00:00.000Z',
          updatedAt: '2026-04-17T12:00:00.000Z',
          userId: 'user-1',
          read: false,
          archived: false,
          priority: 'high',
        },
      ],
      unreadCount: 15,
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });

    let contextValue: React.ContextType<typeof NotificationsContext> | null = null;

    const CaptureContext = () => {
      contextValue = React.useContext(NotificationsContext);
      return null;
    };

    render(
      <MemoryRouter>
        <NotificationsProvider>
          <Consumer />
          <CaptureContext />
          <LocationState />
        </NotificationsProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('unread-count')).toHaveTextContent('15'));
    await waitFor(() => expect(contextValue).not.toBeNull());
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await contextValue?.markNotificationRead('notification-1');
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('14');

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.read',
        payload: {
          notificationId: 'notification-1',
          updatedAt: '2026-04-17T12:01:00.000Z',
        },
      }, { replayed: false });
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('14');
  });

  it('increments unread count only once for a new notification in StrictMode', async () => {
    renderWithRouterInStrictMode();

    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.created',
        payload: {
          notification: {
            id: 'notification-strict-created',
            type: 'integration.reconnect_required',
            title: 'Reconnect GitHub',
            preview: 'Reconnect GitHub in settings.',
            createdAt: '2026-04-17T12:00:00.000Z',
            updatedAt: '2026-04-17T12:00:00.000Z',
            userId: 'user-1',
            read: false,
            archived: false,
            priority: 'high',
          },
        },
      }, { replayed: false });
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('1');
  });

  it('decrements unread count only once for a read event in StrictMode', async () => {
    listNotificationsMock.mockResolvedValue({
      notifications: [
        {
          id: 'notification-strict-read',
          type: 'integration.reconnect_required',
          title: 'Reconnect GitHub',
          preview: 'Reconnect GitHub in settings.',
          createdAt: '2026-04-17T12:00:00.000Z',
          updatedAt: '2026-04-17T12:00:00.000Z',
          userId: 'user-1',
          read: false,
          archived: false,
          priority: 'high',
        },
      ],
      unreadCount: 15,
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });

    renderWithRouterInStrictMode();

    await waitFor(() => expect(screen.getByTestId('unread-count')).toHaveTextContent('15'));
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.read',
        payload: {
          notificationId: 'notification-strict-read',
          updatedAt: '2026-04-17T12:01:00.000Z',
        },
      }, { replayed: false });
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('14');
  });

  it('marks all loaded notifications read and clears unread count from the bulk read action', async () => {
    listNotificationsMock.mockResolvedValueOnce({
      notifications: [
        {
          id: 'notification-bulk-1',
          type: 'integration.reconnect_required',
          title: 'Reconnect GitHub',
          preview: 'Reconnect GitHub in settings.',
          createdAt: '2026-04-17T12:00:00.000Z',
          updatedAt: '2026-04-17T12:00:00.000Z',
          userId: 'user-1',
          read: false,
          archived: false,
          priority: 'high',
        },
      ],
      unreadCount: 4,
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });

    let contextValue: React.ContextType<typeof NotificationsContext> | null = null;

    const CaptureContext = () => {
      contextValue = React.useContext(NotificationsContext);
      return null;
    };

    render(
      <MemoryRouter>
        <NotificationsProvider>
          <Consumer />
          <CaptureContext />
          <LocationState />
        </NotificationsProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByTestId('unread-count')).toHaveTextContent('4'));
    await waitFor(() => expect(contextValue).not.toBeNull());

    await act(async () => {
      await contextValue?.markAllNotificationsRead();
    });

    expect(notificationsServiceMock.markAllNotificationsRead).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('unread-count')).toHaveTextContent('0');
  });

  it('applies notification.all_read websocket events without refetching', async () => {
    listNotificationsMock.mockResolvedValueOnce({
      notifications: [
        {
          id: 'notification-bulk-2',
          type: 'integration.reconnect_required',
          title: 'Reconnect GitHub',
          preview: 'Reconnect GitHub in settings.',
          createdAt: '2026-04-17T12:00:00.000Z',
          updatedAt: '2026-04-17T12:00:00.000Z',
          userId: 'user-1',
          read: false,
          archived: false,
          priority: 'high',
        },
      ],
      unreadCount: 7,
      continuation: {
        userEvents: {
          cursor: 0,
        },
      },
    });

    renderWithRouter();

    await waitFor(() => expect(screen.getByTestId('unread-count')).toHaveTextContent('7'));
    await waitFor(() => expect(capturedHandler.current).not.toBeNull());

    await act(async () => {
      await capturedHandler.current?.({
        type: 'notification.all_read',
        payload: {
          updatedCount: 7,
          unreadCount: 0,
          updatedAt: '2026-04-17T12:01:00.000Z',
        },
      }, { replayed: false });
    });

    expect(screen.getByTestId('unread-count')).toHaveTextContent('0');
  });
});
