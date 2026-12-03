import sinon from 'sinon';
import { ToolApprovalNotificationServiceImpl } from './ToolApprovalNotificationServiceImpl.js';
import type { NotificationAppService } from './NotificationAppService.js';
import type { NotificationRepository } from '../../../domain/ports/repositories/NotificationRepository.js';
import type { LoggerService } from '../../../../../core/domain/ports/services/LoggerService.js';
import type { MetricsService } from '../../../../../core/domain/ports/metrics/MetricsService.js';
import type { UserSessionPresenceService } from '../../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';

describe('ToolApprovalNotificationServiceImpl', () => {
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

  const buildService = (overrides: {
    existingNotification?: any;
    presenceSnapshots?: any[];
  } = {}) => {
    const notificationAppService = {
      createNotification: sinon.stub().resolves({ id: 'notification-1' }),
      archiveNotification: sinon.stub().resolves({ id: 'notification-1' }),
    } as unknown as sinon.SinonStubbedInstance<NotificationAppService>;
    const notificationRepository = {
      getActiveBySourceForUser: sinon.stub().resolves(overrides.existingNotification ?? null),
    } as unknown as sinon.SinonStubbedInstance<NotificationRepository>;
    const userSessionPresenceService = {
      recordSnapshot: sinon.stub(),
      listSnapshotsForUser: sinon.stub().resolves(overrides.presenceSnapshots ?? []),
      removeSnapshot: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserSessionPresenceService>;
    const loggerService = {
      info: sinon.stub(),
      warn: sinon.stub(),
      debug: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    const metricsService = buildMetricsService();

    return {
      service: new ToolApprovalNotificationServiceImpl(
        notificationAppService,
        notificationRepository,
        userSessionPresenceService,
        metricsService,
        loggerService,
      ),
      notificationAppService,
      notificationRepository,
    };
  };

  afterEach(() => {
    sinon.restore();
  });

  it('creates an approval notification when the user is away from the conversation', async () => {
    const { service, notificationAppService } = buildService({
      presenceSnapshots: [{
        userId: 'user-1',
        deviceId: 'device-1',
        sessionId: 'session-1',
        platform: 'web',
        clientClass: 'web',
        appState: 'foreground',
        activeConversationId: 'other-conv',
        visibilityState: 'visible',
        hasFocus: true,
        lastInteractionAt: new Date(),
        seq: 1,
        serverSeenAt: new Date(),
      }],
    });

    await service.notifyApprovalRequired({
      userId: 'user-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      approvalRequestId: 'approval-1',
      summary: 'Approve tool action',
      gatedToolCalls: [{ toolName: 'send_email', displayName: 'Send email' }],
    });

    sinon.assert.calledOnce(notificationAppService.createNotification as sinon.SinonStub);
    sinon.assert.calledWithMatch(notificationAppService.createNotification as sinon.SinonStub, sinon.match({
      userId: 'user-1',
      type: 'tool_approval.required',
      title: 'Approval needed',
      priority: 'high',
      sourceType: 'run_approval',
      sourceId: 'approval-1',
      action: {
        type: 'open_conversation',
        targetId: 'conv-1',
        label: 'Review approval',
        data: {
          runId: 'run-1',
          approvalRequestId: 'approval-1',
        },
      },
      metadata: {
        conversationId: 'conv-1',
        runId: 'run-1',
        approvalRequestId: 'approval-1',
        gatedToolCount: 1,
        toolNames: ['Send email'],
      },
    }));
  });

  it('suppresses notification creation when the user is strongly engaged with the same conversation', async () => {
    const { service, notificationAppService } = buildService({
      presenceSnapshots: [{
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
        seq: 1,
        serverSeenAt: new Date(),
      }],
    });

    await service.notifyApprovalRequired({
      userId: 'user-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      approvalRequestId: 'approval-1',
    });

    sinon.assert.notCalled(notificationAppService.createNotification as sinon.SinonStub);
  });

  it('does not create duplicate active notifications for the same approval request', async () => {
    const { service, notificationAppService } = buildService({
      existingNotification: { id: 'notification-existing' },
    });

    await service.notifyApprovalRequired({
      userId: 'user-1',
      conversationId: 'conv-1',
      runId: 'run-1',
      approvalRequestId: 'approval-1',
    });

    sinon.assert.notCalled(notificationAppService.createNotification as sinon.SinonStub);
  });

  it('archives the active notification when the approval is resolved', async () => {
    const { service, notificationAppService } = buildService({
      existingNotification: { id: 'notification-1' },
    });

    await service.resolveApprovalNotification({
      userId: 'user-1',
      approvalRequestId: 'approval-1',
      decision: 'approved',
    });

    sinon.assert.calledOnceWithExactly(
      notificationAppService.archiveNotification as sinon.SinonStub,
      'user-1',
      'notification-1',
    );
  });
});
