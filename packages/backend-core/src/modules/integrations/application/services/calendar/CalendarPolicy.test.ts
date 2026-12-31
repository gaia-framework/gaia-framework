import { expect } from 'chai';
import { ZodError } from 'zod';
import { assertCompleteCalendarEvent, calendarTimeIsAmbiguous, mutationChanges, validateEventRange } from './CalendarPolicy.js';

describe('Calendar mutation changes', () => {
  it('requires the existing event for a mutation preview and allows a new event without one', () => {
    expect(() => assertCompleteCalendarEvent(undefined, 'event')).to.throw('Refresh the event');
    expect(() => assertCompleteCalendarEvent(undefined)).not.to.throw();
  });

  it('requires parseable, ordered timestamps when applying changes to existing provider data', () => {
    const end = { dateTime: '2026-11-25T15:00:00Z' };
    for (const dateTime of [{}, ['2026-11-25'], 'unknown', end.dateTime, '2026-11-25T16:00:00Z']) {
      expect(() => validateEventRange({ start: { dateTime }, end })).to.throw('End must be after start');
    }
    expect(() => validateEventRange({ start: { dateTime: '2026-11-25T14:59:59Z' }, end })).not.to.throw();
    expect(() => validateEventRange({ start: { date: '2026-11-25' }, end: { date: '2026-11-26' } })).not.to.throw();
  });

  it('rejects empty updates before creating an unusable approval preview', () => {
    for (const changes of [{}, { description: undefined }]) {
      expect(() => mutationChanges('update', changes)).to.throw('Specify at least one event field');
    }
  });

  it('rejects SMTPUTF8 addresses supplied in attendee changes', () => {
    expect(() => mutationChanges('update', { attendees: [{ email: '𠮷田@example.jp' }] })).to.throw(ZodError);
  });

  it('allows intentional field clearing and preserves cancellation without changes', () => {
    for (const changes of [{ description: '' }, { location: '' }, { attendees: [] }, { isReminderOn: false }]) {
      expect(mutationChanges('update', changes)).to.deep.equal(changes);
    }

    expect(mutationChanges('cancel', undefined)).to.deep.equal({});
  });
});

describe('Calendar repeated local time policy', () => {
  for (const dateTime of ['2026-11-01T01:30:00-04:00', '2026-11-01T01:30:00-05:00']) {
    it(`recognizes either explicit instant of the New York fall fold: ${dateTime}`, () => {
      expect(calendarTimeIsAmbiguous({ dateTime, timeZone: 'America/New_York' })).to.equal(true);
    });
  }

  it('recognizes a thirty-minute fold without assuming whole-hour transitions', () => {
    expect(calendarTimeIsAmbiguous({ dateTime: '2026-04-05T01:45:00+11:00', timeZone: 'Australia/Lord_Howe' })).to.equal(true);
    expect(calendarTimeIsAmbiguous({ dateTime: '2026-04-05T01:45:00+10:30', timeZone: 'Australia/Lord_Howe' })).to.equal(true);
  });

  it('accepts unambiguous local times before and after daylight-saving changes', () => {
    for (const dateTime of ['2026-11-01T00:30:00-04:00', '2026-11-01T02:30:00-05:00', '2026-03-08T03:30:00-04:00']) {
      expect(calendarTimeIsAmbiguous({ dateTime, timeZone: 'America/New_York' })).to.equal(false);
    }

    expect(calendarTimeIsAmbiguous({ dateTime: '2026-11-01T06:30:00Z', timeZone: 'UTC' })).to.equal(false);
  });

  it('does not interpret all-day values or incomplete provider data as repeated timed input', () => {
    for (const value of [{ date: '2026-11-01' }, {}, undefined, { dateTime: 'invalid', timeZone: 'America/New_York' }]) {
      expect(calendarTimeIsAmbiguous(value)).to.equal(false);
    }
  });
});
