import assert from 'node:assert/strict';

/** SQL adapters return epoch milliseconds, Dates, or timezone-qualified ISO timestamps. */
export function longevityTimestampMs(value: unknown): number {
  let milliseconds: number;

  if (typeof value === 'number') milliseconds = value;
  else if (value instanceof Date) milliseconds = value.getTime();
  else {
    assert(typeof value === 'string', 'An exact SQL timestamp is required');
    const parts = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);

    assert(parts, 'Only unambiguous timezone-qualified ISO timestamps are accepted');
    const [, year, month, day, hour, minute, second, , zone] = parts;
    const yearNumber = Number(year);
    const days = [31, yearNumber % 4 === 0 && (yearNumber % 100 !== 0 || yearNumber % 400 === 0) ? 29 : 28,
      31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

    assert(Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1
      && Number(day) <= days[Number(month) - 1]
      && Number(hour) <= 23 && Number(minute) <= 59 && Number(second) <= 59
      && (zone === 'Z' || Number(zone.slice(1, 3)) <= 23 && Number(zone.slice(4)) <= 59), 'Invalid ISO timestamp components');
    milliseconds = Date.parse(value);
  }

  assert(Number.isSafeInteger(milliseconds) && Math.abs(milliseconds) <= 8_640_000_000_000_000, 'Finite integer epoch milliseconds required');

  return milliseconds;
}
