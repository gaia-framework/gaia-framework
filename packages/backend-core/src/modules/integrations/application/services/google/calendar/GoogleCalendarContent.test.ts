import { expect } from 'chai';
import { calendarEvent, googleEventTime, validateGoogleRecurringTimes } from './GoogleCalendarContent.js';

describe('Google Calendar canonical read times', () => {
  it('uses an empty title for malformed calendar text and preserves the title length limit', () => {
    const event = { start: { date: '2026-11-25' }, end: { date: '2026-11-26' } };
    expect(calendarEvent({ ...event, summary: { raw: 'text' } }, 'calendar').title).to.equal('');
    expect(calendarEvent({ ...event, summary: 'a'.repeat(1025) }, 'calendar').title).to.equal('a'.repeat(1024));
  });

  it('normalizes both fold instants to UTC and preserves the original regional zone as descriptive metadata', () => {
    expect(googleEventTime({ dateTime: '2026-11-01T01:30:00-04:00', timeZone: 'America/New_York' })).to.deep.equal({
      dateTime: '2026-11-01T05:30:00.000Z', timeZone: 'UTC', originalTimeZone: 'America/New_York',
    });
    expect(googleEventTime({ dateTime: '2026-11-01T01:45:00-05:00', timeZone: 'America/New_York' })).to.deep.equal({
      dateTime: '2026-11-01T06:45:00.000Z', timeZone: 'UTC', originalTimeZone: 'America/New_York',
    });
  });

  it('resolves calendar-zone response offsets without claiming they are UTC wall times', () => {
    expect(googleEventTime({ dateTime: '2026-11-01T01:45:00-05:00', timeZone: 'UTC' })).to.deep.equal({
      dateTime: '2026-11-01T06:45:00.000Z', timeZone: 'UTC',
    });
    expect(googleEventTime({ date: '2026-11-02' })).to.deep.equal({ date: '2026-11-02' });
  });

  it('requires both a calendar date and a clock time for timed Google events', () => {
    for (const dateTime of ['2026', '2026-02', '2026-02-01', '2026-W05-1', '2026-W05-1T12:30:00Z']) {
      expect(googleEventTime({ dateTime, timeZone: 'UTC' })).to.deep.equal({});
    }
  });

  it('preserves absolute instants and resolves local clocks using the supplied IANA zone', () => {
    for (const dateTime of ['2026-07-06t10:44:05.123456z', '2026-07-06T16:29:05.123456+05:45', '2026-07-06T16:29:05.123456+0545']) {
      expect(googleEventTime({ dateTime })).to.deep.equal({ dateTime: '2026-07-06T10:44:05.123Z', timeZone: 'UTC' });
    }
    expect(googleEventTime({ dateTime: '2026-07-06T06:44:05.123', timeZone: 'America/New_York' })).to.deep.equal({
      dateTime: '2026-07-06T10:44:05.123Z', timeZone: 'UTC', originalTimeZone: 'America/New_York'
    });
  });

  it('checks a normalized series against its original IANA wall time before changing recurrence', () => {
    const before = calendarEvent({
      start: { dateTime: '2026-11-01T01:30:00-05:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-01T02:30:00-05:00', timeZone: 'America/New_York' },
      recurrence: ['RRULE:FREQ=DAILY;COUNT=2']
    }, 'calendar');

    expect(() => validateGoogleRecurringTimes({ recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] }, before)).to.throw('unambiguous local');
  });
});
