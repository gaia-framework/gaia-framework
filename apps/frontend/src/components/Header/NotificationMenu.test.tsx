import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import NotificationMenu from './NotificationMenu';

const {
  useNotificationsMock,
  navigateMock,
} = vi.hoisted(() => ({
  useNotificationsMock: vi.fn(),
  navigateMock: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

vi.mock('../../hooks', () => ({
  useNotifications: () => useNotificationsMock(),
}));

afterEach(() => {
  cleanup();
});

describe('NotificationMenu', () => {
  it.beforeEach(() => {
    vi.clearAllMocks();
  });

  it('announces the full unread count and returns focus to the bell on Escape', () => {
    useNotificationsMock.mockReturnValue({ notifications: [], unreadCount: 132 });
    render(<MemoryRouter><NotificationMenu /></MemoryRouter>);

    const trigger = screen.getByRole('button', { name: 'Notifications, 132 unread' });
    expect(trigger).toHaveTextContent('99+');
    fireEvent.click(trigger);
    const panel = screen.getByRole('dialog', { name: 'Notifications' });
    expect(panel).toHaveFocus();
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it.each([
    ['open_conversation', 'Open conversation', '/conversations/target-42'],
    ['open_insight', 'View Insights', '/insights/target-42'],
    ['open_workflow_run', 'View workflow run', '/workflow-executions/target-42'],
  ])('opens %s from its target ID and marks the notification as read', async (type, label, path) => {
    const markNotificationRead = vi.fn().mockResolvedValue(undefined);
    const markAllNotificationsRead = vi.fn().mockResolvedValue(undefined);

    useNotificationsMock.mockReturnValue({
      notifications: [
        {
          id: 'notification-1',
          title: 'Scheduled task finished',
          preview: 'Conversation summary is ready.',
          createdAt: '2026-04-17T12:00:00.000Z',
          read: false,
          archived: false,
          action: {
            type,
            targetId: 'target-42',
          },
        },
      ],
      unreadCount: 1,
      refreshNotifications: vi.fn(),
      createNotification: vi.fn(),
      markAllNotificationsRead,
      markNotificationRead,
      markNotificationUnread: vi.fn(),
      archiveNotification: vi.fn(),
      deleteNotification: vi.fn(),
    });

    render(
      <MemoryRouter>
        <NotificationMenu />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    fireEvent.click(screen.getByRole('button', { name: new RegExp(label, 'i') }));

    await waitFor(() => expect(markNotificationRead).toHaveBeenCalledWith('notification-1'));
    expect(navigateMock).toHaveBeenCalledWith(path);
  });

  it('does not render a primary action button when the notification has no actionable metadata', () => {
    useNotificationsMock.mockReturnValue({
      notifications: [
        {
          id: 'notification-2',
          title: 'Security update',
          preview: 'Your password was changed.',
          createdAt: '2026-04-17T12:00:00.000Z',
          read: true,
          archived: false,
          action: null,
        },
      ],
      unreadCount: 0,
      refreshNotifications: vi.fn(),
      createNotification: vi.fn(),
      markAllNotificationsRead: vi.fn(),
      markNotificationRead: vi.fn(),
      markNotificationUnread: vi.fn(),
      archiveNotification: vi.fn(),
      deleteNotification: vi.fn(),
    });

    render(
      <MemoryRouter>
        <NotificationMenu />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));

    expect(screen.queryByRole('button', { name: /open/i })).toBeNull();
    expect(screen.getByText('Your password was changed.')).not.toBeNull();
  });

  it('preserves the current route when opening settings notifications', async () => {
    useNotificationsMock.mockReturnValue({
      notifications: [
        {
          id: 'notification-3',
          title: 'Reconnect GitHub',
          preview: 'Your GitHub connection needs attention.',
          createdAt: '2026-04-17T12:00:00.000Z',
          read: false,
          archived: false,
          action: {
            type: 'open_settings',
            href: '/#settings/integrations',
          },
        },
      ],
      unreadCount: 1,
      refreshNotifications: vi.fn(),
      createNotification: vi.fn(),
      markAllNotificationsRead: vi.fn(),
      markNotificationRead: vi.fn().mockResolvedValue(undefined),
      markNotificationUnread: vi.fn(),
      archiveNotification: vi.fn(),
      deleteNotification: vi.fn(),
      notificationPreferences: null,
      preferencesLoading: false,
      refreshNotificationPreferences: vi.fn(),
      updateNotificationChannelPreference: vi.fn(),
    });

    render(
      <MemoryRouter initialEntries={['/conversations/current?pane=details']}>
        <NotificationMenu />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    fireEvent.click(screen.getByRole('button', { name: /open settings/i }));

    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({
      pathname: '/conversations/current',
      search: '?pane=details',
      hash: '#settings/integrations',
    }));
  });

  it('shows a read all action and calls it when unread notifications exist', async () => {
    const markAllNotificationsRead = vi.fn().mockResolvedValue(undefined);

    useNotificationsMock.mockReturnValue({
      notifications: [
        {
          id: 'notification-4',
          title: 'Reconnect GitHub',
          preview: 'Your GitHub connection needs attention.',
          createdAt: '2026-04-17T12:00:00.000Z',
          read: false,
          archived: false,
          action: null,
        },
      ],
      unreadCount: 2,
      refreshNotifications: vi.fn(),
      createNotification: vi.fn(),
      markAllNotificationsRead,
      markNotificationRead: vi.fn(),
      markNotificationUnread: vi.fn(),
      archiveNotification: vi.fn(),
      deleteNotification: vi.fn(),
      notificationPreferences: null,
      preferencesLoading: false,
      refreshNotificationPreferences: vi.fn(),
      updateNotificationChannelPreference: vi.fn(),
    });

    render(
      <MemoryRouter>
        <NotificationMenu />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /notifications/i }));
    fireEvent.click(screen.getByRole('button', { name: /read all/i }));

    await waitFor(() => expect(markAllNotificationsRead).toHaveBeenCalledTimes(1));
  });
});
