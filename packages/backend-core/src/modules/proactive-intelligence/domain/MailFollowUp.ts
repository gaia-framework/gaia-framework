import { day, iso, personal, type Candidate, type Preferences } from './Insight.js';

export interface FollowRequest {
  provider: 'google' | 'microsoft';
  providerAccountId: string;
  messageId: string;
  version: string;
  expectedEmail: string;
  dueAt: string;
  timeZone: string;
}

export type FollowStatus = 'waiting' | 'due' | 'reply' | 'check' | 'unavailable' | 'expired';

export interface FollowUp extends Omit<FollowRequest, 'version'> {
  id: string;
  status: FollowStatus;
  checkedAt?: string;
}

// Internal binding, never serialized to the public response or a chat.
export interface FollowRecord extends FollowUp {
  source: string;
  thread: string;
  anchor: string;
  createdAt: number;
  stopped?: boolean;
}

export function followAllowed(settings: Preferences, source: string) {
  return settings.enabled && settings.categories.includes('follow_up') && settings.sources.includes(source);
}

export function followExpired(record: FollowRecord, now: number) {
  return now >= Date.parse(record.dueAt) + 7 * day;
}

export function followStatus(record: FollowRecord, now: number): FollowStatus {
  if (followExpired(record, now)) return 'expired';
  if (record.status === 'reply' || record.status === 'check') return record.status;
  const checked = Date.parse(record.checkedAt ?? '');
  if (!Number.isFinite(checked) || now - checked > 30 * 60_000) return 'unavailable';

  // A deadline can fall between sweeps. Only a mailbox check can move waiting to due.
  if (record.status === 'due' && checked < Date.parse(record.dueAt)) return 'unavailable';

  return record.status;
}

export function publicFollow(record: FollowRecord, now: number): FollowUp {
  const { id, provider, providerAccountId, messageId, expectedEmail, dueAt, timeZone, checkedAt } = record;

  return {
    id, provider, providerAccountId, messageId, expectedEmail, dueAt, timeZone, checkedAt,
    status: followStatus(record, now),
  };
}

export function followCandidate(record: FollowRecord, now: number): Candidate[] {
  const status = followStatus(record, now);
  if (status !== 'due' && status !== 'check') return [];
  const uncertain = status === 'check';

  return [{
    ...personal,
    kind: 'follow_up',
    key: 'mail-follow:' + record.id,
    title: uncertain ? 'Check a change in your mail thread' : 'Check your selected mail thread',
    summary: uncertain
      ? 'The thread changed. Tracking stopped because the new message could not be verified as a reply.'
      : 'At your chosen follow-up time, no reply was visible in the selected thread.',
    why: 'You chose to follow this sent message. Replies outside this thread are unknown. No email was sent.',
    classification: 'supported',
    urgent: false,
    verifiedAt: record.checkedAt!,
    expiresAt: iso(Date.parse(record.dueAt) + 7 * day),
    actions: [],
    evidence: [{
      source: record.source, observedAt: iso(record.createdAt),
      label: record.provider === 'google' ? 'Gmail follow-up' : 'Outlook follow-up',
      excerpt: 'Review the thread with ' + record.expectedEmail + ' in Desk.',
    }],
  }];
}
