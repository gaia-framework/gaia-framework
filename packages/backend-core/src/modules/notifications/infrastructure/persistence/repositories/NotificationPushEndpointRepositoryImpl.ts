import { inject, injectable } from 'inversify';
import type {
  NotificationPushEndpoint,
  RegisterNotificationPushEndpointInput,
} from '../../../domain/models/Notification.js';
import type { NotificationPushEndpointRepository } from '../../../domain/ports/repositories/NotificationPushEndpointRepository.js';
import type { NotificationPushEndpointDao } from '../dao/NotificationPushEndpointDao.js';
import NotificationTypes from '../../di/types.js';

@injectable()
export class NotificationPushEndpointRepositoryImpl implements NotificationPushEndpointRepository {
  constructor(
    @inject(NotificationTypes.NotificationPushEndpointDao)
    private readonly notificationPushEndpointDao: NotificationPushEndpointDao,
  ) {}

  listForUser(userId: string): Promise<NotificationPushEndpoint[]> {
    return this.notificationPushEndpointDao.listForUser(userId);
  }

  listActiveForUser(userId: string): Promise<NotificationPushEndpoint[]> {
    return this.notificationPushEndpointDao.listActiveForUser(userId);
  }

  upsert(input: RegisterNotificationPushEndpointInput): Promise<NotificationPushEndpoint> {
    return this.notificationPushEndpointDao.upsert(input);
  }

  deleteByIdForUser(userId: string, endpointId: string): Promise<boolean> {
    return this.notificationPushEndpointDao.deleteByIdForUser(userId, endpointId);
  }

  deleteByDeviceForUser(userId: string, provider: NotificationPushEndpoint['provider'], deviceId: string): Promise<number> {
    return this.notificationPushEndpointDao.deleteByDeviceForUser(userId, provider, deviceId);
  }

  markSuccessfulDelivery(endpointId: string, deliveredAt: Date): Promise<void> {
    return this.notificationPushEndpointDao.markSuccessfulDelivery(endpointId, deliveredAt);
  }

  markDeliveryFailure(endpointId: string, failedAt: Date, reason: string, disableAfterFailureCount: number): Promise<void> {
    return this.notificationPushEndpointDao.markDeliveryFailure(endpointId, failedAt, reason, disableAfterFailureCount);
  }
}
