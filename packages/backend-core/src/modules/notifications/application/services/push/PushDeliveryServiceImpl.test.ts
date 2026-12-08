import { expect } from 'chai';
import sinon from 'sinon';
import { PushDeliveryServiceImpl } from './PushDeliveryServiceImpl.js';
import type { NotificationPushEndpointRepository } from '../../../domain/ports/repositories/NotificationPushEndpointRepository.js';
import type { NotificationPreferenceAppService } from '../preferences/NotificationPreferenceAppService.js';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { PushDeliveryProvider } from '../../../domain/ports/services/PushDeliveryProvider.js';
import { createDefaultNotificationPreferences } from '../../../domain/models/NotificationPreference.js';
import type { Notification, NotificationPushEndpoint } from '../../../domain/models/Notification.js';
import type { UserSessionPresenceService } from '../../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';

const buildNotification = (overrides: Partial<Notification> = {}): Notification => ({
  id: 'notification-1',
  userId: 'user-1',
  type: 'scheduled_task.completed',
  title: 'Task completed',
  preview: 'The scheduled task completed successfully.',
  body: 'The scheduled task completed successfully.',
  priority: 'normal',
  read: false,
  archived: false,
  action: null,
  sourceType: null,
  sourceId: null,
  metadata: null,
  createdAt: new Date('2026-04-17T00:00:00.000Z'),
  updatedAt: new Date('2026-04-17T00:00:00.000Z'),
  readAt: null,
  archivedAt: null,
  ...overrides,
});

const buildEndpoint = (): NotificationPushEndpoint => ({
  id: 'endpoint-1',
  userId: 'user-1',
  provider: 'web_push',
  deviceType: 'browser',
  deviceId: 'browser-1',
  address: 'https://push.example.test/subscription',
  subscription: {
    endpoint: 'https://push.example.test/subscription',
    keys: {
      auth: 'auth',
      p256dh: 'p256dh',
    },
  },
  userAgent: 'test-agent',
  metadata: null,
  status: 'active',
  failureCount: 0,
  createdAt: new Date('2026-04-17T00:00:00.000Z'),
  updatedAt: new Date('2026-04-17T00:00:00.000Z'),
  lastSeenAt: new Date('2026-04-17T00:00:00.000Z'),
  lastDeliveredAt: null,
  lastFailureAt: null,
  lastFailureReason: null,
});

const buildPresenceService = () => ({
  recordSnapshot: sinon.stub().resolves(),
  listSnapshotsForUser: sinon.stub().resolves([]),
  removeSnapshot: sinon.stub().resolves(),
}) as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;

const buildMetricsService = () => ({
  incrementRouteRequest: sinon.stub(),
  incrementModelRequest: sinon.stub(),
  recordRequestDuration: sinon.stub(),
  incrementError: sinon.stub(),
  incrementActiveRequests: sinon.stub(),
  decrementActiveRequests: sinon.stub(),
  recordRequestSize: sinon.stub(),
  recordResponseSize: sinon.stub(),
  incrementCounter: sinon.stub(),
  recordHistogram: sinon.stub(),
  addUpDownCounter: sinon.stub(),
  setGauge: sinon.stub(),
}) as unknown as sinon.SinonStubbedInstance<MetricsService>;

