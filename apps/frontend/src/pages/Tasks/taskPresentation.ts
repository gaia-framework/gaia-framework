import type {
  CreateTaskParams,
  ScheduledTask,
  TaskScheduleInput,
  UpdateTaskParams,
} from '@gaia-framework/browser-sdk';

export type Repeat = 'once' | 'daily' | 'weekdays' | 'weekly' | 'custom';

export interface TaskForm {
  kind: 'message' | 'run';
  text: string;
  model: string;
  repeat: Repeat;
  localDateTime: string;
  time: string;
  weekday: string;
  cron: string;
  timezone: string;
  destination: 'dedicated' | 'existing';
  conversationId: string;
}

export function taskText(task: ScheduledTask): string {
  return task.payload.content.map((item) => item.text).join('\n\n');
}

export function formatTaskTime(value: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: timezone,
    }).format(new Date(value));
  } catch {
    return value;
  }
}

function localDateTime(value: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(value));
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === name)?.value;

  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

export function initialTaskForm(task?: ScheduledTask): TaskForm {
  const timezone = task?.schedule.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const recurrence = recurrencePreset(task?.schedule.recurrenceRule);

  return {
    kind: task?.executionMode ?? 'message',
    text: task ? taskText(task) : '',
    model: task?.payload.kind === 'run' ? (task.payload.model ?? '') : '',
    repeat: recurrence.repeat,
    localDateTime: localDateTime(
      task?.schedule.dueAt ?? new Date(Date.now() + 3_600_000).toISOString(),
      timezone,
    ),
    time: recurrence.time,
    weekday: recurrence.weekday,
    cron: task?.schedule.recurrenceRule ?? '',
    timezone,
    destination: task?.conversationRoutingPolicy === 'reply_to_origin' ? 'existing' : 'dedicated',
    conversationId:
      task?.conversationRoutingPolicy === 'reply_to_origin' ? (task.originConversationId ?? '') : '',
  };
}

function recurrencePreset(rule?: string): Pick<TaskForm, 'repeat' | 'time' | 'weekday'> {
  const fallback = { repeat: rule ? ('custom' as const) : ('once' as const), time: '09:00', weekday: '1' };
  const match = rule && /^0 (\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(rule);
  if (!match) return fallback;

  const [, minute, hour, day] = match;

  return {
    repeat: recurrenceDayPreset(day),
    time: `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`,
    weekday: /^[0-6]$/.test(day) ? day : '1',
  };
}

function recurrenceDayPreset(day: string): Repeat {
  if (day === '*') return 'daily';
  if (day === '1-5') return 'weekdays';

  return 'weekly';
}

export function scheduleFromForm(form: TaskForm): TaskScheduleInput {
  // Validate the IANA zone before saving; the server owns schedule/DST semantics.
  new Intl.DateTimeFormat(undefined, { timeZone: form.timezone }).format(0);

  if (form.repeat === 'once') {
    if (!form.localDateTime) throw new Error('Choose a date and time.');

    return { localDateTime: form.localDateTime, timezone: form.timezone };
  }

  const [hour, minute] = form.time.split(':').map(Number);
  const weekday = form.repeat === 'weekdays' ? '1-5' : form.weekday;
  const rule = form.repeat === 'daily' ? `0 ${minute} ${hour} * * *` : `0 ${minute} ${hour} * * ${weekday}`;

  return { recurrenceRule: form.repeat === 'custom' ? form.cron.trim() : rule, timezone: form.timezone };
}

export function createTaskFromForm(form: TaskForm): CreateTaskParams {
  const text = form.text.trim();
  if (!text) throw new Error('Enter a reminder or instructions.');
  if (form.destination === 'existing' && !form.conversationId) {
    throw new Error('Choose an existing conversation.');
  }

  const content = [{ type: 'text' as const, text }];
  const conversationId = form.destination === 'existing' ? form.conversationId : undefined;

  return {
    executionMode: form.kind,
    payload:
      form.kind === 'run'
        ? { kind: 'run', content, ...(form.model ? { model: form.model } : {}) }
        : { kind: 'message', content },
    schedule: scheduleFromForm(form),
    conversationRoutingPolicy: conversationId ? 'reply_to_origin' : 'dedicated_conversation',
    ...(conversationId ? { conversationId } : {}),
    deliveryChannels: ['conversation'],
  };
}

export function updateTaskFromForm(
  task: ScheduledTask,
  form: TaskForm,
  latest: ScheduledTask = task,
): UpdateTaskParams {
  const original = initialTaskForm(task);
  const current = initialTaskForm(latest);
  const update: UpdateTaskParams = {};
  const schedule = scheduleFromForm(form);

  if (!['active', 'paused', 'failed'].includes(latest.status)) {
    throw new Error('This task is no longer editable. Close the dialog and refresh Tasks.');
  }

  const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(scheduleFromForm(original));
  if (scheduleChanged && persistedSchedule(task) !== persistedSchedule(latest)) {
    throw new Error("The task's schedule changed elsewhere. Close and reopen Edit to review the latest task.");
  }
  assertUnchangedField('text', original.text, current.text, form.text);
  assertUnchangedField('model', original.model, current.model, form.model);

  if (scheduleChanged) update.schedule = schedule;

  if (form.text !== original.text || form.model !== original.model) {
    if (!form.text.trim()) throw new Error('Enter a reminder or instructions.');

    // A payload replacement must retain instructions, settings, budgets and multipart text.
    update.payload = { ...latest.payload };
    if (form.text !== original.text) update.payload.content = [{ type: 'text', text: form.text.trim() }];
    if (update.payload.kind === 'run' && form.model !== original.model) {
      update.payload.model = form.model || undefined;
    }
  }

  return update;
}

function persistedSchedule(task: ScheduledTask): string {
  return JSON.stringify({
    timezone: task.schedule.timezone,
    dueAt: task.schedule.dueAt ? Date.parse(task.schedule.dueAt) : undefined,
    recurrenceRule: task.schedule.recurrenceRule,
  });
}

function assertUnchangedField(field: string, original: unknown, latest: unknown, edited: unknown): void {
  const originalValue = JSON.stringify(original);
  const latestValue = JSON.stringify(latest);
  const editedValue = JSON.stringify(edited);

  if (editedValue !== originalValue && latestValue !== originalValue && latestValue !== editedValue) {
    throw new Error(
      `The task's ${field} changed elsewhere. Close and reopen Edit to review the latest task.`,
    );
  }
}

export function scheduleLabel(task: ScheduledTask): string {
  const rule = task.schedule.recurrenceRule;
  if (!rule) return 'One time';

  const match = /^0 (\d{1,2}) (\d{1,2}) \* \* (\*|1-5|[0-6])$/.exec(rule);
  if (!match) return `Custom schedule · ${rule}`;

  const [, minute, hour, day] = match;
  const days = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];
  const frequency = { '*': 'Daily', '1-5': 'Weekdays' }[day] ?? days[Number(day)];

  return `${frequency} at ${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`;
}
