import { isProviderAttendeeEmail, orderedTimes, providerRevision, readAttendees } from '../../calendar/CalendarProviderData.js';
import moment from 'moment-timezone';
import type {
  CalendarEvent,
  CalendarEventTime,
  CalendarOccurrenceScope,
  CalendarSummary,
} from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { object, text, safeWebUrl, invalid, isMicrosoftId } from '../MicrosoftContent.js';
import { calendarTimeIsAmbiguous, calendarTruncatedFields } from '../../calendar/CalendarPolicy.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';

const DAY: Record<string, string> = {
  SU: 'sunday',
  MO: 'monday',
  TU: 'tuesday',
  WE: 'wednesday',
  TH: 'thursday',
  FR: 'friday',
  SA: 'saturday',
};
const INDEX: Record<string, string> = {
  '1': 'first',
  '2': 'second',
  '3': 'third',
  '4': 'fourth',
  '-1': 'last',
};

export function microsoftCalendar(value: Record<string, unknown>): CalendarSummary {
  return {
    id: isMicrosoftId(value.id) ? value.id : '',
    name: text(value.name, 1024) ?? '',
    primary: value.isDefaultCalendar === true,
    canWrite: value.canEdit === true,
  };
}

export function microsoftEvent(
  value: Record<string, unknown>,
  calendarId: string,
  accountEmail?: string,
): CalendarEvent {
  const organizer = object(object(value.organizer).emailAddress).address;
  const id = isMicrosoftId(value.id) ? value.id : undefined;
  const version = providerRevision(value['@odata.etag'] ?? value.changeKey);
  const start = eventTime(value.start, value.isAllDay === true, value.originalStartTimeZone);
  const end = eventTime(value.end, value.isAllDay === true, value.originalEndTimeZone);
  const { attendees, incomplete } = readAttendees(value.attendees, item => {
    const email = object(item.emailAddress).address;
    const response = object(item.status).response;
    if (!isProviderAttendeeEmail(email) || (response != null && typeof response !== 'string')) return undefined;
    return { email, response: text(response), self: email.toLowerCase() === accountEmail?.toLowerCase(), organizer: email === organizer };
  });
  const body = object(value.body);
  const truncatedFields = calendarTruncatedFields({
    title: value.subject,
    description: body.content,
    location: object(value.location).displayName,
    attendeeCount: Array.isArray(value.attendees) ? value.attendees.length : 0,
  });

  return {
    id: id ?? '',
    calendarId,
    version: version ?? '',
    title: text(value.subject, 1024) ?? '',
    description: text(body.content, 8000),
    location: text(object(value.location).displayName),
    start, end, attendees,
    ...(!id || !version || incomplete || !validOutlookEventRange(start, end) ? { incomplete: true as const } : {}),
    ...(truncatedFields.length ? { truncatedFields } : {}),
    organizer: { self: value.isOrganizer === true },
    recurringEventId: text(value.seriesMasterId),
    recurrence: value.recurrence ? [JSON.stringify(value.recurrence)] : undefined,
    status: value.isCancelled ? 'cancelled' : text(object(value.responseStatus).response),
    onlineMeeting: value.onlineMeeting ? object(value.onlineMeeting) : undefined,
    reminders: {
      isReminderOn: value.isReminderOn === true,
      ...(typeof value.reminderMinutesBeforeStart === 'number'
        ? { reminderMinutesBeforeStart: value.reminderMinutesBeforeStart }
        : {}),
    },
    url: safeWebUrl(value.webLink),
  };
}

