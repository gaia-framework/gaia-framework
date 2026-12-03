import sinon from 'sinon';
import { ConversationResponseNotificationServiceImpl } from './ConversationResponseNotificationServiceImpl.js';
import type { NotificationAppService } from './NotificationAppService.js';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { UserSessionPresenceService } from '../../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';

describe('ConversationResponseNotificationServiceImpl', () => {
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

  afterEach(() => {
    sinon.restore();
  });

  it('suppresses notification creation when the user is actively viewing the same conversation on web', async () => {
    const notificationAppService = {
      createNotification: sinon.stub().resolves({}),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'device-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conv-1',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 3,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const metricsService = buildMetricsService();

    const service = new ConversationResponseNotificationServiceImpl(
      notificationAppService,
      userSessionPresenceService,
      metricsService,
      loggerService,
    );

    await service.notifyCompletedResponse({
      userId: 'user-1',
      conversationId: 'conv-1',
      messageId: 'message-1',
      content: [{ type: 'text', text: 'Glad that landed' }],
    });

    sinon.assert.notCalled(notificationAppService.createNotification as sinon.SinonStub);
  });

  it('creates notification when the user is not actively engaged with the target conversation', async () => {
    const notificationAppService = {
      createNotification: sinon.stub().resolves({}),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'device-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'different-conv',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 3,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const metricsService = buildMetricsService();

    const service = new ConversationResponseNotificationServiceImpl(
      notificationAppService,
      userSessionPresenceService,
      metricsService,
      loggerService,
    );

    await service.notifyCompletedResponse({
      userId: 'user-1',
      conversationId: 'conv-1',
      messageId: 'message-1',
      content: [{ type: 'text', text: 'Glad that landed' }],
    });

    sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'conversation_response.completed',
      action: {
        type: 'open_conversation',
        targetId: 'conv-1',
      },
    }));
  });

  it('creates notification when the matching web session is inactive', async () => {
    const notificationAppService = {
      createNotification: sinon.stub().resolves({}),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'device-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'inactive',
          activeConversationId: 'conv-1',
          visibilityState: 'visible',
          hasFocus: false,
          lastInteractionAt: new Date(),
          seq: 3,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const metricsService = buildMetricsService();

    const service = new ConversationResponseNotificationServiceImpl(
      notificationAppService,
      userSessionPresenceService,
      metricsService,
      loggerService,
    );

    await service.notifyCompletedResponse({
      userId: 'user-1',
      conversationId: 'conv-1',
      messageId: 'message-1',
      content: [{ type: 'text', text: 'Glad that landed' }],
    });

    sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
  });

  it('creates notification when the matching web session is visible, not focused, and no longer recently interacted', async () => {
    const notificationAppService = {
      createNotification: sinon.stub().resolves({}),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'device-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conv-1',
          visibilityState: 'visible',
          hasFocus: false,
          lastInteractionAt: new Date(Date.now() - 11_000),
          seq: 3,
          serverSeenAt: new Date(),
        },
      ]),
      removeSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const metricsService = buildMetricsService();

    const service = new ConversationResponseNotificationServiceImpl(
      notificationAppService,
      userSessionPresenceService,
      metricsService,
      loggerService,
    );

    await service.notifyCompletedResponse({
      userId: 'user-1',
      conversationId: 'conv-1',
      messageId: 'message-1',
      content: [{ type: 'text', text: 'Glad that landed' }],
    });

    sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
  });

  it('creates notification when the matching same-conversation snapshot is stale', async () => {
    const notificationAppService = {
      createNotification: sinon.stub().resolves({}),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves([
        {
          userId: 'user-1',
          deviceId: 'device-1',
          sessionId: 'session-1',
          platform: 'web',
          clientClass: 'web',
          appState: 'foreground',
          activeConversationId: 'conv-1',
          visibilityState: 'visible',
          hasFocus: true,
          lastInteractionAt: new Date(),
          seq: 3,
          serverSeenAt: new Date(Date.now() - 6_000),
        },
      ]),
      removeSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const metricsService = buildMetricsService();

    const service = new ConversationResponseNotificationServiceImpl(
      notificationAppService,
      userSessionPresenceService,
      metricsService,
      loggerService,
    );

    await service.notifyCompletedResponse({
      userId: 'user-1',
      conversationId: 'conv-1',
      messageId: 'message-1',
      content: [{ type: 'text', text: 'Glad that landed' }],
    });

    sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
  });
});