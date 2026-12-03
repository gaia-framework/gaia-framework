import { Response } from "express";
import { inject, injectable } from "inversify";
import { z } from "zod";
import type { AuthenticatedRequest } from "../../../../../../shared/types/authTypes.js";
import type { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import type { NotificationAppService } from "../../../../application/services/notifications/NotificationAppService.js";
import type { NotificationPreferenceAppService } from "../../../../application/services/preferences/NotificationPreferenceAppService.js";
import type { NotificationPushEndpointAppService } from '../../../../application/services/push/NotificationPushEndpointAppService.js';
import {
  NOTIFICATION_PREFERENCE_CATEGORIES,
  type NotificationPreferenceCategory,
} from "../../../../domain/models/NotificationPreference.js";
import {
  NOTIFICATION_PUSH_DEVICE_TYPES,
  NOTIFICATION_PUSH_PROVIDERS,
} from '../../../../domain/models/Notification.js';
import NotificationTypes from "../../../di/types.js";
import type { UserEventStore } from '../../../../../../core/domain/ports/repositories/users/UserEventStore.js';
import type { MetricsService } from '../../../../../../core/domain/ports/metrics/MetricsService.js';
import { hashTelemetryIdentifier, resolveRequestClientClass } from '../../../../../../core/infrastructure/services/telemetry/TelemetryContextUtils.js';

const NotificationActionSchema = z.object({
  type: z.string().min(1),
  targetId: z.string().optional().nullable(),
  href: z.string().optional().nullable(),
  label: z.string().optional().nullable(),
  data: z.record(z.string(), z.unknown()).optional().nullable(),
}).passthrough();

const CreateNotificationRequestSchema = z.object({
  type: z.string().min(1),
  title: z.string().min(1),
  preview: z.string().min(1),
  body: z.string().optional().nullable(),
  priority: z.enum(["low", "normal", "high", "urgent"]).optional(),
  action: NotificationActionSchema.optional().nullable(),
  sourceType: z.string().optional().nullable(),
  sourceId: z.string().optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional().nullable(),
});

const UpdateNotificationRequestSchema = CreateNotificationRequestSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  "At least one field is required",
);

const NotificationPreferenceChannelSchema = z.object({
  toast: z.boolean().optional(),
  push: z.boolean().optional(),
}).refine((value) => Object.keys(value).length > 0, 'At least one notification channel must be provided');

const NotificationPreferenceCategoriesShape = NOTIFICATION_PREFERENCE_CATEGORIES.reduce(
  (shape, category) => {
    shape[category] = NotificationPreferenceChannelSchema.optional();
    return shape;
  },
  {} as Record<NotificationPreferenceCategory, z.ZodOptional<typeof NotificationPreferenceChannelSchema>>,
);

const NotificationPreferenceCategoriesSchema = z.object(NotificationPreferenceCategoriesShape).refine(
  (value) => Object.values(value).some((entry) => entry !== undefined),
  'At least one notification category must be provided',
);

const UpdateNotificationPreferencesRequestSchema = z.object({
  categories: NotificationPreferenceCategoriesSchema,
});

const RegisterPushEndpointRequestSchema = z.object({
  provider: z.enum(NOTIFICATION_PUSH_PROVIDERS),
  deviceType: z.enum(NOTIFICATION_PUSH_DEVICE_TYPES),
  deviceId: z.string().min(1),
  address: z.string().min(1),
  subscription: z.record(z.string(), z.unknown()).default({}),
  userAgent: z.string().optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional().nullable(),
});

const UnregisterPushEndpointRequestSchema = z.object({
  provider: z.enum(NOTIFICATION_PUSH_PROVIDERS),
  deviceId: z.string().min(1),
});

