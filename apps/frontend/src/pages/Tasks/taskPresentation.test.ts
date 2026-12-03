import { describe, expect, it } from 'vitest';
import type { ScheduledTask } from '@gaia-framework/browser-sdk';
import {
  createTaskFromForm,
  initialTaskForm,
  scheduleFromForm,
  scheduleLabel,
  updateTaskFromForm,
} from './taskPresentation';

export const taskFixture: ScheduledTask = {
  id: 'task-1',
  userId: 'owner',
  triggerType: 'schedule',
  executionMode: 'run',
  status: 'active',
  conversationRoutingPolicy: 'dedicated_conversation',
  deliveryChannels: ['conversation', 'email'],
  schedule: { dueAt: '2030-01-02T14:00:00.000Z', timezone: 'America/New_York' },
  nextTriggerAt: '2030-01-02T14:00:00.000Z',
  createdAt: '2030-01-01T12:00:00.000Z',
  updatedAt: '2030-01-01T12:00:00.000Z',
  payload: {
    kind: 'run',
    content: [
      { type: 'text', text: 'Summarize the notes' },
      { type: 'text', text: 'Use bullet points' },
    ],
    model: 'openai/test',
    instructions: 'Keep it short',
    settings: { reasoningEffort: 'low' },
    execution: { maxToolCallRounds: 3 },
    providerStreamingEnabled: false,
  },
};

