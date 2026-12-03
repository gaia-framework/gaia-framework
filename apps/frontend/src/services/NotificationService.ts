import { GaiaFrameworkClient } from '@gaia-framework/browser-sdk';
import type {
  NotificationChannelPreference,
  NotificationPreferenceCategory as SdkNotificationPreferenceCategory,
  NotificationPreferences as SdkNotificationPreferences,
  UpdateNotificationPreferencesRequest as SdkUpdateNotificationPreferencesRequest,
} from '@gaia-framework/browser-sdk';

export type {
  CreateNotificationRequest,
  ListNotificationsRequest,
  MarkAllNotificationsReadResponse,
  Notification,
  NotificationAction,
  NotificationPushConfig,
  NotificationPushEndpoint,
  RegisterNotificationPushEndpointRequest,
  NotificationPriority,
} from '@gaia-framework/browser-sdk';

export type NotificationPreferenceCategory = SdkNotificationPreferenceCategory | 'device_rules';

export type NotificationPreferences = Omit<SdkNotificationPreferences, 'categories'> & {
  categories: Record<NotificationPreferenceCategory, NotificationChannelPreference>;
};

export type UpdateNotificationPreferencesRequest = Omit<SdkUpdateNotificationPreferencesRequest, 'categories'> & {
  categories: Partial<Record<NotificationPreferenceCategory, Partial<NotificationChannelPreference>>>;
};

export interface ListNotificationsResponse {
  notifications: import('@gaia-framework/browser-sdk').Notification[];
  unreadCount: number;
  continuation?: {
    userEvents?: {
      cursor?: number;
    };
  };
}

export class NotificationService {
  constructor(private readonly client: GaiaFrameworkClient) {}

  getPushConfig(...args: Parameters<GaiaFrameworkClient['notifications']['getPushConfig']>) {
    return this.client.notifications.getPushConfig(...args);
  }

  listPushEndpoints(...args: Parameters<GaiaFrameworkClient['notifications']['listPushEndpoints']>) {
    return this.client.notifications.listPushEndpoints(...args);
  }

  registerPushEndpoint(...args: Parameters<GaiaFrameworkClient['notifications']['registerPushEndpoint']>) {
    return this.client.notifications.registerPushEndpoint(...args);
  }

  unregisterPushEndpoint(...args: Parameters<GaiaFrameworkClient['notifications']['unregisterPushEndpoint']>) {
    return this.client.notifications.unregisterPushEndpoint(...args);
  }

  unregisterPushEndpointByDevice(...args: Parameters<GaiaFrameworkClient['notifications']['unregisterPushEndpointByDevice']>) {
    return this.client.notifications.unregisterPushEndpointByDevice(...args);
  }

  getNotificationPreferences(...args: Parameters<GaiaFrameworkClient['notifications']['getNotificationPreferences']>) {
    return this.client.notifications.getNotificationPreferences(...args);
  }

  updateNotificationPreferences(...args: Parameters<GaiaFrameworkClient['notifications']['updateNotificationPreferences']>) {
    return this.client.notifications.updateNotificationPreferences(...args);
  }

  listNotifications(...args: Parameters<GaiaFrameworkClient['notifications']['listNotifications']>) {
    return this.client.notifications.listNotifications(...args) as Promise<ListNotificationsResponse>;
  }

  getNotification(...args: Parameters<GaiaFrameworkClient['notifications']['getNotification']>) {
    return this.client.notifications.getNotification(...args);
  }

  createNotification(...args: Parameters<GaiaFrameworkClient['notifications']['createNotification']>) {
    return this.client.notifications.createNotification(...args);
  }

  updateNotification(...args: Parameters<GaiaFrameworkClient['notifications']['updateNotification']>) {
    return this.client.notifications.updateNotification(...args);
  }

  markNotificationRead(...args: Parameters<GaiaFrameworkClient['notifications']['markNotificationRead']>) {
    return this.client.notifications.markNotificationRead(...args);
  }

  markAllNotificationsRead(...args: Parameters<GaiaFrameworkClient['notifications']['markAllNotificationsRead']>) {
    return this.client.notifications.markAllNotificationsRead(...args);
  }

  markNotificationUnread(...args: Parameters<GaiaFrameworkClient['notifications']['markNotificationUnread']>) {
    return this.client.notifications.markNotificationUnread(...args);
  }

  archiveNotification(...args: Parameters<GaiaFrameworkClient['notifications']['archiveNotification']>) {
    return this.client.notifications.archiveNotification(...args);
  }

  deleteNotification(...args: Parameters<GaiaFrameworkClient['notifications']['deleteNotification']>) {
    return this.client.notifications.deleteNotification(...args);
  }
}