@injectable()
export class NotificationsController {
  constructor(
    @inject(NotificationTypes.NotificationAppService)
    private readonly notificationAppService: NotificationAppService,
    @inject(NotificationTypes.NotificationPreferenceAppService)
    private readonly notificationPreferenceAppService: NotificationPreferenceAppService,
    @inject(NotificationTypes.NotificationPushEndpointAppService)
    private readonly notificationPushEndpointAppService: NotificationPushEndpointAppService,
    @inject(CoreTypes.UserEventStore)
    private readonly userEventStore: UserEventStore,
    @inject(CoreTypes.MetricsService)
    private readonly metricsService: MetricsService,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async getPushConfig(_req: AuthenticatedRequest, res: Response) {
    const config = await this.notificationPushEndpointAppService.getPushConfig();
    res.status(200).json(config);
  }

  async listPushEndpoints(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const endpoints = await this.notificationPushEndpointAppService.listEndpoints(req.userId);
    this.loggerService.info('[NotificationsController] Listed push endpoints', {
      userHash: hashTelemetryIdentifier(req.userId),
      endpointCount: endpoints.length,
      providers: Array.from(new Set(endpoints.map((endpoint) => endpoint.provider))).sort(),
    });
    res.status(200).json({ endpoints });
  }

  async registerPushEndpoint(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const parsed = RegisterPushEndpointRequestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      this.loggerService.warn('[NotificationsController] Push endpoint registration validation failed', {
        userHash: hashTelemetryIdentifier(req.userId),
        error: parsed.error.flatten(),
      });
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    try {
      this.loggerService.info('[NotificationsController] Registering push endpoint', {
        userHash: hashTelemetryIdentifier(req.userId),
        ...this.buildPushEndpointLogContext(parsed.data),
      });

      const endpoint = await this.notificationPushEndpointAppService.registerEndpoint({
        userId: req.userId,
        ...parsed.data,
      });

      this.loggerService.info('[NotificationsController] Registered push endpoint', {
        userHash: hashTelemetryIdentifier(req.userId),
        endpointHash: hashTelemetryIdentifier(endpoint.id),
        status: endpoint.status,
        ...this.buildPushEndpointLogContext(endpoint),
      });

      res.status(201).json(endpoint);
    } catch (error) {
      this.loggerService.warn('[NotificationsController] Failed to register push endpoint', {
        userHash: hashTelemetryIdentifier(req.userId),
        ...this.buildPushEndpointLogContext(parsed.data),
        error: error instanceof Error ? error.message : String(error),
      });
      res.status(500).json({ error: 'Failed to register push endpoint' });
    }
  }

  async unregisterPushEndpoint(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const endpointId = req.params.endpointId;

    if (!endpointId || Array.isArray(endpointId)) {
      res.status(400).json({ error: 'endpointId is required' });
      return;
    }

    const deleted = await this.notificationPushEndpointAppService.unregisterEndpoint(req.userId, endpointId);

    if (!deleted) {
      this.loggerService.warn('[NotificationsController] Push endpoint not found during unregister', {
        userHash: hashTelemetryIdentifier(req.userId),
        endpointHash: hashTelemetryIdentifier(endpointId),
      });
      res.status(404).json({ error: 'Push endpoint not found' });
      return;
    }

    this.loggerService.info('[NotificationsController] Unregistered push endpoint by id', {
      userHash: hashTelemetryIdentifier(req.userId),
      endpointHash: hashTelemetryIdentifier(endpointId),
    });

    res.status(204).send();
  }

  async unregisterPushEndpointByDevice(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const parsed = UnregisterPushEndpointRequestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      this.loggerService.warn('[NotificationsController] Push endpoint device unregister validation failed', {
        userHash: hashTelemetryIdentifier(req.userId),
        error: parsed.error.flatten(),
      });
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const deletedCount = await this.notificationPushEndpointAppService.unregisterEndpointByDevice(req.userId, parsed.data.provider, parsed.data.deviceId);
    this.loggerService.info('[NotificationsController] Unregistered push endpoints by device', {
      userHash: hashTelemetryIdentifier(req.userId),
      provider: parsed.data.provider,
      deviceHash: hashTelemetryIdentifier(parsed.data.deviceId),
      deletedCount,
    });
    res.status(200).json({ deletedCount });
  }

  private buildPushEndpointLogContext(endpoint: {
    provider: string;
    deviceType: string;
    deviceId: string;
    metadata?: Record<string, unknown> | null;
  }) {
    return {
      provider: endpoint.provider,
      deviceType: endpoint.deviceType,
      deviceHash: hashTelemetryIdentifier(endpoint.deviceId),
      metadataKeys: endpoint.metadata ? Object.keys(endpoint.metadata).sort() : [],
    };
  }

  async getNotificationPreferences(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const preferences = await this.notificationPreferenceAppService.getPreferences(req.userId);
    res.status(200).json(preferences);
  }

  async updateNotificationPreferences(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const parsed = UpdateNotificationPreferencesRequestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const preferences = await this.notificationPreferenceAppService.updatePreferences(req.userId, parsed.data);
    this.loggerService.info('[NotificationsController] Updated notification preferences', {
      userId: req.userId,
      requestedCategories: parsed.data.categories,
      effectiveCategories: preferences.categories,
    });
    res.status(200).json(preferences);
  }

  async listNotifications(req: AuthenticatedRequest, res: Response) {
    const hydrationStartedAt = Date.now();
    const client = resolveRequestClientClass(req);
    const userHash = hashTelemetryIdentifier(req.userId ?? null);
    let resultTag: 'success' | 'error' = 'success';
    let hydratedCount = 0;
    let unreadCount = 0;
    let returnedCursor = 0;

    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      const includeArchived = req.query.includeArchived === "true";
      const limit = typeof req.query.limit === "string" ? Number(req.query.limit) : undefined;
      const userEventCursor = await this.userEventStore.getLatestSequence(req.userId, 'notification');
      returnedCursor = userEventCursor;
      const result = await this.notificationAppService.listNotifications(req.userId, {
        includeArchived,
        ...(Number.isFinite(limit) ? { limit } : {}),
      });

      hydratedCount = result.notifications.length;
      unreadCount = result.unreadCount;

      this.loggerService.info('[NotificationsController] Completed shell hydration', {
        client,
        domain: 'notification',
        hydratedCount,
        unreadCount,
        returnedCursor,
        durationMs: Date.now() - hydrationStartedAt,
        userHash,
        result: 'success',
      });

      res.status(200).json({
        notifications: result.notifications,
        unreadCount: result.unreadCount,
        continuation: {
          userEvents: {
            cursor: userEventCursor,
          },
        },
      });
    } catch (error) {
      resultTag = 'error';
      this.loggerService.error('[NotificationsController] Notification shell hydration failed', {
        client,
        domain: 'notification',
        hydratedCount,
        unreadCount,
        returnedCursor,
        durationMs: Date.now() - hydrationStartedAt,
        userHash,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    } finally {
      this.metricsService.recordHistogram('shell_hydration_duration_ms', Date.now() - hydrationStartedAt, {
        client,
        domain: 'notification',
        result: resultTag,
      });
    }
  }

  async getNotification(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const notificationId = this.getNotificationId(req, res);
    if (!notificationId) {
      return;
    }

    const notification = await this.notificationAppService.getNotification(req.userId, notificationId);

    if (!notification) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }

    res.status(200).json(notification);
  }

  async createNotification(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const parsed = CreateNotificationRequestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const notification = await this.notificationAppService.createNotification({
      userId: req.userId,
      ...parsed.data,
    });

    res.status(201).json(notification);
  }

  async updateNotification(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const parsed = UpdateNotificationRequestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.flatten() });
      return;
    }

    const notificationId = this.getNotificationId(req, res);
    if (!notificationId) {
      return;
    }

    const notification = await this.notificationAppService.updateNotification(req.userId, notificationId, parsed.data);

    if (!notification) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }

    res.status(200).json(notification);
  }

  async markNotificationRead(req: AuthenticatedRequest, res: Response) {
    await this.updateReadState(req, res, true);
  }

  async markAllNotificationsRead(req: AuthenticatedRequest, res: Response) {
    const startedAt = Date.now();
    const client = resolveRequestClientClass(req);
    const userHash = hashTelemetryIdentifier(req.userId ?? null);

    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    try {
      const result = await this.notificationAppService.markAllNotificationsRead(req.userId);
      this.metricsService.incrementCounter('notifications_mark_all_read_total', 1, {
        client,
        result: 'success',
      });
      this.loggerService.info('[NotificationsController] Completed mark-all-read mutation', {
        client,
        domain: 'notification',
        action: 'mark_all_read',
        updatedCount: result.updatedCount,
        unreadCount: result.unreadCount,
        durationMs: Date.now() - startedAt,
        userHash,
        result: 'success',
      });
      res.status(200).json(result);
    } catch (error) {
      this.metricsService.incrementCounter('notifications_mark_all_read_total', 1, {
        client,
        result: 'error',
      });
      this.loggerService.error('[NotificationsController] Mark-all-read mutation failed', {
        client,
        domain: 'notification',
        action: 'mark_all_read',
        durationMs: Date.now() - startedAt,
        userHash,
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  async markNotificationUnread(req: AuthenticatedRequest, res: Response) {
    await this.updateReadState(req, res, false);
  }

  async archiveNotification(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const notificationId = this.getNotificationId(req, res);
    if (!notificationId) {
      return;
    }

    const notification = await this.notificationAppService.archiveNotification(req.userId, notificationId);

    if (!notification) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }

    res.status(200).json(notification);
  }

  async deleteNotification(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const notificationId = this.getNotificationId(req, res);
    if (!notificationId) {
      return;
    }

    const notification = await this.notificationAppService.deleteNotification(req.userId, notificationId);

    if (!notification) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }

    res.status(204).send();
  }

  private async updateReadState(req: AuthenticatedRequest, res: Response, read: boolean) {
    if (!req.userId) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    const notificationId = this.getNotificationId(req, res);
    if (!notificationId) {
      return;
    }

    const notification = read
      ? await this.notificationAppService.markNotificationRead(req.userId, notificationId)
      : await this.notificationAppService.markNotificationUnread(req.userId, notificationId);

    if (!notification) {
      res.status(404).json({ error: "Notification not found" });
      return;
    }

    res.status(200).json(notification);
  }

  private getNotificationId(req: AuthenticatedRequest, res: Response): string | null {
    const notificationId = req.params.notificationId;

    if (!notificationId || Array.isArray(notificationId)) {
      res.status(400).json({ error: 'notificationId is required' });
      return null;
    }

    return notificationId;
  }
}
