export const isCalendarMutationTool = (name: string): boolean => (
  /^(google|microsoft|outlook)_calendar_(create|update|cancel|respond)$/u.test(name)
);

type ObjectValue = Record<string, unknown>;
const operations = ['create', 'update', 'cancel', 'respond'];
const occurrenceScopes: readonly unknown[] = [undefined, 'occurrence', 'series'];
const commonChanges = ['summary', 'description', 'location', 'start', 'end', 'attendees', 'recurrence'];

export function isCompleteCalendarPreview(value: unknown, toolName?: string): value is ObjectValue {
  if (!isObject(value)) return false;

  const textFields = ['providerAccountId', 'accountEmail', 'calendarId', 'calendarName'];
  if (!(value.provider === 'google' || value.provider === 'microsoft') || !textFields.every(field => isText(value[field])))
    return false;
  if (typeof value.digest !== 'string' || !/^[a-f0-9]{64}$/u.test(value.digest)) return false;
  if (!operations.includes(String(value.operation)) || !['all', 'externalOnly', 'none'].includes(String(value.sendUpdates)))
    return false;
  if (value.provider === 'microsoft' && value.sendUpdates === 'externalOnly') return false;
  if (!matchesTool(value, toolName) || !completeChanges(value.changes, value.provider, String(value.operation)))
    return false;

  if (value.operation === 'create') {
    return value.before === undefined && value.eventId === undefined && value.expectedVersion === undefined
      && value.occurrenceScope === undefined && completeRange(value.changes as ObjectValue);
  }

  return completeBefore(value) && completeOccurrenceScope(value)
    && (value.operation !== 'update' || completeRange({ ...(value.before as ObjectValue), ...(value.changes as ObjectValue) }));
}

function completeOccurrenceScope(value: ObjectValue): boolean {
  const scope = value.occurrenceScope;
  if (!occurrenceScopes.includes(scope)) return false;

  const before = value.before as ObjectValue;
  if (!completeRecurrenceShape(before)) return false;

  const instance = isText(before.recurringEventId);
  const series = Array.isArray(before.recurrence);
  if (instance && series) return false;
  if (instance) return scope === 'occurrence' && (value.changes as ObjectValue).recurrence === undefined;
  if (series) return scope === 'series';

  return scope === undefined || (value.provider === 'google' && scope === 'series');
}

function completeRecurrenceShape(value: ObjectValue): boolean {
  return (value.recurringEventId === undefined || typeof value.recurringEventId === 'string')
    && (value.recurrence === undefined || Array.isArray(value.recurrence));
}

function matchesTool(value: ObjectValue, name?: string): boolean {
  if (name === undefined) return true;

  const match = /^(google|microsoft|outlook)_calendar_(create|update|cancel|respond)$/u.exec(name);

  return !!match && value.provider === (match[1] === 'outlook' ? 'microsoft' : match[1]) && value.operation === match[2];
}

function completeBefore(value: ObjectValue): boolean {
  const before = value.before;
  if (!isObject(before) || !isText(value.eventId) || !isText(value.expectedVersion)) return false;
  if (before.truncatedFields !== undefined && (!Array.isArray(before.truncatedFields) || before.truncatedFields.length > 0))
    return false;
  if (value.operation === 'cancel' && Array.isArray(before.attendees) && before.attendees.length > 0
    && (!isObject(before.organizer) || before.organizer.self !== true)) return false;

  const allowPrivateGuests = value.provider === 'google' && value.operation === 'update'
    && isObject(value.changes) && value.changes.attendees === undefined;
  return before.incomplete !== true && before.id === value.eventId && before.calendarId === value.calendarId
    && before.version === value.expectedVersion && typeof before.title === 'string'
    && completeRange(before) && completeAttendees(before.attendees, allowPrivateGuests);
}

function completeChanges(value: unknown, provider: string, operation: string): value is ObjectValue {
  if (!isObject(value)) return false;
  if (operation === 'cancel') return Object.keys(value).length === 0;
  if (operation === 'respond')
    return Object.keys(value).length === 1 && ['accepted', 'declined', 'tentative'].includes(String(value.responseStatus));

  const allowed = [...commonChanges, ...(provider === 'google' ? ['reminders'] : ['isReminderOn', 'reminderMinutesBeforeStart'])];
  if (!Object.keys(value).length || Object.keys(value).some(key => !allowed.includes(key))) return false;
  if (operation === 'create' && (!isText(value.summary) || !completeTime(value.start, true) || !completeTime(value.end, true)))
    return false;

  return completeChangeFields(value) && completeReminders(value, operation);
}

function completeChangeFields(value: ObjectValue): boolean {
  const checks: [unknown, (field: unknown) => boolean][] = [
    [value.summary, isText], [value.description, field => typeof field === 'string'],
    [value.location, field => typeof field === 'string'],
    [value.start, field => completeTime(field, true)], [value.end, field => completeTime(field, true)],
    [value.attendees, completeAttendees], [value.recurrence, completeRecurrence],
  ];

  return checks.every(([field, validate]) => field === undefined || validate(field));
}

function completeRecurrence(value: unknown): boolean {
  return Array.isArray(value) && value.length === 1 && isText(value[0]) && value[0].startsWith('RRULE:');
}

function completeReminders(value: ObjectValue, operation: string): boolean {
  if (value.reminders !== undefined) {
    if (!isObject(value.reminders)) return false;
    if (value.reminders.useDefault === true) return value.reminders.overrides === undefined;

    return value.reminders.useDefault === false && Array.isArray(value.reminders.overrides)
      && value.reminders.overrides.length <= 5 && value.reminders.overrides.every(item => isObject(item)
        && ['email', 'popup'].includes(String(item.method)) && reminderMinutes(item.minutes));
  }
  if (value.isReminderOn !== undefined && typeof value.isReminderOn !== 'boolean') return false;
  if (value.reminderMinutesBeforeStart !== undefined && !reminderMinutes(value.reminderMinutesBeforeStart)) return false;

  return operation !== 'create' || value.isReminderOn !== true || reminderMinutes(value.reminderMinutesBeforeStart);
}

function reminderMinutes(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 40320;
}

function completeAttendees(value: unknown, allowPrivateGuests = false): boolean {
  if (!Array.isArray(value) || value.length > 100) return false;
  return value.every(item => {
    if (!isObject(item)) return false;
    if (isText(item.email)) return true;
    return allowPrivateGuests && item.email === '' && [item.profileId, item.displayName]
      .some(label => typeof label === 'string' && label.length <= 2048 && label.trim().length > 0);
  });
}

function completeRange(value: ObjectValue): boolean {
  if (!completeTime(value.start, false) || !completeTime(value.end, false)) return false;

  const start = value.start as ObjectValue;
  const end = value.end as ObjectValue;

  return (start.date !== undefined) === (end.date !== undefined)
    && Date.parse(String(start.date ?? start.dateTime)) < Date.parse(String(end.date ?? end.dateTime));
}

function completeTime(value: unknown, requireZone: boolean): boolean {
  if (!isObject(value)) return false;
  if (typeof value.date === 'string') return isCalendarDate(value.date) && value.dateTime === undefined;

  return isText(value.dateTime) && /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value.dateTime)
    && isCalendarDate(value.dateTime.slice(0, 10)) && Number.isFinite(Date.parse(value.dateTime))
    && (!requireZone || isText(value.timeZone));
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;

  const instant = Date.parse(`${value}T00:00:00Z`);

  return Number.isFinite(instant) && new Date(instant).toISOString().slice(0, 10) === value;
}

function isObject(value: unknown): value is ObjectValue {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}