function eventTime(value: unknown, allDay: boolean, originalTimeZone: unknown): CalendarEventTime {
  const time = object(value);
  const dateTime = time.dateTime;
  if (typeof dateTime !== 'string') return {};
  const original =
    typeof originalTimeZone === 'string' && originalTimeZone
      ? { originalTimeZone: originalTimeZone.slice(0, 256) }
      : {};
  if (allDay) {
    const date = dateTime.slice(0, 10);
    return moment.utc(date, 'YYYY-MM-DD', true).isValid() && moment.utc(dateTime, moment.ISO_8601, true).isValid()
      ? { date, ...original } : {};
  }
  // Calendar GETs explicitly request UTC; an offset-bearing timestamp remains an absolute instant.
  const instant = /(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime)
    ? moment.parseZone(dateTime, moment.ISO_8601, true)
    : moment.utc(dateTime, moment.ISO_8601, true);
  if (!instant.isValid()) return {};
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(dateTime) && time.timeZone && time.timeZone !== 'UTC')
    return {};

  return {
    dateTime: instant.utc().toISOString(),
    timeZone: 'UTC',
    ...original,
  };
}

function validOutlookEventRange(start: CalendarEventTime, end: CalendarEventTime): boolean {
  // Exchange permits zero-minute timed appointments. All-day end dates are exclusive.
  return (start.dateTime !== undefined && start.dateTime === end.dateTime) || orderedTimes(start, end);
}

export function validScheduleInterval(start: unknown, end: unknown, allDay: boolean): boolean {
  return validOutlookEventRange(eventTime(start, allDay, undefined), eventTime(end, allDay, undefined));
}

export function graphTime(value: unknown, recurring = false): Record<string, unknown> {
  const time = object(value);
  if (typeof time.date === 'string') return { dateTime: `${time.date}T00:00:00`, timeZone: 'UTC' };

  const instant = moment.parseZone(String(time.dateTime), moment.ISO_8601, true);
  if (!instant.isValid() || !/(?:Z|[+-]\d{2}:\d{2})$/.test(String(time.dateTime)))
    throw invalid('Calendar times require an explicit valid offset.');
  if (recurring && calendarTimeIsAmbiguous(value))
    throw invalid(
      'Recurring calendar times cannot use a repeated daylight-saving hour. Choose an unambiguous local time.',
    );
  if (!recurring)
    return {
      dateTime: instant.utc().format('YYYY-MM-DDTHH:mm:ss.SSS'),
      timeZone: 'UTC',
    };

  return {
    dateTime: instant.format('YYYY-MM-DDTHH:mm:ss.SSS'),
    timeZone: String(time.timeZone),
  };
}

export function assertMicrosoftEventTimes(
  changes: Record<string, unknown>,
  event: Record<string, unknown>,
): { start?: CalendarEventTime; end?: CalendarEventTime } {
  const confirmed: { start?: CalendarEventTime; end?: CalendarEventTime } = {};

  for (const field of ['start', 'end'] as const) {
    if (changes[field] === undefined) continue;

    const expected = object(changes[field]);
    let actual: CalendarEventTime;

    try {
      actual = eventTime(
        event[field],
        event.isAllDay === true,
        event[field === 'start' ? 'originalStartTimeZone' : 'originalEndTimeZone'],
      );
    } catch {
      throw providerTimeMismatch();
    }

    if (typeof expected.date === 'string') {
      if (actual.date !== expected.date) throw providerTimeMismatch();
    } else if (
      typeof actual.dateTime !== 'string' ||
      !Number.isFinite(Date.parse(String(expected.dateTime))) ||
      Date.parse(actual.dateTime) !== Date.parse(String(expected.dateTime))
    ) {
      throw providerTimeMismatch();
    }

    confirmed[field] = actual;
  }

  return confirmed;
}

function providerTimeMismatch(): AppError {
  return new AppError(
    502,
    'The provider did not confirm the exact approved time. Inspect the event before requesting another operation. Do not automatically retry.',
    { code: 'calendar_provider_time_mismatch' },
  );
}

