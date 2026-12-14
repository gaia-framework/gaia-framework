import { AppError } from '../../../../shared/types/errorTypes.js';
import { uniqueInstant } from '../../domain/CommitmentDate.js';
import { day, iso, type Candidate } from '../../domain/Insight.js';
import { localTime } from '../../domain/Timing.js';

export interface ActionRequest {
  revision: number;
  action: string;
  reminderTiming?: 'deadline' | 'before_15m' | 'before_1h' | 'morning' | 'custom' | 'in_1h';
  remindAt?: string;
}

const invalid = () =>
  new AppError(400, 'Choose a future reminder within a year, no later than the confirmed deadline.');

function resolve(
  when: ActionRequest['reminderTiming'],
  deadline: number,
  zone: string,
  now: number,
  custom?: string,
) {
  switch (when) {
    case 'custom':
      return Date.parse(custom ?? '');
    case 'deadline':
      return deadline;
    case 'before_15m':
      return deadline - 900000;
    case 'before_1h':
      return deadline - 3600000;
    case 'morning':
      return Number.isFinite(deadline)
        ? uniqueInstant(localTime(deadline, zone).date, 9, 0, zone)
        : undefined;
    case 'in_1h':
      return now + 3600000;
    default:
      return undefined;
  }
}

export function reminderSchedule(request: ActionRequest, item: Candidate, zone: string, now: number) {
  const { action, reminderTiming: when, remindAt } = request;
  if (when === undefined && remindAt === undefined && action !== 'create_reminder') return {};
  if (action !== 'create_reminder' || (when === 'custom') !== (remindAt !== undefined)) throw invalid();
  const deadline = Date.parse(item.confirmedDueAt ?? '');
  if (item.confirmedDueAt != null && !Number.isFinite(deadline)) throw invalid();
  const at = resolve(when ?? 'in_1h', deadline, zone, now, remindAt);
  if (!at || at <= now || at > now + 365 * day || at > deadline) throw invalid();
  return { remindAt: iso(at) };
}

export function assertUpcoming(when: string | null | undefined, now: number) {
  if (when != null && !(Date.parse(when) > now))
    throw new AppError(409, 'The reminder time has passed. Preview again.');
}