describe('scheduled task form mapping', () => {
  it.each([
    ['2030-11-03T05:30:00Z', '2030-11-03T06:30:00Z'],
    ['2030-01-02T14:00:00.001Z', '2030-01-02T14:00:00.002Z'],
    ['2030-01-02T14:00:01Z', '2030-01-02T14:00:59Z'],
  ])('detects precise schedule changes hidden by local-time formatting: %s', (before, after) => {
    const original = { ...taskFixture, schedule: { ...taskFixture.schedule, dueAt: before } };
    const latest = { ...original, schedule: { ...original.schedule, dueAt: after } };
    const form = initialTaskForm(original);

    expect(initialTaskForm(latest).localDateTime).toBe(form.localDateTime);
    expect(() => updateTaskFromForm(original, { ...form, localDateTime: '2031-01-01T09:00' }, latest)).toThrow(
      'schedule changed elsewhere',
    );
    expect(updateTaskFromForm(original, { ...form, text: 'Only text changed' }, latest).schedule).toBeUndefined();
  });

  it('displays a saved date in its timezone, independently of the browser timezone', () => {
    expect(initialTaskForm(taskFixture).localDateTime).toBe('2030-01-02T09:00');
  });

  it('edits only the schedule without replacing an AI-created payload or delivery channels', () => {
    const form = { ...initialTaskForm(taskFixture), localDateTime: '2030-01-03T10:30' };

    expect(updateTaskFromForm(taskFixture, form)).toEqual({
      schedule: {
        localDateTime: '2030-01-03T10:30',
        timezone: 'America/New_York',
      },
    });
  });

  it('retains instructions, budgets and settings when changing prompt text', () => {
    const form = { ...initialTaskForm(taskFixture), text: 'Summarize tomorrow instead' };
    const update = updateTaskFromForm(taskFixture, form);

    expect(update.payload).toEqual({ ...taskFixture.payload, content: [{ type: 'text', text: form.text }] });
    expect(update.schedule).toBeUndefined();
  });

  it('keeps multipart text when changing only the model and leaves unchanged forms empty', () => {
    const form = initialTaskForm(taskFixture);

    expect(updateTaskFromForm(taskFixture, form)).toEqual({});
    expect(updateTaskFromForm(taskFixture, { ...form, model: 'openai/another' }).payload?.content).toEqual(
      taskFixture.payload.content,
    );
  });

  it('does not rewrite an existing custom recurrence', () => {
    const task = { ...taskFixture, schedule: { recurrenceRule: '0 */10 * * * *', timezone: 'UTC' } };

    expect(updateTaskFromForm(task, initialTaskForm(task))).toEqual({});
    expect(scheduleLabel(task)).toContain('0 */10 * * * *');
  });

  it('opens ordinary repeats as presets and ignores inactive date controls when editing', () => {
    const task = {
      ...taskFixture,
      schedule: { recurrenceRule: '0 30 9 * * 1-5', timezone: 'America/New_York' },
    };
    const form = initialTaskForm(task);

    expect(form.repeat).toBe('weekdays');
    expect(form.time).toBe('09:30');
    expect(updateTaskFromForm(task, { ...form, localDateTime: '2035-01-01T12:00' })).toEqual({});
  });

  it('maps supported repeat presets to strict six-field schedules', () => {
    const form = { ...initialTaskForm(), timezone: 'UTC', time: '09:30', weekday: '3' };

    expect(scheduleFromForm({ ...form, repeat: 'daily' }).recurrenceRule).toBe('0 30 9 * * *');
    expect(scheduleFromForm({ ...form, repeat: 'weekdays' }).recurrenceRule).toBe('0 30 9 * * 1-5');
    expect(scheduleFromForm({ ...form, repeat: 'weekly' }).recurrenceRule).toBe('0 30 9 * * 3');
  });

  it('creates a reminder in a dedicated conversation without AI settings', () => {
    const request = createTaskFromForm({ ...initialTaskForm(), text: 'Remember the notes' });

    expect(request.executionMode).toBe('message');
    expect(request.payload).toEqual({
      kind: 'message',
      content: [{ type: 'text', text: 'Remember the notes' }],
    });
    expect(request.conversationRoutingPolicy).toBe('dedicated_conversation');
  });

  it('creates AI work in a selected conversation without setting a global model default', () => {
    const request = createTaskFromForm({
      ...initialTaskForm(),
      kind: 'run',
      text: 'Prepare a summary',
      destination: 'existing',
      conversationId: 'owned-conversation',
    });

    expect(request.payload).not.toHaveProperty('model');
    expect(request.conversationId).toBe('owned-conversation');
    expect(request.conversationRoutingPolicy).toBe('reply_to_origin');
  });

  it('requires an existing destination and omits a previous selection when creating a new conversation', () => {
    const form = { ...initialTaskForm(), text: 'Remember the notes' };

    expect(() => createTaskFromForm({ ...form, destination: 'existing' })).toThrow('Choose an existing');
    expect(createTaskFromForm({ ...form, conversationId: 'previous-selection' })).not.toHaveProperty(
      'conversationId',
    );
  });

  it('rejects empty content and invalid timezones before submitting', () => {
    expect(() => createTaskFromForm(initialTaskForm())).toThrow('Enter');
    expect(() => scheduleFromForm({ ...initialTaskForm(), timezone: 'not-a-zone' })).toThrow();
  });

  it('preserves newer AI settings and model when the editor changes only text', () => {
    const latest: ScheduledTask = {
      ...taskFixture,
      payload: { ...taskFixture.payload, kind: 'run', model: 'new-model', instructions: 'New instructions' },
    };
    const form = { ...initialTaskForm(taskFixture), text: 'Updated text' };

    expect(updateTaskFromForm(taskFixture, form, latest).payload).toEqual({
      ...latest.payload,
      content: [{ type: 'text', text: 'Updated text' }],
    });
  });

  it('rejects conflicting text or schedule edits and edits to completed tasks', () => {
    const form = { ...initialTaskForm(taskFixture), text: 'My change' };
    const latest = {
      ...taskFixture,
      payload: { ...taskFixture.payload, content: [{ type: 'text' as const, text: 'Concurrent change' }] },
    };

    expect(() => updateTaskFromForm(taskFixture, form, latest)).toThrow('text changed elsewhere');
    expect(() => updateTaskFromForm(taskFixture, form, { ...taskFixture, status: 'completed' })).toThrow(
      'no longer editable',
    );
    expect(() =>
      updateTaskFromForm(
        taskFixture,
        { ...initialTaskForm(taskFixture), localDateTime: '2030-01-03T11:30' },
        { ...taskFixture, schedule: { ...taskFixture.schedule, dueAt: '2030-01-04T14:00:00Z' } },
      ),
    ).toThrow('schedule changed elsewhere');
  });
});
