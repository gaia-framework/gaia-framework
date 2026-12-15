import React from 'react';
import { Tooltip } from '@mui/material';
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone';
import { Button } from 'react-bootstrap';
import { useLocation, useNavigate } from 'react-router-dom';
import { useNotifications } from '../../hooks';
import type { Notification, NotificationAction } from '../../services/NotificationService';
import { buildSettingsHash, getSettingsTabFromHash } from '../Modals/Settings/settingsRoute';
import { insightNotificationPath } from '../../lib/notifications/insightNotificationPath';
import { workflowNotificationPath } from '../../lib/notifications/workflowNotificationPath';
import './NotificationMenu.css';

interface ResolvedNotificationAction {
  label: string;
  run: () => void;
}

const getActionLabel = (action: NotificationAction): string => {
  if (action.label?.trim()) {
    return action.label.trim();
  }

  switch (action.type) {
    case 'open_conversation':
      return 'Open conversation';
    case 'open_account_recovery':
      return 'Open account recovery';
    case 'open_settings':
      return 'Open settings';
    case 'open_workflow_run':
      return 'View workflow run';
    default:
      return 'Open';
  }
};

const getSettingsHashFromAction = (action: NotificationAction): string => {
  const hashSource = action.href?.includes('#')
    ? action.href.slice(action.href.indexOf('#'))
    : typeof action.data?.tab === 'string'
      ? `#settings/${action.data.tab}`
      : action.targetId
        ? `#settings/${action.targetId}`
        : buildSettingsHash('profile');

  const tabKey = getSettingsTabFromHash(hashSource);
  return buildSettingsHash(tabKey ?? 'profile');
};

const NotificationMenu: React.FC = () => {
  const {
    notifications,
    unreadCount,
    markAllNotificationsRead,
    markNotificationRead,
    markNotificationUnread,
    archiveNotification,
    deleteNotification,
  } = useNotifications();
  const location = useLocation();
  const navigate = useNavigate();
  const [isOpen, setIsOpen] = React.useState(false);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const panelId = React.useId();
  const [isMarkingAllRead, setIsMarkingAllRead] = React.useState(false);

  React.useEffect(() => {
    if (!isOpen) {
      return;
    }

    panelRef.current?.focus({ preventScroll: true });

    const handlePointerDown = (event: MouseEvent | TouchEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const resolveAction = (action: NotificationAction | null | undefined): ResolvedNotificationAction | null => {
    if (!action) {
      return null;
    }

    if (action.type === 'open_conversation' && action.targetId) {
      return {
        label: getActionLabel(action),
        run: () => {
          const searchParams = new URLSearchParams();
          const runId = typeof action.data?.runId === 'string' ? action.data.runId : null;
          const approvalRequestId = typeof action.data?.approvalRequestId === 'string' ? action.data.approvalRequestId : null;

          if (runId) {
            searchParams.set('runId', runId);
          }

          if (approvalRequestId) {
            searchParams.set('approvalRequestId', approvalRequestId);
          }

          const query = searchParams.toString();
          navigate(`/conversations/${encodeURIComponent(action.targetId!)}${query ? `?${query}` : ''}`);
        },
      };
    }

    if (action.type === 'open_account_recovery') {
      return {
        label: getActionLabel(action),
        run: () => navigate(action.href || '/recover-account'),
      };
    }

    if (action.type === 'open_settings') {
      const nextHash = getSettingsHashFromAction(action);

      return {
        label: getActionLabel(action),
        run: () => navigate({
          pathname: location.pathname,
          search: location.search,
          hash: nextHash,
        }),
      };
    }

    const insightPath = insightNotificationPath(action);
    if (insightPath) {
      return {
        label: 'View Insights',
        run: () => navigate(insightPath),
      };
    }

    const href = workflowNotificationPath(action) ?? action.href;
    if (href) {
      return {
        label: getActionLabel(action),
        run: () => {
          if (href.startsWith('/')) {
            navigate(href);
            return;
          }

          window.open(href, '_blank', 'noopener,noreferrer');
        },
      };
    }

    return null;
  };

  const handleNotificationAction = (notification: Notification) => {
    const resolvedAction = resolveAction(notification.action);

    if (!resolvedAction) {
      return;
    }

    if (!notification.read) {
      void markNotificationRead(notification.id);
    }

    setIsOpen(false);
    resolvedAction.run();
  };

  const renderNotificationBody = (notification: Notification) => {
    const resolvedAction = resolveAction(notification.action);

    if (!resolvedAction) {
      return (
        <div className="notification-item__body">
          <div className="notification-item__title-row">
            <strong>{notification.title}</strong>
            <span className="notification-item__time">{new Date(notification.createdAt).toLocaleString()}</span>
          </div>
          <p>{notification.preview}</p>
        </div>
      );
    }

    return (
      <button
        type="button"
        className="notification-item__body notification-item__body--interactive"
        onClick={() => handleNotificationAction(notification)}
      >
        <div className="notification-item__title-row">
          <strong>{notification.title}</strong>
          <span className="notification-item__time">{new Date(notification.createdAt).toLocaleString()}</span>
        </div>
        <p>{notification.preview}</p>
        <span className="notification-item__cta">{resolvedAction.label}</span>
      </button>
    );
  };

  const handleMarkAllRead = async () => {
    if (isMarkingAllRead || unreadCount === 0) {
      return;
    }

    setIsMarkingAllRead(true);

    try {
      await markAllNotificationsRead();
    } finally {
      setIsMarkingAllRead(false);
    }
  };

  return (
    <div className="notification-menu" ref={menuRef}>
      <Tooltip title="Notifications" arrow>
        <Button
          ref={triggerRef}
          variant="secondary"
          aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
          onClick={() => setIsOpen((current) => !current)}
          size="sm"
          className="header-settings notification-toggle"
          aria-expanded={isOpen}
          aria-haspopup="dialog"
          aria-controls={isOpen ? panelId : undefined}
        >
          <NotificationsNoneIcon />
          {unreadCount > 0 ? <span className="notification-badge" aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span> : null}
        </Button>
      </Tooltip>
      {isOpen ? (
        <div ref={panelRef} tabIndex={-1} className="notification-panel" id={panelId} role="dialog" aria-label="Notifications">
          <div className="notification-panel__header">
            <span>Notifications</span>
            {unreadCount > 0 ? (
              <button
                type="button"
                className="notification-panel__header-action"
                onClick={() => void handleMarkAllRead()}
                disabled={isMarkingAllRead}
              >
                {isMarkingAllRead ? 'Reading...' : 'Read all'}
              </button>
            ) : null}
          </div>
          {notifications.length === 0 ? (
            <div className="notification-empty-state">No active notifications.</div>
          ) : (
            <div className="notification-panel__list">
              {notifications.map((notification) => (
                <div key={notification.id} className={`notification-item ${notification.read ? 'is-read' : 'is-unread'}`}>
                  {renderNotificationBody(notification)}
                  <div className="notification-item__actions" role="group" aria-label={notification.title}>
                    {notification.read ? (
                      <button type="button" onClick={() => void markNotificationUnread(notification.id)}>Mark unread</button>
                    ) : (
                      <button type="button" onClick={() => void markNotificationRead(notification.id)}>Mark read</button>
                    )}
                    <button type="button" onClick={() => void archiveNotification(notification.id)}>Archive</button>
                    <button type="button" onClick={() => void deleteNotification(notification.id)}>Dismiss</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};

export default NotificationMenu;
