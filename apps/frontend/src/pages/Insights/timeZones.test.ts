import { describe, expect, it } from 'vitest';
import { targetInstant, wallTime, zoneKey } from './timeZones';

describe('Insights time zone and target entry', () => {
  it('keeps a fixed instant when switching between zones on opposite calendar days', () => {
    const instant = Date.parse('2027-01-02T03:45:00Z');
    expect(wallTime(instant, 'America/New_York')).toBe('2027-01-01T22:45');
    expect(wallTime(instant, 'Asia/Tokyo')).toBe('2027-01-02T12:45');
    expect(wallTime(instant, 'Asia/Kathmandu')).toBe('2027-01-02T09:30');
    for (const zone of ['America/New_York', 'Asia/Tokyo', 'Asia/Kathmandu', 'UTC']) {
      expect(targetInstant(wallTime(instant, zone), zone)).toBe(instant);
    }
  });

  it('rejects nonexistent, repeated and malformed times, including a half-hour transition', () => {
    expect(targetInstant('2027-03-14T02:30', 'America/New_York')).toBeUndefined();
    expect(targetInstant('2027-11-07T01:30', 'America/New_York')).toBeUndefined();
    expect(targetInstant('2027-04-04T01:45', 'Australia/Lord_Howe')).toBeUndefined();
    expect(targetInstant('2027-02-29T01:30', 'UTC')).toBeUndefined();
    expect(targetInstant('2027-03-14T03:00', 'America/New_York')).toBe(Date.parse('2027-03-14T07:00Z'));
    expect(targetInstant('2027-11-07T02:00', 'America/New_York')).toBe(Date.parse('2027-11-07T07:00Z'));
  });

  it('does not let a raw offset, unsupported zone or abbreviation stand in for the account zone', () => {
    for (const zone of [
      '+05:30',
      '-08',
      'PST',
      'EST',
      'Eastern Standard Time',
      'Not/AZone',
      'america/new_york',
      'Asia/TOKYO',
      'us/eastern',
      '',
    ]) {
      expect(zoneKey(zone)).toBeUndefined();
      expect(targetInstant('2027-03-14T05:00', zone)).toBeUndefined();
    }
    expect(zoneKey('US/Eastern')).toBeTruthy();
    expect(zoneKey('GMT')).toBe(zoneKey('UTC'));
    expect(zoneKey('Etc/UTC')).toBe(zoneKey('UTC'));
  });
});
