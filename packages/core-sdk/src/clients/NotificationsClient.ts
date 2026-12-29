import { querySuffix } from './querySuffix';
import { Transport } from '../transport';
import type {
  CreateNotificationRequest,
  ListNotificationsRequest,
  ListNotificationsResponse,
  MarkAllNotificationsReadResponse,
  Notification,
  NotificationPushConfig,
  NotificationPushEndpoint,
  NotificationPreferences,
  RegisterNotificationPushEndpointRequest,
  UpdateNotificationPreferencesRequest,
} from '../models/notifications';

export class NotificationsClient {
  constructor(protected readonly transport: Transport) {}

  async getPushConfig(token?: string): Promise<NotificationPushConfig> {
    const response = await this.transport.request('/notifications/push/config', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load notification push config: ${response.status}`);
    }

    return await response.json();
  }

  async listPushEndpoints(token?: string): Promise<{ endpoints: NotificationPushEndpoint[] }> {
    const response = await this.transport.request('/notifications/push/endpoints', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load notification push endpoints: ${response.status}`);
    }

    return await response.json();
  }

  async registerPushEndpoint(request: RegisterNotificationPushEndpointRequest, token?: string): Promise<NotificationPushEndpoint> {
    const response = await this.transport.request('/notifications/push/endpoints', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to register notification push endpoint: ${response.status}`);
    }

    return await response.json();
  }

  async unregisterPushEndpoint(endpointId: string, token?: string): Promise<void> {
    const response = await this.transport.request(`/notifications/push/endpoints/${endpointId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to unregister notification push endpoint: ${response.status}`);
    }
  }

  async unregisterPushEndpointByDevice(request: { provider: RegisterNotificationPushEndpointRequest['provider']; deviceId: string }, token?: string): Promise<{ deletedCount: number }> {
    const response = await this.transport.request('/notifications/push/endpoints/unregister', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to unregister notification push endpoint: ${response.status}`);
    }

    return await response.json();
  }

  async getNotificationPreferences(token?: string): Promise<NotificationPreferences> {
    const response = await this.transport.request('/notifications/preferences', {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load notification preferences: ${response.status}`);
    }

    return await response.json();
  }

  async updateNotificationPreferences(request: UpdateNotificationPreferencesRequest, token?: string): Promise<NotificationPreferences> {
    const response = await this.transport.request('/notifications/preferences', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to update notification preferences: ${response.status}`);
    }

    return await response.json();
  }

  async listNotifications(request: ListNotificationsRequest = {}): Promise<ListNotificationsResponse> {
    const params = new URLSearchParams();

    if (request.includeArchived !== undefined) {
      params.set('includeArchived', String(request.includeArchived));
    }

    if (request.limit !== undefined) {
      params.set('limit', String(request.limit));
    }

    const suffix = querySuffix(params.toString());
    const response = await this.transport.request(`/notifications${suffix}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load notifications: ${response.status}`);
    }

    return await response.json();
  }

  async getNotification(notificationId: string, token?: string): Promise<Notification> {
    const response = await this.transport.request(`/notifications/${notificationId}`, {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to load notification: ${response.status}`);
    }

    return await response.json();
  }

  async createNotification(request: CreateNotificationRequest, token?: string): Promise<Notification> {
    const response = await this.transport.request('/notifications', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to create notification: ${response.status}`);
    }

    return await response.json();
  }

  async updateNotification(notificationId: string, request: Partial<CreateNotificationRequest>, token?: string): Promise<Notification> {
    const response = await this.transport.request(`/notifications/${notificationId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to update notification: ${response.status}`);
    }

    return await response.json();
  }

  async markNotificationRead(notificationId: string, token?: string): Promise<Notification> {
    return this.postNotificationAction(notificationId, 'read', token);
  }

  async markAllNotificationsRead(token?: string): Promise<MarkAllNotificationsReadResponse> {
    const response = await this.transport.request('/notifications/read-all', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to read all notifications: ${response.status}`);
    }

    return await response.json();
  }

  async markNotificationUnread(notificationId: string, token?: string): Promise<Notification> {
    return this.postNotificationAction(notificationId, 'unread', token);
  }

  async archiveNotification(notificationId: string, token?: string): Promise<Notification> {
    return this.postNotificationAction(notificationId, 'archive', token);
  }

  async deleteNotification(notificationId: string, token?: string): Promise<void> {
    const response = await this.transport.request(`/notifications/${notificationId}`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to delete notification: ${response.status}`);
    }
  }

  private async postNotificationAction(notificationId: string, action: 'read' | 'unread' | 'archive', token?: string): Promise<Notification> {
    const response = await this.transport.request(`/notifications/${notificationId}/${action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    }, token);

    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || `Failed to ${action} notification: ${response.status}`);
    }

    return await response.json();
  }
}