import type { CalendarEvent, CalendarEventTime, CalendarMutation, CalendarOccurrenceScope } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { isProviderAttendeeEmail, orderedTimes, providerId, providerRevision, readAttendees } from '../../calendar/CalendarProviderData.js';
import moment from 'moment-timezone';
import { object, text } from '../GoogleWorkspaceContent.js';
import { assertCompleteCalendarEvent, invalid, calendarTruncatedFields, calendarTimeIsAmbiguous } from '../../calendar/CalendarPolicy.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

export {
  calendarId,
  mutationChanges,
  validateEventRange,
  validateMutationScope,
  invalid,
  boundedWindow,
  assertCompleteCalendarEvent
} from '../../calendar/CalendarPolicy.js';

export function validateOccurrence(event: Record<string, unknown>, scope?: CalendarOccurrenceScope): void {
  if (event.recurringEventId && scope !== 'occurrence') throw invalid('Select occurrence to modify this instance.');
  if (Array.isArray(event.recurrence) && scope !== 'series')
    throw invalid('Select series to modify the entire recurring series.');
  if (!event.recurringEventId && scope === 'occurrence') throw invalid('Use an occurrence ID to modify one instance.');
}

export function validateGoogleRecurringTimes(changes: Record<string, unknown>, before?: CalendarEvent): void {
  if (!isSeries(changes, before) || !['start', 'end', 'recurrence'].some(field => changes[field] !== undefined)) return;

  const start = recurringTime(changes.start ?? before?.start);
  const end = recurringTime(changes.end ?? before?.end);

  if (calendarTimeIsAmbiguous(start) || calendarTimeIsAmbiguous(end)) {
    throw invalid('Recurring events require unambiguous local start and end times; choose a time outside the repeated daylight-saving interval.');
  }
  if (start.dateTime && end.dateTime && start.timeZone !== end.timeZone)
    throw invalid('Recurring event start and end must use the same IANA time zone.');
}

export function googleNativeChanges(changes: Record<string, unknown>, before?: CalendarEvent): Record<string, unknown> {
  if (isSeries(changes, before)) return changes;

  const result = { ...changes };

  for (const field of ['start', 'end']) {
    const time = object(changes[field]);
    // A repeated local time is ambiguous to Google even with UTC dateTime plus a regional zone.
    // Single-event writes use UTC for both fields; the approval and receipt retain the requested zone.
    if (typeof time.dateTime === 'string')
      result[field] = { dateTime: new Date(time.dateTime).toISOString(), timeZone: 'UTC' };
  }

  return result;
}

export function assertGoogleEventTimes(changes: Record<string, unknown>, event: Record<string, unknown>): void {
  for (const field of ['start', 'end']) {
    const expected = object(changes[field]);

    if (!Object.keys(expected).length) continue;

    const actual = object(event[field]);
    const matches = typeof expected.date === 'string' ? actual.date === expected.date
      : typeof actual.dateTime === 'string' && Date.parse(actual.dateTime) === Date.parse(String(expected.dateTime));
    if (!matches)
      throw new AppError(
        502,
        'The provider did not confirm the exact approved event time. Inspect the event before requesting another operation.',
        { code: 'calendar_provider_time_mismatch' }
      );
  }
}

function isSeries(changes: Record<string, unknown>, before?: CalendarEvent): boolean {
  return Array.isArray(changes.recurrence) || Boolean(before?.recurrence?.length && !before.recurringEventId);
}

function recurringTime(value: unknown): Record<string, unknown> {
  const time = object(value);
  const originalZone = time.originalTimeZone;
  if (typeof time.dateTime !== 'string' || typeof originalZone !== 'string' || !moment.tz.zone(originalZone)) return time;

  return { dateTime: moment.tz(time.dateTime, originalZone).format('YYYY-MM-DDTHH:mm:ss.SSSZ'), timeZone: originalZone };
}

