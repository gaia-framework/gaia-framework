import { uniqueInstant } from '../CommitmentDate.js';
import { day, iso, type Candidate } from '../Insight.js';
import { localTime } from '../Timing.js';
import type { WorkShift } from './WorkSchedule.js';
import { workCalendar, type Interval } from './WorkCalendar.js';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function proposedDay(hint: NonNullable<Candidate['proposedDeadline']>, zone: string) {
  const weekday = weekdays.indexOf(hint.date);
  if (weekday < 0) return hint.date;
  // Anchor a weekday to receipt. Rereading the same message next week must
  // never roll the possible date forward. A same-day reference is ambiguous.
  const received = Date.parse(localTime(hint.receivedAt, zone).date);
  const offset = (weekday - new Date(received).getUTCDay() + 7) % 7;
  if (offset) return iso(received + offset * day).slice(0, 10);
}

/** An optimistic upper bound, never a change to the actual target or alert clock. */
export function deadlineScenario(
  candidates: Candidate[],
  due: number,
  minutes: number,
  now: number,
  zone: string,
  busy: Interval[],
  shifts: WorkShift[],
) {
  const dates = new Set(
    candidates.filter((c) => c.proposedDeadline).map((c) => proposedDay(c.proposedDeadline!, zone)),
  );
  if (dates.size !== 1) return;
  const [date] = dates;
  if (!date) return;
  // Do not carry a date-only hint into the next day on an overnight shift.
  const tomorrow = iso(Date.parse(date) + day).slice(0, 10);
  const end = uniqueInstant(tomorrow, 0, 0, zone);
  if (!end || end <= now || end >= due) return;
  const slots = workCalendar(now, end, zone, busy, 0, shifts);
  const free = Math.floor(slots.reduce((total, slot) => total + slot.end - slot.start, 0) / 60000);
  const shortfall = minutes > free ? ' The remaining steps would not fit.' : '';
  return (
    'If the reply means the end of ' +
    date +
    ' (' +
    zone +
    '), at most ' +
    free +
    ' working minutes remain for ' +
    minutes +
    ' minutes of work before other commitments.' +
    shortfall
  );
}
