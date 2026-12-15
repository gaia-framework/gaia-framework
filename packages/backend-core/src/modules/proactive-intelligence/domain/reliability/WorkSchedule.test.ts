import { strict as assert } from 'node:assert';
import { defaultSchedule, typicalDay, validSchedule, type WorkShift } from './WorkSchedule.js';
import { workCalendar } from './WorkCalendar.js';
import { iso } from '../Insight.js';

const day = (day: number, start = '09:00', end = '17:00'): WorkShift => ({ day, start, end });
function slots(from: string, to: string, shifts: WorkShift[], zone = 'UTC') {
  return workCalendar(Date.parse(from), Date.parse(to), zone, [], 0, shifts).map((s) => [
    iso(s.start),
    iso(s.end),
  ]);
}
describe('personal work schedules', () => {
  it('uses the default until configured, with a typical workday based on the selected hours', () => {
    assert.deepEqual(
      defaultSchedule(),
      [1, 2, 3, 4, 5].map((n) => day(n)),
    );
    assert.equal(typicalDay(), 480);
    assert.equal(typicalDay([day(6, '23:00', '05:00'), day(7, '08:00', '12:00')]), 300);
  });
  it('rejects duplicate days, overlaps across midnight and the week, malformed or empty ranges', () => {
    for (const invalid of [
      [],
      [day(0)],
      [day(8)],
      [day(1), day(1)],
      [day(1, '24:00')],
      [day(1, '9:00')],
      [day(5, '09:60')],
      [day(5, '17:00')],
      [day(7, '22:00', '05:01'), day(1, '05:00')],
      [day(3, '20:00', '11:00'), day(4)],
    ]) {
      assert.equal(validSchedule(invalid), false);
    }
    assert.equal(validSchedule([day(7, '22:00', '05:00'), day(1, '05:00')]), true);
  });
  it('includes the remainder of the previous night on Monday and subtracts overlapping busy blocks', () => {
    const hours = [day(7, '21:30', '05:30'), day(1, '10:00', '13:00')];
    const windows = workCalendar(
      Date.parse('2026-12-14T01:00Z'),
      Date.parse('2026-12-14T11:00Z'),
      'UTC',
      [
        { start: Date.parse('2026-12-14T02:00Z'), end: Date.parse('2026-12-14T03:00Z') },
        { start: Date.parse('2026-12-14T02:30Z'), end: Date.parse('2026-12-14T04:00Z') },
      ],
      15,
      hours,
    );
    assert.deepEqual(
      windows.map((x) => [iso(x.start).slice(11, 16), iso(x.end).slice(11, 16)]),
      [
        ['01:00', '01:45'],
        ['04:00', '05:30'],
        ['10:00', '11:00'],
      ],
    );
  });
  it('handles overnight spring and fall clock changes and excludes ambiguous boundaries', () => {
    const hours = [day(6, '22:00', '04:00')];
    const spring = ['2026-03-07T12:00Z', '2026-03-08T15:00Z'] as const;
    const fall = ['2026-10-31T12:00Z', '2026-11-01T15:00Z'] as const;
    assert.deepEqual(slots(...spring, hours, 'America/New_York'), [
      ['2026-03-08T03:00:00.000Z', '2026-03-08T08:00:00.000Z'],
    ]);
    assert.deepEqual(slots(...fall, hours, 'America/New_York'), [
      ['2026-11-01T02:00:00.000Z', '2026-11-01T09:00:00.000Z'],
    ]);
    assert.deepEqual(slots(...spring, [day(7, '02:30')], 'America/New_York'), []);
    assert.deepEqual(slots(...fall, [day(7, '01:30')], 'America/New_York'), []);
  });
});
