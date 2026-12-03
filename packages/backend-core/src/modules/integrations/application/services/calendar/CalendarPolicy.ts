import { z } from 'zod';
import moment from 'moment-timezone';
import type { CalendarEvent, CalendarMutation, CalendarOccurrenceScope } from '../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export const calendarId = z.string().min(1).max(2048).refine(value =>
  Array.from(value).every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127));
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => moment(value, 'YYYY-MM-DD', true).isValid());
const dateTime = z.iso.datetime({ offset: true });
const zone = z.string().max(100).refine(value => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });

    return true;
  } catch { return false; }
});
const time = z.union([
  z.object({ date }).strict(),
  z.object({ dateTime, timeZone: zone }).strict().refine(value =>
    moment.parseZone(value.dateTime).utcOffset() === moment.tz(value.dateTime, value.timeZone).utcOffset(),
    'The timestamp offset must match the time zone at that instant, including daylight saving time.'),
]);
const attendee = z.object({ email: z.email().max(254), optional: z.boolean().optional() }).strict();
const googleReminders = z.union([
  z.object({ useDefault: z.literal(true) }).strict(),
  z.object({
    useDefault: z.literal(false), overrides: z.array(z.object({
      method: z.enum(['email', 'popup']), minutes: z.number().int().min(0).max(40320),
    }).strict()).max(5)
  }).strict(),
]);
const eventChanges = z.object({
  summary: z.string().min(1).max(1024).optional(),
  description: z.string().max(8000).optional(),
  location: z.string().max(2048).optional(),
  start: time.optional(),
  end: time.optional(),
  attendees: z.array(attendee).max(100).optional(),
  recurrence: z.array(z.string().max(1024).regex(/^RRULE:[A-Z0-9=;,+-]+$/)).min(1).max(1).optional(),
  reminders: googleReminders.optional(),
  isReminderOn: z.boolean().optional(),
  reminderMinutesBeforeStart: z.number().int().min(0).max(40320).optional(),
}).strict();

export function mutationChanges(operation: CalendarMutation, value: unknown): Record<string, unknown> {
  if (operation === 'cancel') return {};

  if (operation === 'respond') {
    return z.object({ responseStatus: z.enum(['accepted', 'declined', 'tentative']) }).strict().parse(value);
  }

  const changes = eventChanges.parse(value);

  if (operation === 'update' && !Object.values(changes).some(field => field !== undefined)) {
    throw invalid('Specify at least one event field to update.');
  }

  if (operation === 'create' && (!changes.summary || !changes.start || !changes.end))
    throw invalid('Creation requires title, start and end.');

  if (operation === 'create' && changes.isReminderOn === true && changes.reminderMinutesBeforeStart === undefined) {
    throw invalid('Specify reminderMinutesBeforeStart when enabling a new Microsoft event reminder.');
  }

  return changes;
}

export function validateMutationScope(
  operation: CalendarMutation,
  scope: CalendarOccurrenceScope | undefined,
  changes: Record<string, unknown>
): void {
  if (operation === 'create' && scope !== undefined)
    throw invalid('Creation does not select an existing occurrence or series. Omit occurrenceScope.');
  if (scope === 'occurrence' && changes.recurrence !== undefined)
    throw invalid('Recurrence can only change on an entire series.');
}

export function calendarTruncatedFields(value: { title: unknown; description: unknown; location: unknown; attendeeCount: number; attendeesOmitted?: boolean }): NonNullable<CalendarEvent['truncatedFields']> {
  const fields: NonNullable<CalendarEvent['truncatedFields']> = [];

  for (const [field, limit] of [['title', 1024], ['description', 8000], ['location', 2048]] as const) {
    if (typeof value[field] === 'string' && value[field].length > limit) fields.push(field);
  }

  if (value.attendeeCount > 100 || value.attendeesOmitted) fields.push('attendees');

  return fields;
}

export function assertCompleteCalendarEvent(event: CalendarEvent | undefined, expectedId?: string): void {
  if (event?.incomplete || (expectedId !== undefined && event?.id !== expectedId)) {
    throw new AppError(502, 'The provider returned incomplete or inconsistent event data. Refresh the event before changing it.', {
      code: 'calendar_provider_event_incomplete'
    });
  }
  if (event?.truncatedFields?.length) {
    throw new AppError(
      400,
      'This event exceeds the complete calendar preview limits and cannot be changed.',
      { code: 'calendar_preview_incomplete' }
    );
  }
}

/** A repeated wall clock time has more than one valid instant in its IANA zone. */
export function calendarTimeIsAmbiguous(value: unknown): boolean {
  const time = object(value);
  if (typeof time.dateTime !== 'string' || typeof time.timeZone !== 'string') return false;

  const selectedZone = moment.tz.zone(time.timeZone);
  const instant = Date.parse(time.dateTime);
  if (!selectedZone || !Number.isFinite(instant)) return false;

  const wallClock = instant + moment.parseZone(time.dateTime).utcOffset() * 60_000;

  return [...new Set(selectedZone.offsets)].some(offset => {
    const candidate = wallClock + offset * 60_000;

    return candidate !== instant && selectedZone.utcOffset(candidate) === offset;
  });
}

export function validateEventRange(value: Record<string, unknown>): void {
  const start = object(value.start);
  const end = object(value.end);
  if (typeof start.date === 'string' !== (typeof end.date === 'string'))
    throw invalid('Start and end must use the same all-day or timed form.');

  const startValue = start.date ?? start.dateTime;
  const endValue = end.date ?? end.dateTime;
  if (typeof startValue === 'string' && typeof endValue === 'string' && Date.parse(startValue) < Date.parse(endValue)) return;

  throw invalid('End must be after start; all-day end is exclusive.');
}

export function invalid(message: string): AppError {
  return new AppError(400, message, { code: 'calendar_invalid_arguments' });
}

export function boundedWindow(args: Record<string, unknown>): { timeMin: string; timeMax: string } {
  const timeMin = dateTime.parse(args.timeMin);
  const timeMax = dateTime.parse(args.timeMax);
  const duration = Date.parse(timeMax) - Date.parse(timeMin);
  if (duration <= 0 || duration > 366 * 86_400_000)
    throw invalid('Calendar search range must be positive and at most 366 days.');

  return { timeMin, timeMax };
}
