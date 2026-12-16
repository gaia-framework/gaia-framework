import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import type { TaskDefinitionService } from '../../../core/application/services/tasks/TaskDefinitionService.js';
import type { TaskDefinition } from '../../../core/domain/models/tasks/TaskDefinition.js';
import { AppError } from '../../../shared/types/errorTypes.js';
import { effect, type Assignment, type Scope, type Step } from '../domain/Assignment.js';

const invalid = () => new AppError(400, 'Choose a future personal reminder with a time zone and a message.');
const changed = () =>
  new AppError(409, 'Reminder details changed. Review Activity and Tasks before continuing.');
const timestamp = z.iso.datetime({ offset: true });

function reminder(scope: Scope, label: string) {
  const match = /^remind ([^ ]+) ([^\r\n]+)$/.exec(label);
  if (!match || scope.projectId || scope.assistantId || label.length > 240) throw invalid();
  const instant = timestamp.safeParse(match[1]);
  const text = match[2].trim();
  if (!instant.success || !text) throw invalid();
  const dueAt = new Date(instant.data);
  if (!Number.isFinite(dueAt.getTime())) throw invalid();
  return { dueAt, text };
}

function reservation(owner: string, assignment: Assignment, step: Step) {
  const index = assignment.steps.indexOf(step);
  if (index < 0 || !step.authorizedAt || step.kind !== 'remind') throw changed();
  const single =
    assignment.permission === 'selected' &&
    assignment.steps.at(-1) === step &&
    assignment.steps.filter(effect).length === 1;
  if (assignment.permission !== 'review' && !single) throw changed();
  const id = uuid(JSON.stringify(['gaia/delegation/reminder/v1', owner, assignment.id, index]), uuid.URL);
  return { ...reminder(assignment, step.label), id, owner };
}

function isOneTime(task: TaskDefinition) {
  return (
    task.executionMode === 'message' &&
    task.conversationRoutingPolicy === 'dedicated_conversation' &&
    task.deliveryChannels.length === 1 &&
    task.deliveryChannels[0] === 'conversation' &&
    !task.schedule.recurrenceRule &&
    task.schedule.timezone === 'UTC' &&
    !!task.schedule.dueAt
  );
}

function matches(task: TaskDefinition, expected: ReturnType<typeof reservation>) {
  if (!isOneTime(task) || task.id !== expected.id || task.userId !== expected.owner) return false;
  const payload = task.payload;
  if (payload.kind !== 'message' || payload.content.length !== 1) return false;
  const item = payload.content[0];
  return (
    item.type === 'text' &&
    item.text === expected.text &&
    task.schedule.dueAt?.getTime() === expected.dueAt.getTime()
  );
}

/** Owner-reviewed, personal message tasks. A scheduler receipt is not a delivery receipt. */
export class Reminder {
  constructor(
    private readonly tasks: Pick<
      TaskDefinitionService,
      'createTask' | 'getTask' | 'recoverReservedTask' | 'cancelTask'
    >,
    private readonly clock = Date.now,
    private readonly mayRecover: (owner: string) => Promise<boolean> = async () => true,
  ) {}

  async preview(_owner: string, scope: Scope, label: string): Promise<string> {
    const { dueAt, text } = reminder(scope, label);
    if (dueAt.getTime() <= this.clock()) throw invalid();
    return 'Schedule one reminder in a dedicated conversation at ' + dueAt.toISOString() + ' · ' + text;
  }

  async dispatch(owner: string, assignment: Assignment, step: Step): Promise<string> {
    const expected = reservation(owner, assignment, step);
    if (step.status !== 'running' || expected.dueAt.getTime() <= this.clock()) throw changed();
    const existing = await this.receipt(owner, assignment, step);
    if (existing) return existing;
    const scheduled = await this.tasks.createTask(
      owner,
      {
        executionMode: 'message',
        conversationRoutingPolicy: 'dedicated_conversation',
        deliveryChannels: ['conversation'],
        schedule: { dueAt: expected.dueAt, timezone: 'UTC' },
        payload: { kind: 'message', content: [{ type: 'text', text: expected.text }] },
      },
      { reservedId: expected.id },
    );
    if (!matches(scheduled, expected)) throw changed();
    return expected.id;
  }

  async receipt(owner: string, assignment: Assignment, step: Step): Promise<string | undefined> {
    const expected = reservation(owner, assignment, step);
    const found = await this.tasks.getTask(expected.id, owner);
    if (!found) return undefined;
    if (!matches(found, expected)) throw changed();
    // Recover a lost scheduler wakeup after persistence. Never dispatch a second task.
    if (!step.executionId && found.status === 'active' && this.tasks.recoverReservedTask) {
      if (!(await this.mayRecover(owner))) return undefined;
      const recovered = await this.tasks.recoverReservedTask(expected.id, owner);
      if (!recovered || !matches(recovered, expected)) throw changed();
    }
    return expected.id;
  }

  async inspect(owner: string, id: string): Promise<string> {
    const task = await this.tasks.getTask(id, owner);
    if (!task || task.userId !== owner || task.id !== id || !isOneTime(task)) return 'unknown';
    if (task.status === 'active') {
      return task.nextTriggerAt.getTime() === task.schedule.dueAt?.getTime() ? 'completed' : 'unknown';
    }
    return task.status === 'paused' ? 'needs_attention' : task.status;
  }

  async cancel(owner: string, id: string, approvedLabel?: string): Promise<void> {
    const task = await this.tasks.getTask(id, owner);
    if (!task || task.userId !== owner || task.id !== id || !isOneTime(task)) return;
    if (task.status !== 'active' && task.status !== 'paused') return;
    if (approvedLabel && !matches(task, { ...reminder({}, approvedLabel), id, owner })) return;
    await this.tasks.cancelTask(id, owner);
  }
}
