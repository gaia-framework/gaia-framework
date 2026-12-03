import { expect } from 'chai';
import nodeMocksHttp from 'node-mocks-http';
import sinon from 'sinon';
import type { MetricsService } from '../../../../../../core/domain/ports/metrics/MetricsService.js';
import type { UserEventStore } from '../../../../../../core/domain/ports/repositories/users/UserEventStore.js';
import type { LoggerService } from '../../../../../../core/domain/ports/services/LoggerService.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import type { NotificationAppService } from '../../../../application/services/notifications/NotificationAppService.js';
import type { NotificationPreferenceAppService } from '../../../../application/services/preferences/NotificationPreferenceAppService.js';
import type { NotificationPushEndpointAppService } from '../../../../application/services/push/NotificationPushEndpointAppService.js';
import { NotificationsController } from './NotificationsController.js';

describe('NotificationsController push endpoints', () => {
  it('defaults an omitted FCM subscription and never logs token material or raw identifiers', async () => {
    const registerEndpoint = sinon.stub().resolves({
      id: 'endpoint-private-id',
      userId: 'user-private-id',
      provider: 'fcm',
      deviceType: 'android',
      deviceId: 'device-private-id',
      address: 'fcm-registration-token-private-value',
      subscription: {},
      status: 'active',
      failureCount: 0,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      lastSeenAt: new Date('2026-01-01T00:00:00Z'),
    });
    const logger = { info: sinon.stub(), warn: sinon.stub() } as unknown as LoggerService;
    const controller = new NotificationsController(
      {} as NotificationAppService,
      {} as NotificationPreferenceAppService,
      { registerEndpoint } as unknown as NotificationPushEndpointAppService,
      {} as UserEventStore,
      {} as MetricsService,
      logger,
    );
    const req = nodeMocksHttp.createRequest({
      method: 'POST',
      body: {
        provider: 'fcm',
        deviceType: 'android',
        deviceId: 'device-private-id',
        address: 'fcm-registration-token-private-value',
        metadata: { client: 'gaia-android' },
      },
    }) as unknown as AuthenticatedRequest;
    req.userId = 'user-private-id';
    const res = nodeMocksHttp.createResponse();

    await controller.registerPushEndpoint(req, res);

    expect(res.statusCode).to.equal(201);
    sinon.assert.calledWithMatch(registerEndpoint, {
      userId: 'user-private-id',
      provider: 'fcm',
      deviceType: 'android',
      deviceId: 'device-private-id',
      address: 'fcm-registration-token-private-value',
      subscription: {},
    });
    const serializedLogs = JSON.stringify([
      ...(logger.info as sinon.SinonStub).args,
      ...(logger.warn as sinon.SinonStub).args,
    ]);
    expect(serializedLogs).not.to.include('fcm-registration-token-private-value');
    expect(serializedLogs).not.to.include('user-private-id');
    expect(serializedLogs).not.to.include('device-private-id');
    expect(serializedLogs).not.to.include('endpoint-private-id');
  });
});