export function googleEventTime(value: unknown): CalendarEventTime {
  const time = object(value);
  if (typeof time.date === 'string') return moment.utc(time.date, 'YYYY-MM-DD', true).isValid() ? { date: time.date } : {};
  if (typeof time.dateTime !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/i.test(time.dateTime)) return {};

  const dateTime = time.dateTime.toUpperCase();
  const absolute = /(?:Z|[+-]\d{2}:?\d{2})$/.test(dateTime);
  const zone = typeof time.timeZone === 'string' ? time.timeZone : '';
  if (!absolute && !moment.tz.zone(zone)) return {};
  const instant = absolute ? moment.parseZone(dateTime, moment.ISO_8601, true)
    : moment.tz(dateTime, moment.ISO_8601, true, zone);
  if (!instant.isValid()) return {};

  const originalZone = typeof time.timeZone === 'string' && time.timeZone.length <= 100 && time.timeZone !== 'UTC' ? time.timeZone : undefined;

  return {
    dateTime: instant.toISOString(),
    timeZone: 'UTC',
    ...(originalZone ? { originalTimeZone: originalZone } : {})
  };
}

function googleAttendee(item: Record<string, unknown>): CalendarEvent['attendees'][number] | undefined {
  if ((item.self != null && typeof item.self !== 'boolean')
    || (item.responseStatus != null && typeof item.responseStatus !== 'string')) return undefined;

  const status = { response: item.responseStatus ?? '', self: item.self === true, organizer: item.organizer === true };
  if (item.email != null) return isProviderAttendeeEmail(item.email) ? { email: item.email, ...status } : undefined;

  // Existing Google guests can have a profile without a visible email address.
  const profileId = providerId(item.id);
  const displayName = providerId(item.displayName);
  if (!profileId && !displayName) return undefined;
  return { email: '', ...(profileId ? { profileId } : {}), ...(displayName ? { displayName } : {}), ...status };
}

export function assertGoogleMutationEvent(
  event: CalendarEvent | undefined,
  eventId: string | undefined,
  operation: CalendarMutation,
  changes: Record<string, unknown>,
): void {
  assertCompleteCalendarEvent(event, eventId);
  if ((operation !== 'update' || changes.attendees !== undefined) && event?.attendees.some(guest => !guest.email))
    throw invalid('Google must disclose attendee email addresses before changing guests, cancelling a meeting, or responding.');
}

export function calendarEvent(value: Record<string, unknown>, selectedCalendar: string): CalendarEvent {
  const id = providerId(value.id);
  const version = providerRevision(value.etag);
  const start = googleEventTime(value.start);
  const end = googleEventTime(value.end);
  const { attendees, incomplete } = readAttendees(value.attendees, googleAttendee);
  const truncatedFields = calendarTruncatedFields({
    title: value.summary,
    description: value.description,
    location: value.location,
    attendeeCount: Array.isArray(value.attendees) ? value.attendees.length : 0,
    attendeesOmitted: value.attendeesOmitted === true
  });

  return {
    id: id ?? '',
    calendarId: selectedCalendar,
    version: version ?? '',
    title: text(value.summary, 1024) ?? '',
    description: typeof value.description === 'string' ? value.description.slice(0, 8000) : undefined,
    location: typeof value.location === 'string' ? value.location.slice(0, 2048) : undefined,
    start, end, attendees,
    ...(!id || !version || incomplete || !orderedTimes(start, end) ? { incomplete: true as const } : {}),
    ...(value.organizer ? { organizer: { self: object(value.organizer).self === true } } : {}),
    ...(truncatedFields.length ? { truncatedFields } : {}),
    recurrence: Array.isArray(value.recurrence) ? value.recurrence.filter((item): item is string => typeof item === 'string') : undefined,
    recurringEventId: typeof value.recurringEventId === 'string' ? value.recurringEventId : undefined,
    status: typeof value.status === 'string' ? value.status : undefined,
    onlineMeeting: value.conferenceData ? object(value.conferenceData) : undefined,
    reminders: value.reminders ? object(value.reminders) : undefined,
    url: typeof value.htmlLink === 'string' ? value.htmlLink : undefined,
  };
}
