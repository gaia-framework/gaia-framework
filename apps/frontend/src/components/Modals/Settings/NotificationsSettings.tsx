import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Form, Spinner } from 'react-bootstrap';
import { useNotifications } from '../../../hooks';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import type { NotificationPushConfig } from '../../../services/NotificationService';
import {
  browserPushSupported,
  ensureBrowserPushRegistration,
  getBrowserNotificationPermission,
  unregisterBrowserPush,
} from '../../../lib/notifications/browserPush';
import {
  NOTIFICATION_PREFERENCE_CATEGORY_DESCRIPTIONS,
  NOTIFICATION_PREFERENCE_CATEGORY_LABELS,
  NOTIFICATION_PREFERENCE_CATEGORY_ORDER,
} from '../../../lib/notifications/notificationPreferences';
import './NotificationsSettings.css';

const NotificationsSettings: React.FC = () => {
  const {
    notificationPreferences,
    preferencesLoading,
    updateNotificationChannelPreference,
  } = useNotifications();
  const { notificationsService } = useServices();
  const { theme } = useTheme();
  const [pushConfig, setPushConfig] = useState<NotificationPushConfig | null>(null);
  const [pushStateLoading, setPushStateLoading] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;

    void notificationsService.getPushConfig()
      .then((nextConfig: NotificationPushConfig) => {
        if (active) {
          setPushConfig(nextConfig);
        }
      })
      .catch(() => {
        if (active) {
          setPushConfig(null);
        }
      });

    return () => {
      active = false;
    };
  }, [notificationsService]);

  const browserPushStatus = useMemo(() => {
    if (!pushConfig?.webPush.enabled) {
      return 'Browser push is not configured for this environment.';
    }

    if (!browserPushSupported()) {
      return 'This browser does not support the Push API.';
    }

    if (getBrowserNotificationPermission() === 'denied') {
      return 'Browser notification permission is blocked for this site.';
    }

    return null;
  }, [pushConfig]);

  const handleChannelToggle = async (category: typeof NOTIFICATION_PREFERENCE_CATEGORY_ORDER[number], channel: 'toast' | 'push', enabled: boolean) => {
    if (channel !== 'push') {
      setPushError(null);
      await updateNotificationChannelPreference(category, channel, enabled);
      return;
    }

    setPushStateLoading(true);
    setPushError(null);

    try {
      if (enabled) {
        if (!pushConfig) {
          throw new Error('Push configuration is unavailable right now.');
        }

        await ensureBrowserPushRegistration(notificationsService, pushConfig);
        await updateNotificationChannelPreference(category, 'push', true);
        return;
      }

      const nextPreferences = await updateNotificationChannelPreference(category, 'push', false);
      const anyPushEnabled = Object.values(nextPreferences.categories).some((entry) => entry.push);

      if (!anyPushEnabled) {
        await unregisterBrowserPush(notificationsService, pushConfig);
      }
    } catch (error) {
      setPushError(error instanceof Error ? error.message : 'Unable to update browser push settings.');
    } finally {
      setPushStateLoading(false);
    }
  };

  if (preferencesLoading && !notificationPreferences) {
    return (
      <div className={`notifications-settings notifications-settings--${theme}`}>
        <div className="notifications-settings__loading">
          <Spinner animation="border" size="sm" />
          <span>Loading notification preferences...</span>
        </div>
      </div>
    );
  }

  const categories = NOTIFICATION_PREFERENCE_CATEGORY_ORDER.filter(
    category => category !== 'insights' && notificationPreferences?.categories?.[category],
  );
  if (!notificationPreferences || categories.length === 0) {
    return (
      <div className={`notifications-settings notifications-settings--${theme}`}>
        <h2 className="settings-panel-title">Notifications</h2>
        <Alert variant="warning" className="mb-0">
          Notification preferences are unavailable right now.
        </Alert>
      </div>
    );
  }

  return (
    <div className={`notifications-settings notifications-settings--${theme}`}>
      <div className="notifications-settings__intro">
        <h2 className="settings-panel-title">Notifications</h2>
        <p>
          Notifications always appear in the notification center. Enable Toast for alerts while this tab is visible, or Push for alerts on registered devices.
        </p>
      </div>

      {notificationPreferences.categories.insights && (
        <a className="btn btn-outline-secondary align-self-start" href="/insights?view=settings">
          Manage proactive insights
        </a>
      )}

      {browserPushStatus && (
        <Alert variant="secondary">
          {browserPushStatus}
        </Alert>
      )}

      {pushError && (
        <Alert variant="danger">
          {pushError}
        </Alert>
      )}

      <div className="settings-card notifications-settings__grid" role="table" aria-label="Notification channel preferences">
        <div className="notifications-settings__grid-header" role="row">
          <div role="columnheader">Category</div>
          <div role="columnheader">Toast</div>
          <div role="columnheader">Push</div>
        </div>

        {categories.map((category) => (
          <div key={category} className="notifications-settings__row" role="row">
            <div className="notifications-settings__category" role="cell">
              <strong>{NOTIFICATION_PREFERENCE_CATEGORY_LABELS[category]}</strong>
              <p>{NOTIFICATION_PREFERENCE_CATEGORY_DESCRIPTIONS[category]}</p>
            </div>
            <div className="notifications-settings__toggle" role="cell">
              <Form.Check
                type="switch"
                id={`${category}-toast`}
                label="Toast"
                checked={notificationPreferences.categories[category].toast}
                onChange={(event) => void handleChannelToggle(category, 'toast', event.target.checked)}
              />
            </div>
            <div className="notifications-settings__toggle" role="cell">
              <Form.Check
                type="switch"
                id={`${category}-push`}
                label="Push"
                checked={notificationPreferences.categories[category].push}
                disabled={pushStateLoading}
                onChange={(event) => void handleChannelToggle(category, 'push', event.target.checked)}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export default NotificationsSettings;