export function microsoftOccurrence(
  value: Record<string, unknown>,
  scope?: CalendarOccurrenceScope,
): void {
  const type = value.type;
  if ((type === 'occurrence' || type === 'exception') && scope !== 'occurrence')
    throw invalid('Select occurrence for this recurring instance.');
  if (type === 'seriesMaster' && scope !== 'series')
    throw invalid('Select series to change this recurring series.');
  if (type === 'singleInstance' && scope)
    throw invalid('This event is not a recurring occurrence or series.');
  if (scope === 'occurrence' && type !== 'occurrence' && type !== 'exception')
    throw invalid('Select a concrete occurrence ID.');
}

export function microsoftChanges(
  changes: Record<string, unknown>,
  original?: CalendarEvent,
  originalRecurrence?: unknown,
): Record<string, unknown> {
  if (changes.reminders !== undefined)
    throw invalid('Microsoft reminders use isReminderOn and reminderMinutesBeforeStart.');

  const result: Record<string, unknown> = {};

  if (changes.isReminderOn !== undefined) result.isReminderOn = changes.isReminderOn;

  if (changes.reminderMinutesBeforeStart !== undefined)
    result.reminderMinutesBeforeStart = changes.reminderMinutesBeforeStart;

  if (changes.summary !== undefined) result.subject = changes.summary;

  if (changes.description !== undefined)
    result.body = { contentType: 'Text', content: changes.description };

  if (changes.location !== undefined) result.location = { displayName: changes.location };

  const recurring = changes.recurrence !== undefined || Boolean(originalRecurrence);

  if (changes.start !== undefined) result.start = graphTime(changes.start, recurring);

  if (changes.end !== undefined) result.end = graphTime(changes.end, recurring);

  if (changes.start !== undefined || changes.end !== undefined)
    result.isAllDay = typeof object(changes.start ?? original?.start).date === 'string';

  if (changes.attendees !== undefined)
    result.attendees = (changes.attendees as Record<string, unknown>[]).map((item) => ({
      emailAddress: { address: item.email },
      type: item.optional ? 'optional' : 'required',
    }));

  if (changes.recurrence !== undefined) {
    const start = recurrenceStart(changes.start, original?.start, originalRecurrence);
    result.recurrence = graphRecurrence((changes.recurrence as string[])[0], start);
  }

  return result;
}

function recurrenceStart(
  changedStart: unknown,
  originalStart: CalendarEventTime | undefined,
  originalRecurrence: unknown,
): Record<string, unknown> {
  const range = object(object(originalRecurrence).range);
  if (changedStart === undefined && typeof range.startDate === 'string') {
    const zone = range.recurrenceTimeZone;
    return { date: range.startDate, timeZone: zone === '' ? undefined : zone };
  }

  return { timeZone: 'UTC', ...object(changedStart ?? originalStart) };
}

export function graphRecurrence(
  rule: string,
  start: Record<string, unknown>,
): Record<string, unknown> {
  const parts = rule
    .replace(/^RRULE:/, '')
    .split(';')
    .map((part) => part.split('='));
  if (
    new Set(parts.map((part) => part[0])).size !== parts.length ||
    parts.some((part) => part.length !== 2)
  )
    throw invalid('Duplicate or invalid recurrence fields are unsupported.');

  const fields = Object.fromEntries(parts);
  if (
    Object.keys(fields).some(
      (key) =>
        !['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'COUNT', 'UNTIL', 'WKST'].includes(
          key,
        ),
    )
  )
    throw invalid('This recurrence rule cannot be represented by Microsoft Calendar.');
  if (fields.COUNT && fields.UNTIL) throw invalid('Choose either recurrence COUNT or UNTIL.');

  const interval = integer(fields.INTERVAL ?? '1', 1, 365);
  const startValue = start.date ?? start.dateTime;
  const date = typeof startValue === 'string' ? startValue.slice(0, 10) : '';
  const timeZone = start.timeZone;
  if (timeZone != null && (typeof timeZone !== 'string' || !timeZone.trim()))
    throw invalid('Recurrence requires a valid time zone.');
  if (!moment.utc(date, 'YYYY-MM-DD', true).isValid()) throw invalid('Recurrence requires an event start date.');

  const pattern = recurrencePattern(fields, interval, date);
  const range: Record<string, unknown> = {
    type: 'noEnd',
    startDate: date,
    // An existing series can inherit its event time zone, including across DST.
    ...(timeZone == null ? {} : { recurrenceTimeZone: timeZone }),
  };

  if (fields.COUNT) {
    range.type = 'numbered';
    range.numberOfOccurrences = integer(fields.COUNT, 1, 1000);
  }

  if (fields.UNTIL) {
    if (!/^\d{8}$/.test(fields.UNTIL))
      throw invalid(
        'Microsoft recurrence requires date-only UNTIL; timestamp cutoffs cannot be represented exactly.',
      );

    const until = moment.utc(fields.UNTIL, ['YYYYMMDDTHHmmss[Z]', 'YYYYMMDD'], true);
    if (!until.isValid() || until.format('YYYY-MM-DD') < date)
      throw invalid('Recurrence end precedes its start.');

    range.type = 'endDate';
    range.endDate = until.format('YYYY-MM-DD');
  }

  return { pattern, range };
}

