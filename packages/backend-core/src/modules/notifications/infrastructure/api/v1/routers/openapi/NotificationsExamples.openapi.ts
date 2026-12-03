import type { HttpOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';
import { NOTIFICATION_PREFERENCE_CATEGORIES } from '../../../../../domain/models/NotificationPreference.js';

const at = '2026-10-23T12:00:00.000Z';
const input = {
  type: 'reminder',
  title: 'Review complete',
  preview: 'Your review is ready.',
  priority: 'normal',
  action: { type: 'open_conversation', targetId: 'conversation-example', label: 'View review' },
};
const notification = {
  ...input,
  id: 'notification-example',
  userId: 'user-example',
  read: false,
  archived: false,
  createdAt: at,
  updatedAt: at,
};
const endpointInput = {
  provider: 'fcm',
  deviceType: 'android',
  deviceId: 'device-example',
  address: 'synthetic-fcm-registration-token',
  subscription: {},
};
const endpoint = {
  ...endpointInput,
  id: 'endpoint-example',
  userId: 'user-example',
  status: 'active',
  failureCount: 0,
  createdAt: at,
  updatedAt: at,
  lastSeenAt: at,
};
const preferences = {
  userId: 'user-example',
  categories: Object.fromEntries(
    NOTIFICATION_PREFERENCE_CATEGORIES.map((category) => [category, { toast: true, push: false }]),
  ),
  createdAt: at,
  updatedAt: at,
};

export const notificationsExamples: Record<string, HttpOperationExamples> = {
  notificationsGetPushConfig: {
    response: {
      supportedProviders: ['web_push', 'fcm'],
      webPush: { enabled: true, publicKey: 'synthetic-vapid-public-key', serviceWorkerPath: '/service-worker.js' },
      apns: { enabled: false },
      windows: { enabled: false, defaultNotificationType: 'toast' },
      fcm: { enabled: true },
    },
  },
  notificationsListPushEndpoints: { response: { endpoints: [endpoint] } },
  notificationsRegisterPushEndpoint: { request: endpointInput, response: endpoint },
  notificationsUnregisterPushDevice: {
    request: { provider: 'fcm', deviceId: 'device-example' },
    response: { deletedCount: 1 },
  },
  notificationsGetPreferences: { response: preferences },
  notificationsUpdatePreferences: {
    request: { categories: { security: { toast: true, push: true } } },
    response: { ...preferences, categories: { ...preferences.categories, security: { toast: true, push: true } } },
  },
  notificationsList: {
    response: { notifications: [notification], unreadCount: 1, continuation: { userEvents: { cursor: 42 } } },
  },
  notificationsCreate: { request: input, response: notification },
  notificationsMarkAllRead: { response: { updatedCount: 3, unreadCount: 0, updatedAt: at } },
  notificationsGet: { response: notification },
  notificationsUpdate: {
    request: { title: 'Updated review summary' },
    response: { ...notification, title: 'Updated review summary' },
  },
  notificationsMarkRead: { response: { ...notification, read: true, readAt: at } },
  notificationsMarkUnread: { response: notification },
  notificationsArchive: { response: { ...notification, archived: true, archivedAt: at } },
};
