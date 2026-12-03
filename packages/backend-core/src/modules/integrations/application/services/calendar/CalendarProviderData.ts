import validator from 'validator';
import type { CalendarEvent, CalendarEventTime } from '../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { calendarId } from './CalendarPolicy.js';

export const partialCalendarData = {
  incomplete: true,
  notice: 'The provider returned incomplete calendar data. Some records or fields are unavailable.',
} as const;

export const unknownAvailability = {
  incomplete: true,
  notice: 'Availability is unknown for part or all of this window. Do not infer free time from missing data.',
} as const;

// Keep provider mailbox spelling intact, including quoted names and international domains.
export function isProviderAttendeeEmail(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 254 || /[\p{Cc}\p{Cs}]/u.test(value)) return false;

  const separator = value.lastIndexOf('@');
  if (separator < 1) return false;
  const local = value.slice(0, separator);
  if (Buffer.byteLength(local) > 64 || Buffer.byteLength(value) > 254) return false;

  // validator's local-part grammar only recognizes BMP characters. Substitute a valid
  // atom character for each supplementary scalar after checking the original byte lengths.
  const syntaxLocal = local.replace(/[\u{10000}-\u{10FFFF}]/gu, 'x');
  const domain = value.slice(separator + 1);
  // RFC 5321 tags IPv6 literals; validator expects just the bracketed address.
  const literal = /^\[IPv6:([\da-f:.]+)\]$/i.exec(domain);
  const syntaxDomain = literal && validator.isIP(literal[1], 6) ? '[' + literal[1] + ']' : domain;
  return validator.isEmail(syntaxLocal + '@' + syntaxDomain, { allow_ip_domain: true });
}

export function providerId(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() && calendarId.safeParse(value).success ? value : undefined;
}

// If-Match must select one observed revision. A wildcard or a list would weaken the approval check.
export function providerRevision(value: unknown): string | undefined {
  const revision = providerId(value);
  if (!revision || revision === '*') return undefined;
  if (revision.includes('"')) return /^(?:W\/)?"[^"\s]*"$/.test(revision) ? revision : undefined;
  return /[,\s]/.test(revision) ? undefined : revision;
}

export function calendarPage<T extends { id: string; incomplete?: boolean }>(
  values: unknown,
  limit: number,
  convert: (value: Record<string, unknown>) => T,
): { records: T[]; incomplete?: true; notice?: string } {
  const records: T[] = [];
  let incomplete = !Array.isArray(values);

  if (Array.isArray(values)) {
    for (const row of values.slice(0, limit)) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        incomplete = true;
        continue;
      }
      const record = convert(row);
      if (!record.id) {
        incomplete = true;
        continue;
      }
      records.push(record);
      if (record.incomplete) incomplete = true;
    }
    if (values.length > limit) incomplete = true;
  }

  return { records, ...(incomplete ? partialCalendarData : {}) };
}

export function readAttendees(
  value: unknown,
  convert: (item: Record<string, unknown>) => CalendarEvent['attendees'][number] | undefined,
) {
  const attendees: CalendarEvent['attendees'] = [];
  let incomplete = value !== undefined && !Array.isArray(value);
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) {
      const attendee = item && typeof item === 'object' ? convert(item) : undefined;
      if (attendee) attendees.push(attendee);
      else incomplete = true;
    }
  }
  return { attendees, incomplete };
}

export function orderedTimes(start: CalendarEventTime, end: CalendarEventTime): boolean {
  const from = start.date ?? start.dateTime;
  const until = end.date ?? end.dateTime;
  return !!from && !!until && Boolean(start.date) === Boolean(end.date) && Date.parse(from) < Date.parse(until);
}
