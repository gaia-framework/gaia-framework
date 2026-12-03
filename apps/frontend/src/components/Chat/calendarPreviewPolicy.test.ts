import { describe, expect, it } from 'vitest';
import { isCompleteCalendarPreview } from './calendarPreviewPolicy';

type Provider = 'google' | 'microsoft';
type ExistingOperation = 'update' | 'cancel' | 'respond';

function existingPreview(provider: Provider, operation: ExistingOperation = 'update') {
  return {
    provider,
    operation,
    providerAccountId: 'synthetic-account',
    accountEmail: 'calendar@example.test',
    calendarId: 'calendar',
    calendarName: 'Synthetic calendar',
    eventId: 'event',
    expectedVersion: 'version',
    digest: 'a'.repeat(64),
    sendUpdates: 'none',
    before: {
      id: 'event',
      calendarId: 'calendar',
      version: 'version',
      title: 'Original appointment',
      attendees: [],
      start: { dateTime: '2026-11-19T14:00:00Z', timeZone: 'UTC' },
      end: { dateTime: '2026-11-19T14:20:00Z', timeZone: 'UTC' },
    },
    changes: operation === 'cancel' ? {} : operation === 'respond'
      ? { responseStatus: 'accepted' } : { summary: 'Updated appointment' },
  };
}

const providers = ['google', 'microsoft'] as const;
const operations = ['update', 'cancel', 'respond'] as const;
const malformedMarkers = [
  ['recurringEventId', null], ['recurringEventId', 42], ['recurringEventId', {}],
  ['recurrence', null], ['recurrence', 'RRULE:FREQ=DAILY'], ['recurrence', {}],
] as const;

describe('calendar approval dates', () => {
  it.each(providers)('rejects normalized impossible %s dates in original and proposed values', provider => {
    const value = existingPreview(provider);
    const invalidRanges = [
      { start: { date: '2026-02-30' }, end: { date: '2026-03-03' } },
      {
        start: { dateTime: '2026-02-30T09:00:00Z', timeZone: 'UTC' },
        end: { dateTime: '2026-03-02T10:00:00Z', timeZone: 'UTC' },
      },
      {
        start: { dateTime: '2026-02-28T24:00:00Z', timeZone: 'UTC' },
        end: { dateTime: '2026-03-01T10:00:00Z', timeZone: 'UTC' },
      },
    ];

    for (const range of invalidRanges) {
      expect(isCompleteCalendarPreview({ ...value, before: { ...value.before, ...range } })).toBe(false);
      expect(isCompleteCalendarPreview({ ...value, changes: range })).toBe(false);
    }
  });

  it.each(providers)('preserves valid %s leap days and explicit offsets', provider => {
    const value = existingPreview(provider);
    const validRanges = [
      { start: { date: '2028-02-29' }, end: { date: '2028-03-01' } },
      {
        start: { dateTime: '2028-02-29T23:00:00.123-05:00', timeZone: 'America/New_York' },
        end: { dateTime: '2028-03-01T00:00:00-05:00', timeZone: 'America/New_York' },
      },
    ];

    for (const range of validRanges) {
      expect(isCompleteCalendarPreview({ ...value, before: { ...value.before, ...range } })).toBe(true);
      expect(isCompleteCalendarPreview({ ...value, changes: range })).toBe(true);
    }
  });
});

describe('calendar approvals for guests with private email', () => {
  it('allows identified Google guests on metadata edits and requires mailboxes for attendee actions', () => {
    const original = existingPreview('google');
    const guest = { email: '', profileId: 'guest-id', displayName: 'Workshop guest' };
    const before = { ...original.before, attendees: [guest], organizer: { self: true } };
    const preview = { ...original, before };
    expect(isCompleteCalendarPreview(preview)).toBe(true);
    expect(isCompleteCalendarPreview({ ...preview, before: { ...before, incomplete: true } })).toBe(false);
    expect(isCompleteCalendarPreview({ ...preview, provider: 'microsoft' })).toBe(false);
    expect(isCompleteCalendarPreview({ ...preview, changes: { attendees: [] } })).toBe(false);
    expect(isCompleteCalendarPreview({ ...preview, operation: 'respond', changes: { responseStatus: 'accepted' } })).toBe(false);
    expect(isCompleteCalendarPreview({ ...preview, operation: 'cancel', changes: {} })).toBe(false);
    expect(isCompleteCalendarPreview({ ...preview, before: { ...before, attendees: [{ email: '' }] } })).toBe(false);
  });
});

