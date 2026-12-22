import { localTime } from './Timing.js';

export interface BriefingRequest {
  provider: 'google' | 'microsoft';
  providerAccountId: string;
  timeZone: string;
  localTime: string;
  lookbackHours: 12 | 24;
  weekdaysOnly: boolean;
}

export interface MailBriefing extends BriefingRequest {
  id: string;
  status: 'scheduled' | 'available' | 'unavailable';
  checkedAt?: string;
  unread?: number;
  partial?: boolean;
}

export interface BriefingRecord extends MailBriefing {
  source: string;
  createdAt: number;
  stopped?: boolean;
}

// Compare civil days so a repeated hour cannot run twice. A nonexistent local
// minute runs at the first later sweep that same day. No historical catch-up.
export function briefingDue(record: BriefingRecord, now: number) {
  if (record.stopped || now < record.createdAt) return false;
  const { date, time } = localTime(now, record.timeZone);
  if (time < record.localTime) return false;
  if (record.weekdaysOnly && [0, 6].includes(new Date(date).getUTCDay())) return false;
  const created = localTime(record.createdAt, record.timeZone);
  if (created.date === date && created.time > record.localTime) return false;

  return !record.checkedAt || localTime(Date.parse(record.checkedAt), record.timeZone).date < date;
}

export function publicBriefing(record: BriefingRecord, enabled: boolean): MailBriefing {
  const { id, provider, providerAccountId, timeZone, localTime, lookbackHours, weekdaysOnly, checkedAt } = record;
  const status = enabled && !record.stopped ? record.status : 'unavailable';

  return {
    id, provider, providerAccountId, timeZone, localTime, lookbackHours, weekdaysOnly, checkedAt, status,
    ...(status === 'available' && { unread: record.unread, partial: record.partial }),
  };
}