describe('PushDeliveryServiceImpl', () => {
  it('skips delivery when the category push preference is disabled', async () => {
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([buildEndpoint()]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(createDefaultNotificationPreferences('user-1')),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = buildPresenceService();
    const metricsService = buildMetricsService();
    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification());

    sinon.assert.notCalled(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.notCalled(provider.deliver as sinon.SinonStub);
  });

  it('routes device-rule notifications through the device-rules push preference category', async () => {
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([buildEndpoint()]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(createDefaultNotificationPreferences('user-1')),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      buildPresenceService(),
      buildMetricsService(),
      [provider],
    );

    await service.deliverNotification(buildNotification({
      type: 'connected_device.event_rule.triggered',
    }));

    sinon.assert.calledOnce(notificationPreferenceAppService.getPreferences as sinon.SinonStub);
    sinon.assert.notCalled(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.notCalled(provider.deliver as sinon.SinonStub);
    sinon.assert.calledWithMatch(loggerService.info as sinon.SinonStub, sinon.match.string, {
      category: 'device_rules',
      notificationType: 'connected_device.event_rule.triggered',
    });
    sinon.assert.neverCalledWithMatch(loggerService.debug as sinon.SinonStub, sinon.match('no push category'));
  });

  it('delivers through the matching provider and records success', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.scheduled_tasks.push = true;
    const endpoint = buildEndpoint();
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([endpoint]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = buildPresenceService();
    const metricsService = buildMetricsService();
    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification());

    sinon.assert.calledOnce(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.calledOnce(provider.deliver as sinon.SinonStub);
    sinon.assert.calledOnce(notificationPushEndpointRepository.markSuccessfulDelivery as sinon.SinonStub);
    expect((notificationPushEndpointRepository.markSuccessfulDelivery as sinon.SinonStub).firstCall.args[0]).to.equal(endpoint.id);

    const watcherAlert = buildNotification({ type: 'watcher.match' });
    await service.deliverNotification(watcherAlert);
    sinon.assert.calledOnce(provider.deliver as sinon.SinonStub);

    preferences.categories.watchers.push = true;
    await service.deliverNotification(watcherAlert);
    sinon.assert.calledTwice(provider.deliver as sinon.SinonStub);

    const workflowAlert = buildNotification({ type: 'workflow.notification' });
    await service.deliverNotification(workflowAlert);
    sinon.assert.calledTwice(provider.deliver as sinon.SinonStub);

    preferences.categories.workflows.push = true;
    await service.deliverNotification(workflowAlert);
    sinon.assert.calledThrice(provider.deliver as sinon.SinonStub);
  });

  it('logs when no active push endpoints exist for the user', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.scheduled_tasks.push = true;
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const userSessionPresenceService = buildPresenceService();
    const metricsService = buildMetricsService();
    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [],
    );

    await service.deliverNotification(buildNotification());

    sinon.assert.calledOnce(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.calledOnce(loggerService.info as sinon.SinonStub);
    expect((loggerService.info as sinon.SinonStub).firstCall.args[0]).to.equal('[PushDeliveryService] No active push endpoints found for notification delivery');
  });

  it('suppresses conversation-response push when an active session is strongly engaged in the target conversation', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.conversation_responses.push = true;
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([buildEndpoint()]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub().resolves(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'browser-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conversation-1',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 10,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const metricsService = buildMetricsService();

    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification({
      type: 'conversation_response.completed',
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
      },
    }));

    sinon.assert.notCalled(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.notCalled(provider.deliver as sinon.SinonStub);
  });

  it('does not suppress conversation-response push for a different active conversation', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.conversation_responses.push = true;
    const endpoint = buildEndpoint();
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([endpoint]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub().resolves(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'browser-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conversation-2',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 10,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const metricsService = buildMetricsService();

    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification({
      type: 'conversation_response.completed',
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
      },
    }));

    sinon.assert.calledOnce(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.calledOnce(provider.deliver as sinon.SinonStub);
  });

  it('does not suppress conversation-response push when the matching web session is inactive', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.conversation_responses.push = true;
    const endpoint = buildEndpoint();
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([endpoint]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub().resolves(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'browser-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'inactive',
          activeConversationId: 'conversation-1',
          visibilityState: 'visible',
          hasFocus: false,
          lastInteractionAt: new Date(),
          seq: 10,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const metricsService = buildMetricsService();

    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification({
      type: 'conversation_response.completed',
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
      },
    }));

    sinon.assert.calledOnce(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.calledOnce(provider.deliver as sinon.SinonStub);
  });

  it('suppresses tool-approval push when an active session is strongly engaged in the target conversation', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.tool_approvals.push = true;
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([buildEndpoint()]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub().resolves(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'browser-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conversation-1',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 10,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const metricsService = buildMetricsService();
    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification({
      type: 'tool_approval.required',
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
        data: {
          runId: 'run-1',
          approvalRequestId: 'approval-1',
        },
      },
    }));

    sinon.assert.notCalled(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.notCalled(provider.deliver as sinon.SinonStub);
    sinon.assert.calledWith(metricsService.incrementCounter as sinon.SinonStub, 'notifications_presence_suppressed_total');
  });

  it('delivers tool-approval push when the user enabled the category and is not active in the target conversation', async () => {
    const preferences = createDefaultNotificationPreferences('user-1');
    preferences.categories.tool_approvals.push = true;
    const endpoint = buildEndpoint();
    const notificationPushEndpointRepository = {
      listActiveForUser: sinon.stub().resolves([endpoint]),
      markSuccessfulDelivery: sinon.stub().resolves(),
      markDeliveryFailure: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<NotificationPushEndpointRepository>;
    const notificationPreferenceAppService = {
      getPreferences: sinon.stub().resolves(preferences),
    } as unknown as sinon.SinonStubbedInstance<NotificationPreferenceAppService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const provider = {
      provider: 'web_push',
      deliver: sinon.stub().resolves({ outcome: 'delivered' }),
    } as unknown as sinon.SinonStubbedInstance<PushDeliveryProvider>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub().resolves(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'browser-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conversation-2',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 10,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub().resolves(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const metricsService = buildMetricsService();
    const service = new PushDeliveryServiceImpl(
      notificationPushEndpointRepository,
      notificationPreferenceAppService,
      loggerService,
      userSessionPresenceService,
      metricsService,
      [provider],
    );

    await service.deliverNotification(buildNotification({
      type: 'tool_approval.required',
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
        data: {
          runId: 'run-1',
          approvalRequestId: 'approval-1',
        },
      },
    }));

    sinon.assert.calledOnce(notificationPushEndpointRepository.listActiveForUser as sinon.SinonStub);
    sinon.assert.calledOnce(provider.deliver as sinon.SinonStub);
    sinon.assert.calledOnceWithExactly(notificationPushEndpointRepository.markSuccessfulDelivery as sinon.SinonStub, endpoint.id, sinon.match.date);
  });
});
