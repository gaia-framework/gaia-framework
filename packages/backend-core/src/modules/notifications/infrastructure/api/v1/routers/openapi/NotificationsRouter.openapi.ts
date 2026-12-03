import { withOperationExamples } from '../../../../../../../shared/http/openapi/contractExamples.js';
import { notificationsExamples } from './NotificationsExamples.openapi.js';
import { z } from 'zod';
import type { HttpApiContract } from '../../../../../../../shared/http/openapi/HttpApiContract.js';
import {
  errorResponses,
  jsonBody,
  jsonResponse,
  pathParameter,
  queryParameter,
  readSecurity,
  writeSecurity,
} from '../../../../../../../shared/http/openapi/contractHelpers.js';
import { NOTIFICATION_PUSH_DEVICE_TYPES, NOTIFICATION_PUSH_PROVIDERS } from '../../../../../domain/models/Notification.js';
import { NOTIFICATION_PREFERENCE_CATEGORIES } from '../../../../../domain/models/NotificationPreference.js';

const timestamp = z.iso.datetime();
const metadata = z.record(z.string(), z.unknown());
const action = z
  .object({
    type: z.string().min(1),
    targetId: z.string().nullish(),
    href: z.string().nullish(),
    label: z.string().nullish(),
    data: metadata.nullish(),
  })
  .loose();
