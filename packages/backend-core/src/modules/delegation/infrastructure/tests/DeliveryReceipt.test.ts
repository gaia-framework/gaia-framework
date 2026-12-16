import assert from 'node:assert/strict';
import type { TaskExecution } from '../../../../core/domain/models/tasks/TaskExecution.js';
import type { TaskDeliveryAttempt } from '../../../../core/domain/models/tasks/TaskDeliveryAttempt.js';
import { ReminderDelivery } from '../../../../core/application/services/tasks/ReminderDelivery.js';

const dueAt = Date.parse('2028-11-05T05:30:00.000Z');
const at = new Date(dueAt + 2000);
const execution: TaskExecution = {
  id: 'run',
  taskDefinitionId: 'task',
  userId: 'owner',
  messageId: 'message',
  status: 'completed',
  executionMode: 'message',
  deliveryChannels: ['conversation'],
  scheduledFor: new Date(dueAt),
  startedAt: at,
  createdAt: at,
  updatedAt: at,
  completedAt: at,
};
const receipt: TaskDeliveryAttempt = {
  id: 'receipt',
  taskExecutionId: 'run',
  channel: 'conversation',
  status: 'sent',
  attemptedAt: at,
  completedAt: at,
  createdAt: at,
  updatedAt: at,
};

describe('Independent reminder delivery evidence', () => {
  function inspect(runs: TaskExecution[], record: TaskDeliveryAttempt | null = receipt) {
    const service = new ReminderDelivery(
      { listExecutions: async () => runs },
      { getByExecutionAndChannel: async () => record },
    );
    return service.sentAt('owner', 'task', dueAt);
  }
  it('requires a unique completed message at the original instant, even across a repeated local hour', async () => {
    assert.equal(await inspect([execution]), at.toISOString());
    assert.equal(await inspect([]), undefined);
    assert.equal(await inspect([execution, execution]), undefined);
    for (const change of [
      { userId: 'other' },
      { taskDefinitionId: 'other' },
      { messageId: undefined },
      { scheduledFor: new Date(dueAt + 3600000) },
    ]) {
      assert.equal(await inspect([{ ...execution, ...change }]), undefined);
    }
  });
  it('never infers delivery from a completed job alone or a receipt for another channel', async () => {
    assert.equal(await inspect([execution], null), undefined);
    assert.equal(await inspect([execution], { ...receipt, status: 'outcome_unknown' }), undefined);
    assert.equal(await inspect([execution], { ...receipt, taskExecutionId: 'other' }), undefined);
    assert.equal(await inspect([execution], { ...receipt, channel: 'email' }), undefined);
  });
});