describe('calendar approval recurrence scope', () => {
  it.each(providers.flatMap(provider => operations.map(operation => [provider, operation] as const)))(
    'allows an unscoped one-time %s %s',
    (provider, operation) => {
      expect(isCompleteCalendarPreview(existingPreview(provider, operation), `${provider}_calendar_${operation}`)).toBe(true);
    },
  );

  it.each(providers)('requires occurrence scope for a %s recurring instance', provider => {
    const value = existingPreview(provider);
    const instance = { ...value, before: { ...value.before, recurringEventId: 'series' } };

    expect(isCompleteCalendarPreview(instance)).toBe(false);
    expect(isCompleteCalendarPreview({ ...instance, occurrenceScope: 'series' })).toBe(false);
    expect(isCompleteCalendarPreview({ ...instance, occurrenceScope: 'occurrence' })).toBe(true);
    expect(isCompleteCalendarPreview({ ...instance, occurrenceScope: 'occurrence', changes: { recurrence: ['RRULE:FREQ=DAILY'] } })).toBe(false);
  });

  it.each(providers)('requires series scope for a %s recurring master', provider => {
    const value = existingPreview(provider);
    const series = { ...value, before: { ...value.before, recurrence: ['RRULE:FREQ=DAILY'] } };

    expect(isCompleteCalendarPreview(series)).toBe(false);
    expect(isCompleteCalendarPreview({ ...series, occurrenceScope: 'occurrence' })).toBe(false);
    expect(isCompleteCalendarPreview({ ...series, occurrenceScope: 'series' })).toBe(true);
    expect(isCompleteCalendarPreview({ ...series, occurrenceScope: 'series', before: { ...series.before, recurringEventId: 'other-series' } })).toBe(false);
  });

  it.each(providers)('does not treat a %s empty recurrence array as a one-time event', provider => {
    const value = existingPreview(provider);
    const series = { ...value, before: { ...value.before, recurrence: [] } };

    expect(isCompleteCalendarPreview(series)).toBe(false);
    expect(isCompleteCalendarPreview({ ...series, occurrenceScope: 'series' })).toBe(true);
  });

  it('rejects every supplied scope for a one-time Microsoft event', () => {
    const value = existingPreview('microsoft');

    expect(isCompleteCalendarPreview({ ...value, occurrenceScope: 'series' })).toBe(false);
    expect(isCompleteCalendarPreview({ ...value, occurrenceScope: 'occurrence' })).toBe(false);
  });

  it('preserves the Google single-event series option without inventing an occurrence', () => {
    const value = existingPreview('google');

    expect(isCompleteCalendarPreview({ ...value, occurrenceScope: 'series' })).toBe(true);
    expect(isCompleteCalendarPreview({ ...value, occurrenceScope: 'occurrence' })).toBe(false);
  });

  it.each(providers)('allows converting a one-time %s appointment into a series without changing its target scope', provider => {
    const value = existingPreview(provider);

    expect(isCompleteCalendarPreview({ ...value, changes: { recurrence: ['RRULE:FREQ=DAILY'] } })).toBe(true);
  });

  it.each(providers.flatMap(provider => [undefined, null, [], 'missing event'].map(before => [provider, before] as const)))(
    'rejects a missing or non-object %s original event %s',
    (provider, before) => {
      expect(isCompleteCalendarPreview({ ...existingPreview(provider), before })).toBe(false);
    },
  );

  it.each(providers.flatMap(provider => malformedMarkers.map(([field, value]) => [provider, field, value] as const)))(
    'rejects malformed %s original-event %s markers',
    (provider, field, value) => {
      const original = existingPreview(provider);

      expect(isCompleteCalendarPreview({ ...original, before: { ...original.before, [field]: value } })).toBe(false);
    },
  );

  it.each(providers)('preserves an empty %s instance identifier as a one-time event', provider => {
    const value = existingPreview(provider);

    expect(isCompleteCalendarPreview({ ...value, before: { ...value.before, recurringEventId: '' } })).toBe(true);
  });

  it.each(providers.flatMap(provider => [null, '', 'future', 1].map(scope => [provider, scope] as const)))(
    'rejects unsupported %s scope %s',
    (provider, occurrenceScope) => {
      expect(isCompleteCalendarPreview({ ...existingPreview(provider), occurrenceScope })).toBe(false);
    },
  );
});
