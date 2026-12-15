import assert from 'node:assert/strict';
import {
  reserveWork,
  workCalendar,
  type Interval,
} from '../../../../src/modules/proactive-intelligence/domain/reliability/WorkCalendar.js';
import type { WorkShift } from '../../../../src/modules/proactive-intelligence/domain/reliability/WorkSchedule.js';

const zones = [
  'America/New_York',
  'Europe/Berlin',
  'Australia/Sydney',
  'Asia/Kathmandu',
  'UTC',
  'Pacific/Auckland',
];
const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const slot = 15 * 60_000;
const weekLength = 7 * 96 * slot;

function shiftsFor(week: number) {
  return days
    .map((_, i) => ({
      day: i + 1,
      ...((week + i) % 3 === 0 ? { start: '21:45', end: '06:15' } : { start: '09:15', end: '16:45' }),
    }))
    .filter((s) => (week + s.day) % 4 !== 0);
}

// Walk forward through real instants, independently of the planner's local-to-UTC
// conversion. The test shifts can cross clock changes but never start or end in one.
function referenceSlots(local: Intl.DateTimeFormat, from: number, shifts: WorkShift[], busy: Interval[]) {
  const expected: number[] = [];
  for (let time = from; time < from + weekLength; time += slot) {
    const parts = Object.fromEntries(local.formatToParts(time).map((x) => [x.type, x.value]));
    const day = days.indexOf(parts.weekday) + 1;
    const clock = parts.hour + ':' + parts.minute;
    const working = shifts.some((s) => {
      if (s.start < s.end) return s.day === day && s.start <= clock && clock < s.end;
      return (day === s.day && s.start <= clock) || (day === (s.day % 7) + 1 && clock < s.end);
    });
    if (working && !busy.some((b) => time >= b.start - slot && time < b.end)) expected.push(time);
  }
  return expected;
}

function compareWeek(zone: string, local: Intl.DateTimeFormat, week: number) {
  const from = Date.UTC(2026, 0, 1) + week * weekLength;
  const until = from + weekLength;
  const shifts = shiftsFor(week);
  const busy = Array.from({ length: 18 }, (_, i) => {
    const start = from + slot * ((i * 35 + week) % 650);
    return { start, end: start + 6 * slot };
  });
  const expected = referenceSlots(local, from, shifts, busy);
  const open = workCalendar(from, until, zone, busy, 15, shifts);
  const actual = open.flatMap(({ start, end }) =>
    Array.from({ length: (end - start) / slot }, (_, i) => start + i * slot),
  );
  const label = zone + ' week ' + week;
  assert.deepEqual(actual, expected, label);
  const needed = 4 + (week % 64);
  const plan = reserveWork(open, until, needed * 15);
  if (expected.length < needed) assert.equal(plan, undefined, label);
  else {
    assert.equal(plan?.start, expected.at(-needed), label);
    assert.equal(plan?.finish, expected.at(-1)! + slot, label);
  }
}

export function checkWorkingHours() {
  const weeks = 104;
  for (const timeZone of zones) {
    const clock = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    });
    for (let week = 0; week < weeks; week++) compareWeek(timeZone, clock, week);
  }
  console.log(
    'Working hours and latest starts matched for',
    weeks,
    'weeks across',
    zones.length,
    'time zones.',
  );
}
