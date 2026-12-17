import { day, iso } from '../Insight.js';
import { uniqueInstant } from '../CommitmentDate.js';
import { localTime } from '../Timing.js';
import { defaultSchedule, type WorkShift } from './WorkSchedule.js';

export type Interval = { start: number; end: number };
export type Availability = { busy: Interval[]; incomplete: boolean };
export const horizonDays = 42;
const minute = 60000;

// Use wall times on each local day. Adding 24 hours to a local start would
// shift the workday at a daylight-saving transition.
function wallClock(date: number, time: string, zone: string) {
  const [hour, minute] = time.split(':').map(Number);
  return uniqueInstant(iso(date).slice(0, 10), hour, minute, zone);
}

function workingDays(now: number, until: number, zone: string, shifts: WorkShift[], exactStart: boolean) {
  if (until <= now) return [];
  const first = Date.parse(localTime(now, zone).date);
  const last = Date.parse(localTime(until, zone).date);
  const days = new Map(shifts.map((shift) => [shift.day, shift]));
  const windows: Interval[] = [];
  // Include yesterday's overnight shift, even at the start of a new week.
  for (let date = first - day; date <= last; date += day) {
    const shift = days.get(new Date(date).getUTCDay() || 7);
    if (!shift) continue;
    const endDate = shift.end < shift.start ? date + day : date;
    const from = wallClock(date, shift.start, zone);
    const to = wallClock(endDate, shift.end, zone);
    // A missing or ambiguous local boundary cannot safely supply work time.
    if (from === undefined || to === undefined) continue;
    const start = Math.max(exactStart ? now : Math.ceil(now / minute) * minute, from),
      end = Math.min(until, to);
    if (start < end) windows.push({ start, end });
  }
  return windows;
}

function openings(window: Interval, busy: Interval[]) {
  const result: Interval[] = [];
  let cursor = window.start;
  for (const block of busy) {
    if (block.start >= window.end) break;
    if (block.end <= cursor) continue;
    if (block.start > cursor) result.push({ start: cursor, end: block.start });
    cursor = Math.max(cursor, block.end);
  }
  if (cursor < window.end) result.push({ start: cursor, end: window.end });
  return result;
}

export function workCalendar(
  now: number,
  until: number,
  zone: string,
  busy: Interval[],
  travel: number,
  shifts = defaultSchedule(),
  exactStart = false,
) {
  const occupied = busy
    .map((b) => ({ start: b.start - travel * minute, end: b.end }))
    .sort((a, b) => a.start - b.start);
  return workingDays(now, until, zone, shifts, exactStart).flatMap((w) => openings(w, occupied));
}

// Jobs are considered by descending deadline. Reserve the latest minutes
// first, leaving earlier openings for tighter deadlines. Every minute counts
// once even when multiple goals compete or meetings overlap.
export function reserveWork(free: Interval[], deadline: number, minutes: number) {
  let remaining = minutes * minute;
  let finish: number | undefined, start: number | undefined;
  for (let i = free.length - 1; i >= 0 && remaining > 0; i--) {
    const block = free[i];
    const end = Math.min(block.end, deadline);
    if (end <= block.start) continue;
    finish ??= end;
    const used = Math.min(remaining, end - block.start);
    start = end - used;
    remaining -= used;
    if (block.end > end) free.splice(i + 1, 0, { start: end, end: block.end });
    if (start === block.start) free.splice(i, 1);
    else block.end = start;
  }
  return remaining === 0 && start !== undefined && finish !== undefined ? { start, finish } : undefined;
}
