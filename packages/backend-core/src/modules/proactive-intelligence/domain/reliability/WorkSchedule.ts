/** ISO weekday of the shift start. An earlier end belongs to the next local day. */
export interface WorkShift {
  day: number;
  start: string;
  end: string;
}
export const defaultSchedule = (): WorkShift[] =>
  [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' }));

export const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function validSchedule(shifts: WorkShift[]) {
  if (!shifts.length || shifts.length > 7) return false;
  const days = new Map(shifts.map((s) => [s.day, s]));
  if (days.size !== shifts.length) return false;
  return shifts.every(({ day, start, end }) => {
    if (!Number.isInteger(day) || day < 1 || day > 7 || !clockPattern.test(start) || !clockPattern.test(end))
      return false;
    const next = days.get((day % 7) + 1);
    return start !== end && (end > start || !next || end <= next.start);
  });
}

function clockMinutes(clock: string) {
  const [hours, minutes] = clock.split(':').map(Number);
  return hours * 60 + minutes;
}

/** Unit conversion for explicit owner reports such as "two working days". */
export function typicalDay(shifts = defaultSchedule()) {
  const lengths = shifts
    .map(({ start, end }) => (clockMinutes(end) - clockMinutes(start) + 1440) % 1440)
    .sort((a, b) => a - b);
  return Math.round(
    (lengths[Math.floor(lengths.length / 2)] + lengths[Math.floor((lengths.length - 1) / 2)]) / 2,
  );
}

export function describeSchedule(shifts: WorkShift[]) {
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const groups = new Map<string, string[]>();
  for (const { day, start, end } of shifts) {
    const range = start + '–' + end + (end < start ? ' next day' : '');
    const group = groups.get(range) ?? [];
    group.push(names[day - 1]);
    groups.set(range, group);
  }
  return [...groups].map(([range, days]) => days.join(', ') + ' ' + range).join(' · ');
}