function recurrencePattern(
  fields: Record<string, string>,
  interval: number,
  start: string,
): Record<string, unknown> {
  const frequency = fields.FREQ;

  if (frequency === 'DAILY') {
    if (fields.BYDAY || fields.BYMONTH || fields.BYMONTHDAY)
      throw invalid('Unsupported daily recurrence combination.');

    return { type: 'daily', interval };
  }

  const days = fields.BYDAY?.split(',');

  if (frequency === 'WEEKLY') {
    if (fields.BYMONTH || fields.BYMONTHDAY || days?.some((day) => !DAY[day]))
      throw invalid('Unsupported weekly recurrence.');

    const firstDayOfWeek = fields.WKST ? DAY[fields.WKST] : 'monday';
    if (!firstDayOfWeek) throw invalid('Invalid recurrence week start.');

    return {
      type: 'weekly',
      interval,
      daysOfWeek: days?.map((day) => DAY[day]) ?? [moment.utc(start).format('dddd').toLowerCase()],
      firstDayOfWeek,
    };
  }
  if (frequency !== 'MONTHLY' && frequency !== 'YEARLY')
    throw invalid('Unsupported recurrence frequency.');
  if (frequency === 'MONTHLY' && fields.BYMONTH)
    throw invalid('Monthly recurrence cannot select a month.');
  if (frequency === 'YEARLY' && !fields.BYMONTH && (fields.BYDAY || fields.BYMONTHDAY))
    throw invalid('Yearly day selectors require an explicit BYMONTH for Microsoft Calendar.');

  const month =
    frequency === 'YEARLY' ? integer(fields.BYMONTH ?? start.slice(5, 7), 1, 12) : undefined;

  if (days) {
    const matched = days.length === 1 ? /^(-1|[1-4])(SU|MO|TU|WE|TH|FR|SA)$/.exec(days[0]) : null;
    if (!matched || fields.BYMONTHDAY)
      throw invalid('Relative recurrence requires one ordinal weekday.');

    return {
      type: frequency === 'MONTHLY' ? 'relativeMonthly' : 'relativeYearly',
      interval,
      daysOfWeek: [DAY[matched[2]]],
      index: INDEX[matched[1]],
      ...(month ? { month } : {}),
    };
  }

  return {
    type: frequency === 'MONTHLY' ? 'absoluteMonthly' : 'absoluteYearly',
    interval,
    dayOfMonth: integer(fields.BYMONTHDAY ?? start.slice(8, 10), 1, 31),
    ...(month ? { month } : {}),
  };
}

function integer(value: string, minimum: number, maximum: number): number {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isInteger(number) || number < minimum || number > maximum)
    throw invalid('Unsupported recurrence value.');

  return number;
}