const notificationInput = z.object({
  type: z.string().min(1),
  title: z.string().min(1),
  preview: z.string().min(1),
  body: z.string().nullish(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  action: action.nullish(),
  sourceType: z.string().nullish(),
  sourceId: z.string().nullish(),
  metadata: metadata.nullish(),
});
const notification = notificationInput
  .extend({
    id: z.string(),
    userId: z.string(),
    read: z.boolean(),
    archived: z.boolean(),
    priority: z.enum(['low', 'normal', 'high', 'urgent']),
    createdAt: timestamp,
    updatedAt: timestamp,
    readAt: timestamp.nullish(),
    archivedAt: timestamp.nullish(),
  })
  .meta({ id: 'NotificationsNotification' });
const endpointInput = z.object({
  provider: z.enum(NOTIFICATION_PUSH_PROVIDERS),
  deviceType: z.enum(NOTIFICATION_PUSH_DEVICE_TYPES),
  deviceId: z.string().min(1),
  address: z.string().min(1),
  subscription: metadata.default({}),
  userAgent: z.string().nullish(),
  metadata: metadata.nullish(),
});
const endpoint = endpointInput
  .extend({
    id: z.string(),
    userId: z.string(),
    status: z.enum(['active', 'disabled']),
    failureCount: z.number(),
    createdAt: timestamp,
    updatedAt: timestamp,
    lastSeenAt: timestamp,
    lastDeliveredAt: timestamp.nullish(),
    lastFailureAt: timestamp.nullish(),
    lastFailureReason: z.string().nullish(),
  })
  .meta({ id: 'NotificationsPushEndpoint' });
const channels = z.object({ toast: z.boolean(), push: z.boolean() });
const categories = z.object(
  Object.fromEntries(NOTIFICATION_PREFERENCE_CATEGORIES.map((category) => [category, channels])) as Record<
    (typeof NOTIFICATION_PREFERENCE_CATEGORIES)[number],
    typeof channels
  >,
);
const categoryUpdate = channels.partial().meta({
  override: { anyOf: Object.keys(channels.shape).map((name) => ({ required: [name] })) },
});
const categoryUpdates = z.object(
  Object.fromEntries(
    NOTIFICATION_PREFERENCE_CATEGORIES.map((category) => [category, categoryUpdate.optional()]),
  ) as Record<(typeof NOTIFICATION_PREFERENCE_CATEGORIES)[number], z.ZodOptional<typeof categoryUpdate>>,
).meta({
  override: { anyOf: NOTIFICATION_PREFERENCE_CATEGORIES.map((name) => ({ required: [name] })) },
});
const preferences = z.object({ userId: z.string(), categories, createdAt: timestamp, updatedAt: timestamp }).meta({ id: 'NotificationPreferences' });
const validationError = z.object({
  error: z.object({
    formErrors: z.array(z.string()),
    fieldErrors: z.record(z.string(), z.array(z.string()).optional()),
  }),
});
const notificationParameters = [pathParameter('notificationId')];
const mutationResponse = { 200: jsonResponse(notification, 'Updated notification'), ...errorResponses(401, 403, 404) };

export const notificationsHttpContract: HttpApiContract = withOperationExamples(
  {
    router: 'NotificationsRouter',
    tags: [
      {
        name: 'Notifications',
        description:
          'User notifications, read/archive state, per-category delivery preferences and registered push endpoints.',
      },
    ],
    paths: {
      '/push/config': {
        get: {
          operationId: 'notificationsGetPushConfig',
          summary: 'Get supported push providers',
          tags: ['Notifications'],
          security: readSecurity,
          responses: {
            200: jsonResponse(
              z.object({
                supportedProviders: z.array(z.enum(NOTIFICATION_PUSH_PROVIDERS)),
                webPush: z.object({
                  enabled: z.boolean(),
                  publicKey: z.string().nullish(),
                  serviceWorkerPath: z.string(),
                }),
                apns: z.object({
                  enabled: z.boolean(),
                  teamId: z.string().optional(),
                  bundleId: z.string().optional(),
                  environment: z.enum(['sandbox', 'production']).optional(),
                }),
                windows: z.object({ enabled: z.boolean(), defaultNotificationType: z.enum(['toast', 'raw']) }),
                fcm: z.object({ enabled: z.boolean() }),
              }),
              'Push configuration',
            ),
            ...errorResponses(401, 403),
          },
        },
      },
      '/push/endpoints': {
        get: {
          operationId: 'notificationsListPushEndpoints',
          summary: 'List your push endpoints',
          tags: ['Notifications'],
          security: readSecurity,
          responses: {
            200: jsonResponse(z.object({ endpoints: z.array(endpoint) }), 'Push endpoints'),
            ...errorResponses(401, 403),
          },
        },
        post: {
          operationId: 'notificationsRegisterPushEndpoint',
          summary: 'Register a push endpoint',
          tags: ['Notifications'],
          security: writeSecurity,
          requestBody: jsonBody(endpointInput),
          responses: {
            201: jsonResponse(endpoint, 'Registered endpoint'),
            400: jsonResponse(validationError, 'Invalid endpoint fields'),
            ...errorResponses(401, 403, 500),
          },
        },
      },
      '/push/endpoints/unregister': {
        post: {
          operationId: 'notificationsUnregisterPushDevice',
          summary: 'Unregister push endpoints for a device',
          tags: ['Notifications'],
          security: writeSecurity,
          requestBody: jsonBody(
            z.object({ provider: z.enum(NOTIFICATION_PUSH_PROVIDERS), deviceId: z.string().min(1) }),
          ),
          responses: {
            200: jsonResponse(z.object({ deletedCount: z.number() }), 'Removed endpoint count'),
            400: jsonResponse(validationError, 'Invalid provider or device'),
            ...errorResponses(401, 403),
          },
        },
      },
      '/push/endpoints/{endpointId}': {
        delete: {
          operationId: 'notificationsUnregisterPushEndpoint',
          summary: 'Unregister a push endpoint',
          tags: ['Notifications'],
          security: writeSecurity,
          parameters: [pathParameter('endpointId')],
          responses: { 204: { description: 'Endpoint removed' }, ...errorResponses(400, 401, 403, 404) },
        },
      },
      '/preferences': {
        get: {
          operationId: 'notificationsGetPreferences',
          summary: 'Get notification preferences',
          tags: ['Notifications'],
          security: readSecurity,
          responses: { 200: jsonResponse(preferences, 'Notification preferences'), ...errorResponses(401, 403) },
        },
        patch: {
          operationId: 'notificationsUpdatePreferences',
          summary: 'Update notification channel preferences',
          description: 'Supply at least one category and at least one toast/push value in each supplied category.',
          tags: ['Notifications'],
          security: writeSecurity,
          requestBody: jsonBody(z.object({ categories: categoryUpdates }), {
            categories: { security: { toast: true } },
          }),
          responses: {
            200: jsonResponse(preferences, 'Effective preferences'),
            400: jsonResponse(validationError, 'Invalid preference update'),
            ...errorResponses(401, 403),
          },
        },
      },
      '/': {
        get: {
          operationId: 'notificationsList',
          summary: 'List notifications and the event continuation cursor',
          tags: ['Notifications'],
          security: readSecurity,
          parameters: [
            queryParameter('includeArchived', z.enum(['true', 'false'])),
            queryParameter('limit', z.string().regex(/^\d+$/)),
          ],
          responses: {
            200: jsonResponse(
              z.object({
                notifications: z.array(notification),
                unreadCount: z.number(),
                continuation: z.object({ userEvents: z.object({ cursor: z.number() }) }),
              }),
              'Notifications snapshot',
            ),
            ...errorResponses(401, 403),
          },
        },
        post: {
          operationId: 'notificationsCreate',
          summary: 'Create a notification for yourself',
          tags: ['Notifications'],
          security: writeSecurity,
          requestBody: jsonBody(notificationInput, {
            type: 'reminder',
            title: 'Review complete',
            preview: 'Your review is ready.',
          }),
          responses: {
            201: jsonResponse(notification, 'Created notification'),
            400: jsonResponse(validationError, 'Invalid notification fields'),
            ...errorResponses(401, 403),
          },
        },
      },
      '/read-all': {
        post: {
          operationId: 'notificationsMarkAllRead',
          summary: 'Mark all notifications read',
          tags: ['Notifications'],
          security: writeSecurity,
          responses: {
            200: jsonResponse(
              z.object({ updatedCount: z.number(), unreadCount: z.number(), updatedAt: timestamp }),
              'Read-state update',
            ),
            ...errorResponses(401, 403),
          },
        },
      },
      '/{notificationId}': {
        get: {
          operationId: 'notificationsGet',
          summary: 'Get a notification',
          tags: ['Notifications'],
          security: readSecurity,
          parameters: notificationParameters,
          responses: { 200: jsonResponse(notification, 'Notification'), ...errorResponses(400, 401, 403, 404) },
        },
        patch: {
          operationId: 'notificationsUpdate',
          summary: 'Update notification fields',
          description: 'At least one field is required.',
          tags: ['Notifications'],
          security: writeSecurity,
          parameters: notificationParameters,
          requestBody: jsonBody(notificationInput.partial().meta({
            override: { anyOf: Object.keys(notificationInput.shape).map((name) => ({ required: [name] })) },
          })),
          responses: { ...mutationResponse, 400: jsonResponse(validationError, 'Invalid notification update') },
        },
        delete: {
          operationId: 'notificationsDelete',
          summary: 'Delete a notification',
          tags: ['Notifications'],
          security: writeSecurity,
          parameters: notificationParameters,
          responses: { 204: { description: 'Notification removed' }, ...errorResponses(400, 401, 403, 404) },
        },
      },
      '/{notificationId}/read': {
        post: {
          operationId: 'notificationsMarkRead',
          summary: 'Mark a notification read',
          tags: ['Notifications'],
          security: writeSecurity,
          parameters: notificationParameters,
          responses: mutationResponse,
        },
      },
      '/{notificationId}/unread': {
        post: {
          operationId: 'notificationsMarkUnread',
          summary: 'Mark a notification unread',
          tags: ['Notifications'],
          security: writeSecurity,
          parameters: notificationParameters,
          responses: mutationResponse,
        },
      },
      '/{notificationId}/archive': {
        post: {
          operationId: 'notificationsArchive',
          summary: 'Archive a notification',
          tags: ['Notifications'],
          security: writeSecurity,
          parameters: notificationParameters,
          responses: mutationResponse,
        },
      },
    },
  },
  notificationsExamples,
);
