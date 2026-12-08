import { expect } from 'chai';
import type { Notification } from '../../../domain/models/Notification.js';
import { buildNotificationPushPayload } from './pushPayload.js';

const buildNotification = (overrides: Partial<Notification> = {}): Notification => ({
  id: 'notification-1',
  userId: 'user-1',
  type: 'tool_approval.required',
  title: 'Approval needed',
  preview: 'A tool call needs approval.',
  body: 'A tool call needs approval.',
  priority: 'high',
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

describe('buildNotificationPushPayload', () => {
  it('builds the workflow execution URL from a structured target', () => {
    const payload = buildNotificationPushPayload(buildNotification({
      type: 'workflow.notification',
      action: { type: 'open_workflow_run', targetId: 'run/42' },
    }));

    expect(payload.data.url).to.equal('/workflow-executions/run%2F42');
  });

  it('includes run and approval request query params for tool approval conversation links', () => {
    const payload = buildNotificationPushPayload(buildNotification({
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
        label: 'Review approval',
        data: {
          runId: 'run-1',
          approvalRequestId: 'approval-1',
        },
      },
    }));

    expect(payload.data).to.deep.equal({
      notificationId: 'notification-1',
      notificationType: 'tool_approval.required',
      url: '/conversations/conversation-1?runId=run-1&approvalRequestId=approval-1',
    });
  });

  it('keeps plain conversation links unchanged when no run metadata is present', () => {
    const payload = buildNotificationPushPayload(buildNotification({
      type: 'conversation_response.completed',
      action: {
        type: 'open_conversation',
        targetId: 'conversation-1',
      },
    }));

    expect(payload.data.url).to.equal('/conversations/conversation-1');
  });
});
