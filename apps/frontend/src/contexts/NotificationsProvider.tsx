import React, { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { useAuth, useUserEvents } from '../hooks';
import { useServices } from '../hooks/useServices';
import type {
  CreateNotificationRequest,
  Notification,
  NotificationPushConfig,
  NotificationPreferenceCategory,
  NotificationPreferences,
} from '../services/NotificationService';
import type { UserEvent } from '../services/UserService';
import { insightNotificationPath } from '../lib/notifications/insightNotificationPath';
import { workflowNotificationPath } from '../lib/notifications/workflowNotificationPath';
import { getNotificationPreferenceCategory, shouldDisplayNotificationToast } from '../lib/notifications/notificationPreferences';
import { reconcileBrowserPushRegistration } from '../lib/notifications/browserPush';
import { ConversationContext } from './ConversationContext';
import { NotificationsContext } from './NotificationsContext';

interface NotificationsProviderProps {
  children: React.ReactNode;
}

const sortNotifications = (items: Notification[]) =>
  [...items].sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());

const getUnreadContribution = (notification: Notification) => (!notification.archived && !notification.read ? 1 : 0);

const hasEnabledPushCategory = (preferences: NotificationPreferences): boolean => (
  Object.values(preferences.categories).some((category) => category.push)
);

export const NotificationsProvider: React.FC<NotificationsProviderProps> = ({ children }) => {
  const { accessToken, useCookies, currentUser } = useAuth();
  const { notificationsService, insightsService } = useServices();
  const { subscribe, setHydrationCursor } = useUserEvents();
  const location = useLocation();
  const navigate = useNavigate();
  const routeMatch = matchPath('/conversations/:conversationId', location.pathname);
  const chat = React.useContext(ConversationContext);
  const routeConversationId = routeMatch?.params.conversationId ?? null;
  const [{ notifications, unreadCount }, setNotificationState] = useState<{
    notifications: Notification[];
    unreadCount: number;
  }>({
    notifications: [],
    unreadCount: 0,
  });
  const [notificationPreferences, setNotificationPreferences] = useState<NotificationPreferences | null>(null);
  const [preferencesLoading, setPreferencesLoading] = useState(false);
  const [pendingRenderToasts, setPendingRenderToasts] = useState<Notification[]>([]);
  const displayedToastIdsRef = useRef<Set<string>>(new Set());
  const pushConfigRef = useRef<NotificationPushConfig | null>(null);
  const handledRouteNotificationIdsRef = useRef<Set<string>>(new Set());
  const pendingReadStateEchoesRef = useRef<Map<string, boolean>>(new Map());

  const getPushConfig = useCallback(async () => {
    if (pushConfigRef.current) {
      return pushConfigRef.current;
    }

    const config = await notificationsService.getPushConfig();
    pushConfigRef.current = config;
    return config;
  }, [notificationsService]);

  const reconcilePushRegistrationIfNeeded = useCallback(async (preferences: NotificationPreferences | null) => {
    if (!preferences || !hasEnabledPushCategory(preferences)) {
      return;
    }

    try {
      const config = await getPushConfig();
      await reconcileBrowserPushRegistration(notificationsService, config);
    } catch {
      return;
    }
  }, [getPushConfig, notificationsService]);

  const applyNotificationState = (items: Notification[]) => {
    const sorted = sortNotifications(items);
    setNotificationState((previous) => ({
      ...previous,
      notifications: sorted,
    }));
  };

  const refreshNotifications = async () => {
    if (!accessToken && !useCookies) {
      applyNotificationState([]);
      setNotificationState({ notifications: [], unreadCount: 0 });
      return;
    }

    const response = await notificationsService.listNotifications({ includeArchived: false, limit: 25 });
    setNotificationState({
      notifications: sortNotifications(response.notifications),
      unreadCount: response.unreadCount,
    });
    setHydrationCursor('notification', response.continuation?.userEvents?.cursor ?? 0);
  };

  const refreshNotificationPreferences = async () => {
    if (!accessToken && !useCookies) {
      setNotificationPreferences(null);
      setPreferencesLoading(false);
      return;
    }

    setPreferencesLoading(true);

    try {
      const preferences = await notificationsService.getNotificationPreferences();
      setNotificationPreferences(preferences);
      await reconcilePushRegistrationIfNeeded(preferences);
    } finally {
      setPreferencesLoading(false);
    }
  };

  const reloadInsightChannels = useEffectEvent(() => {
    void refreshNotificationPreferences().catch(() => {
      // Avoid using an outdated opt-in after an unsuccessful refresh.
      setNotificationPreferences(previous => {
        if (!previous?.categories.insights) return previous;
        return {
          ...previous,
          categories: { ...previous.categories, insights: { toast: false, push: false } },
        };
      });
    });
  });

  useEffect(() => {
    if (!currentUser?.id || typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('gaia.insights.' + currentUser.id);
    channel.onmessage = ({ data }) => {
      if (data === 'preferences') reloadInsightChannels();
    };
    return () => channel.close();
  }, [currentUser?.id]);

  const upsertNotification = (notification: Notification) => {
    setNotificationState((previous) => {
      const existingNotification = previous.notifications.find((item) => item.id === notification.id) ?? null;
      const nextNotifications = previous.notifications.some((item) => item.id === notification.id)
        ? previous.notifications.map((item) => item.id === notification.id ? notification : item)
        : [notification, ...previous.notifications];

      const unreadDelta = getUnreadContribution(notification) - (existingNotification ? getUnreadContribution(existingNotification) : 0);

      return {
        notifications: sortNotifications(nextNotifications.filter((item) => !item.archived)),
        unreadCount: Math.max(0, previous.unreadCount + unreadDelta),
      };
    });
  };

  const patchNotification = (notificationId: string, updater: (current: Notification) => Notification | null) => {
    setNotificationState((previous) => {
      let unreadDelta = 0;
      const nextNotifications = previous.notifications
        .map((item) => {
          if (item.id !== notificationId) {
            return item;
          }

          const updated = updater(item);
          unreadDelta = (updated ? getUnreadContribution(updated) : 0) - getUnreadContribution(item);
          return updated;
        })
        .filter((item): item is Notification => Boolean(item));

      return {
        notifications: sortNotifications(nextNotifications),
        unreadCount: Math.max(0, previous.unreadCount + unreadDelta),
      };
    });
  };

  const markAllNotificationsReadInState = (updatedAt: string, unreadCountOverride = 0) => {
    setNotificationState((previous) => ({
      notifications: previous.notifications.map((notification) => (
        notification.archived || notification.read
          ? notification
          : {
            ...notification,
            read: true,
            readAt: updatedAt,
            updatedAt,
          }
      )),
      unreadCount: Math.max(0, unreadCountOverride),
    }));
  };

  const shouldSuppressSameConversationToast = useEffectEvent((notification: Notification) => {
    const category = getNotificationPreferenceCategory(notification.type);
    if (category !== 'conversation_responses' && category !== 'tool_approvals') {
      return false;
    }

    if (!routeConversationId) {
      return false;
    }

    const actionConversationId = notification.action?.type === 'open_conversation'
      ? notification.action.targetId
      : null;
    const metadataConversationId = typeof notification.metadata?.conversationId === 'string'
      ? notification.metadata.conversationId
      : null;
    const resolvedConversationId = actionConversationId ?? metadataConversationId ?? notification.sourceId ?? null;

    return resolvedConversationId === routeConversationId;
  });

  const maybeDisplayToast = useEffectEvent((notification: Notification) => {
    if (!notificationPreferences || displayedToastIdsRef.current.has(notification.id)) {
      return;
    }

    const category = getNotificationPreferenceCategory(notification.type);

    if (!category || !shouldDisplayNotificationToast(notificationPreferences, category)) {
      return;
    }

    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
      return;
    }

    if (shouldSuppressSameConversationToast(notification)) {
      return;
    }
    const isMediaRender = ['media.video_saved', 'media.video_failed', 'media.music_saved', 'media.music_failed'].includes(notification.type);
    if (isMediaRender && location.pathname === '/library') return;

    if (category === 'insights') {
      const path = insightNotificationPath(notification.action);
      if (location.pathname === '/') return;
      if (routeConversationId) {
        const active = chat?.conversations.find((c) => c.id === routeConversationId);
        if (!active || active.fresh || active.projectId || active.assistantId) return;
      }
      if (!path || !document.hasFocus() || location.pathname.startsWith('/insights')) return;

      displayedToastIdsRef.current.add(notification.id);
      toast.info(
        <div>
          <strong>GAIA Insights</strong>
          <div>An update is ready to review.</div>
          <Link to={{ pathname: path, search: '?' + new URLSearchParams({ notificationId: notification.id }) }}>
            View Insights
          </Link>
        </div>,
        { toastId: `notification:${notification.id}` },
      );

      return;
    }

    displayedToastIdsRef.current.add(notification.id);
    const executionPath = workflowNotificationPath(notification.action);
    toast.info(
      <div>
        <strong>{notification.title}</strong>
        <div>{notification.preview}</div>
        {notification.type === 'media.music_saved' && notification.sourceId && (
          <Link to={'/library?' + new URLSearchParams({ music: notification.sourceId, notificationId: notification.id })}>Listen</Link>
        )}
        {notification.type === 'media.video_saved' && notification.sourceId && (
          <Link to={'/library?' + new URLSearchParams({ video: notification.sourceId, notificationId: notification.id })}>View video</Link>
        )}
        {executionPath && (
          <Link to={{ pathname: executionPath, search: '?' + new URLSearchParams({ notificationId: notification.id }) }}>
            View workflow run
          </Link>
        )}
      </div>,
      { toastId: `notification:${notification.id}` },
    );
  });

  useEffect(() => {
    if (!pendingRenderToasts.length) return;
    pendingRenderToasts.forEach(notification => maybeDisplayToast(notification));
    setPendingRenderToasts(previous => previous.filter(notification => !pendingRenderToasts.includes(notification)));
  }, [pendingRenderToasts]);

  const reportInsightReceipt = async (notification: Notification) => {
    const id = notification.action?.targetId;
    if (!currentUser || !id || notification.type !== 'insight.available' ||
        notification.action?.type !== 'open_insight' || !/^[a-f0-9-]{36}$/i.test(id)) return;

    const item = await insightsService.get(id);
    if (item.id === id && item.delivery?.notificationId === notification.id) {
      await insightsService.response(id, {
        revision: item.revision,
        action: 'received',
        notificationId: notification.id,
      });
    }
  };

  const applyNotificationEvent = useEffectEvent((event: UserEvent, replayed: boolean) => {
    switch (event.type) {
      case 'notification.created':
        if (!replayed) {
          const notification = (event.payload as { notification: Notification }).notification;
          maybeDisplayToast(notification);
          // Only a live event can confirm receipt. History and inbox refreshes cannot.
          void reportInsightReceipt(notification).catch(() => undefined);
        }
        upsertNotification((event.payload as any).notification);
        return;
      case 'notification.updated':
        upsertNotification((event.payload as any).notification);
        return;
      case 'notification.read':
        if (pendingReadStateEchoesRef.current.get((event.payload as any).notificationId) === true) {
          pendingReadStateEchoesRef.current.delete((event.payload as any).notificationId);
          return;
        }
        patchNotification((event.payload as any).notificationId, (current) => ({
          ...current,
          read: true,
          updatedAt: (event.payload as any).updatedAt,
          readAt: (event.payload as any).updatedAt,
        }));
        return;
      case 'notification.all_read':
        markAllNotificationsReadInState(
          String((event.payload as any).updatedAt),
          typeof (event.payload as any).unreadCount === 'number' ? (event.payload as any).unreadCount : 0,
        );
        return;
      case 'notification.unread':
        if (pendingReadStateEchoesRef.current.get((event.payload as any).notificationId) === false) {
          pendingReadStateEchoesRef.current.delete((event.payload as any).notificationId);
          return;
        }
        patchNotification((event.payload as any).notificationId, (current) => ({
          ...current,
          read: false,
          updatedAt: (event.payload as any).updatedAt,
          readAt: null,
        }));
        return;
      case 'notification.archived':
        patchNotification((event.payload as any).notificationId, () => null);
        return;
      case 'notification.deleted':
        patchNotification((event.payload as any).notificationId, () => null);
        return;
      default:
        return;
    }
  });

  useEffect(() => {
    if (!accessToken && !useCookies) {
      applyNotificationState([]);
      setNotificationPreferences(null);
      setPreferencesLoading(false);
      setNotificationState({ notifications: [], unreadCount: 0 });
      return;
    }

    void notificationsService.listNotifications({ includeArchived: false, limit: 25 }).then((response) => {
      setNotificationState({
        notifications: sortNotifications(response.notifications),
        unreadCount: response.unreadCount,
      });
      setHydrationCursor('notification', response.continuation?.userEvents?.cursor ?? 0);
    }).catch(() => {
      setHydrationCursor('notification', 0);
      if (!accessToken && !useCookies) {
        setNotificationState({ notifications: [], unreadCount: 0 });
      }
    });

    void (async () => {
      setPreferencesLoading(true);

      try {
        const preferences = await notificationsService.getNotificationPreferences();
        setNotificationPreferences(preferences);
        await reconcilePushRegistrationIfNeeded(preferences);
      } finally {
        setPreferencesLoading(false);
      }
    })();
  }, [accessToken, useCookies, notificationsService, reconcilePushRegistrationIfNeeded, setHydrationCursor]);

  useEffect(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    const unsubscribe = subscribe(async (event, metadata) => {
      if (!event.type.startsWith('notification.')) {
        return;
      }

      applyNotificationEvent(event, metadata.replayed);
    });

    return () => {
      unsubscribe();
    };
  }, [accessToken, useCookies, subscribe]);

  const readFromRoute = useEffectEvent(async (id: string, path: string, owner?: string) => {
    if (path === '/activity' || path.startsWith('/activity/')) {
      if (!owner || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
      const item = await notificationsService.getNotification(id);
      if (item.userId !== owner || item.id !== id || item.archived || item.read ||
          item.type !== 'activity.updated' || item.action?.type !== 'open_activity' ||
          path === '/activity' || insightNotificationPath(item.action) !== path) return;
    }
    return notificationsService.markNotificationRead(id);
  });

  const acceptRead = useEffectEvent((notification: Notification, owner: string | undefined) => {
    if (currentUser?.id === owner && (accessToken || useCookies)) upsertNotification(notification);
  });

  useEffect(() => {
    if (!accessToken && !useCookies) {
      return;
    }

    const searchParams = new URLSearchParams(location.search);
    const notificationId = searchParams.get('notificationId');

    if (!notificationId) return;
    if (!currentUser?.id && location.pathname.startsWith('/activity/')) return;

    // A withdrawn alert can fail to mark as read. Don't let a late response navigate
    // away from a newer view or inject another account's notification.
    searchParams.delete('notificationId');
    navigate({
      pathname: location.pathname,
      search: searchParams.toString(),
      hash: location.hash,
    }, { replace: true });

    const marker = currentUser?.id + '/' + notificationId;
    const pending = handledRouteNotificationIdsRef.current;
    if (pending.has(marker)) return;
    pending.add(marker);
    void readFromRoute(notificationId, location.pathname, currentUser?.id)
      .then(notification => {
        if (notification) acceptRead(notification, currentUser?.id);
      })
      .catch(() => {
        // The next authenticated refresh reconciles read state.
      })
      .finally(() => pending.delete(marker));
  }, [accessToken, useCookies, currentUser?.id, location.hash, location.pathname, location.search, navigate, notificationsService]);

  const createNotification = async (request: CreateNotificationRequest) => {
    const notification = await notificationsService.createNotification(request);
    upsertNotification(notification);
    if (['media.video_saved', 'media.video_failed', 'media.music_saved', 'media.music_failed'].includes(notification.type)) {
      setPendingRenderToasts(previous => [...previous, notification]);
    }
    return notification;
  };

  const applyLocalReadStateMutation = async (notificationId: string, read: boolean) => {
    pendingReadStateEchoesRef.current.set(notificationId, read);

    try {
      const notification = read
        ? await notificationsService.markNotificationRead(notificationId)
        : await notificationsService.markNotificationUnread(notificationId);

      upsertNotification(notification);
    } catch (error) {
      pendingReadStateEchoesRef.current.delete(notificationId);
      throw error;
    }
  };

  const updateNotificationChannelPreference = async (
    category: NotificationPreferenceCategory,
    channel: 'toast' | 'push',
    enabled: boolean,
  ) => {
    const nextPreferences = await notificationsService.updateNotificationPreferences({
      categories: {
        [category]: {
          [channel]: enabled,
        },
      },
    });

    setNotificationPreferences(nextPreferences);
    return nextPreferences;
  };

  const markNotificationRead = async (notificationId: string) => {
    await applyLocalReadStateMutation(notificationId, true);
  };

  const markAllNotificationsRead = async () => {
    const result = await notificationsService.markAllNotificationsRead();
    markAllNotificationsReadInState(result.updatedAt, result.unreadCount);
  };

  const markNotificationUnread = async (notificationId: string) => {
    await applyLocalReadStateMutation(notificationId, false);
  };

  const archiveNotification = async (notificationId: string) => {
    await notificationsService.archiveNotification(notificationId);
    patchNotification(notificationId, () => null);
  };

  const deleteNotification = async (notificationId: string) => {
    await notificationsService.deleteNotification(notificationId);
    patchNotification(notificationId, () => null);
  };

  return (
    <NotificationsContext.Provider
      value={{
        notifications,
        unreadCount,
        notificationPreferences,
        preferencesLoading,
        refreshNotifications,
        refreshNotificationPreferences,
        createNotification,
        updateNotificationChannelPreference,
        markAllNotificationsRead,
        markNotificationRead,
        markNotificationUnread,
        archiveNotification,
        deleteNotification,
      }}
    >
      {children}
    </NotificationsContext.Provider>
  );
};
