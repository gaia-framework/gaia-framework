import { strict as assert } from 'node:assert';
import { expect } from 'chai';
import type { TaskDefinition } from '../../../core/domain/models/tasks/TaskDefinition.js';
import type { Assignment, Step } from '../domain/Assignment.js';
import { Reminder } from './Reminder.js';

const owner = 'account';
const now = '2027-11-07T04:00:00.000Z';
const label = 'remind 2027-11-07T01:30:00-05:00 Check the agenda';

function fixture(allowRecovery = true) {
  const step: Step = { kind: 'remind', label, status: 'running', authorizedAt: now, detail: '' };
  const assignment: Assignment = {
    id: '9efab975-57c6-4a80-baef-cad99165c1ec',
    objective: 'Review the appointment',
    permission: 'review',
    status: 'running',
    createdAt: now,
    updatedAt: now,
    expiresAt: '2027-11-08T00:00:00Z',
    revision: 2,
    steps: [step],
    events: [],
    detail: '',
    failures: 0,
    requests: [],
  };
  const effects: string[] = [];
  const records = new Map<string, TaskDefinition>();
  const api = new Reminder(
    {
      async createTask(userId, input, context) {
        const id = context?.reservedId;
        assert(id && input.schedule.dueAt && input.conversationRoutingPolicy);
        const dueAt = new Date(input.schedule.dueAt);
        const task: TaskDefinition = {
          id,
          userId,
          triggerType: 'schedule',
          executionMode: input.executionMode,
          status: 'active',
          conversationRoutingPolicy: input.conversationRoutingPolicy,
          deliveryChannels: input.deliveryChannels,
          schedule: { dueAt, timezone: input.schedule.timezone! },
          payload: input.payload,
          nextTriggerAt: dueAt,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        };
        records.set(id, task);
        effects.push('create');
        return task;
      },
      async getTask(id) {
        return records.get(id) ?? null;
      },
      async recoverReservedTask(id) {
        effects.push('recover');
        return records.get(id) ?? null;
      },
      async cancelTask(id) {
        effects.push('cancel');
        records.delete(id);
      },
    },
    () => Date.parse(now),
    async () => allowRecovery,
  );
  return { api, assignment, step, records, effects };
}

describe('Delegated personal reminders', () => {
  it('previews the exact instant and requires an approved, future personal message', async () => {
    const { api, assignment, step, effects } = fixture();
    const preview = await api.preview(owner, {}, label);
    expect(preview).to.include('dedicated conversation').and.include('2027-11-07T06:30:00.000Z');
    await assert.rejects(api.preview(owner, { projectId: 'p' }, label));
    await assert.rejects(api.preview(owner, { assistantId: 'a' }, label));
    await assert.rejects(api.preview(owner, {}, 'remind 2027-11-07T01:30:00 Check the agenda'));
    await assert.rejects(api.preview(owner, {}, 'remind ' + now + ' Already late'));
    delete step.authorizedAt;
    await assert.rejects(api.dispatch(owner, assignment, step));
    expect(effects).to.deep.equal([]);
  });

  it('keeps recovery read-only during a restore fence', async () => {
    const { api, assignment, step, effects } = fixture(false);
    const id = await api.dispatch(owner, assignment, step);
    assert.equal(await api.receipt(owner, assignment, step), undefined);
    step.executionId = id;
    assert.equal(await api.receipt(owner, assignment, step), id);
    assert.deepEqual(effects, ['create']);
  });
  it('recovers a lost scheduler receipt without creating a second task or inferring delivery', async () => {
    const { api, assignment, step, records, effects } = fixture();
    expect(await api.receipt(owner, assignment, step)).to.equal(undefined);
    const id = await api.dispatch(owner, assignment, step);
    const task = records.get(id)!;
    expect(task.deliveryChannels).to.deep.equal(['conversation']);
    expect(task.payload).to.deep.equal({
      kind: 'message',
      content: [{ type: 'text', text: 'Check the agenda' }],
    });
    expect(await api.dispatch(owner, assignment, step)).to.equal(id);
    expect(effects).to.deep.equal(['create', 'recover']);
    expect(await api.inspect(owner, id)).to.equal('completed');
    expect(await api.inspect('other', id)).to.equal('unknown');
    await api.cancel('other', id);
    expect(records.has(id)).to.equal(true);
    task.status = 'paused';
    expect(await api.inspect(owner, id)).to.equal('needs_attention');
    await api.cancel(owner, id);
    expect(await api.inspect(owner, id)).to.equal('unknown');
  });

  it('does not wake up, replace or claim a task changed by its owner', async () => {
    const { api, assignment, step, records, effects } = fixture();
    const id = await api.dispatch(owner, assignment, step);
    records.get(id)!.schedule.dueAt = new Date('2027-11-07T05:30:00Z');
    await assert.rejects(api.receipt(owner, assignment, step));
    await assert.rejects(api.dispatch(owner, assignment, step));
    await api.cancel(owner, id, step.label);
    expect(records.has(id)).to.equal(true);
    expect(await api.inspect(owner, id)).to.equal('unknown');
    expect(effects).to.deep.equal(['create']);
  });

  it('accepts a selected reminder only when the final step is its sole effect', async () => {
    const { api, assignment, step, effects } = fixture();
    assignment.permission = 'selected';
    assignment.steps.push({ ...step, kind: 'manual' });
    await assert.rejects(api.dispatch(owner, assignment, step));
    assignment.steps = [{ ...step, kind: 'workflow' }, step];
    await assert.rejects(api.dispatch(owner, assignment, step));
    assignment.steps = [{ ...step, kind: 'manual', status: 'confirmed' }, step];
    const id = await api.dispatch(owner, assignment, step);
    await api.cancel(owner, id, step.label);
    expect(effects).to.deep.equal(['create', 'cancel']);
  });
});
