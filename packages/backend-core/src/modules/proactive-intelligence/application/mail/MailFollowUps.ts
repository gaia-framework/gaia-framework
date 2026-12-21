import { randomUUID } from 'node:crypto';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { emptyContinuity } from '../../domain/continuity/Continuity.js';
import { day, iso, type InsightSettings } from '../../domain/Insight.js';
import {
  followAllowed,
  followExpired,
  publicFollow,
  type FollowRecord,
  type FollowRequest,
} from '../../domain/MailFollowUp.js';
import type { Account, Repository, Sources } from '../Ports.js';
import { mailEnabled, MailPollSuspended, type CheckMailRead, type MailPoll } from './MailPoll.js';
import type { BriefingProvider } from './MailBriefings.js';

export interface FollowProvider extends BriefingProvider {
  bind(account: Account, request: FollowRequest): Promise<Pick<FollowRecord, 'source' | 'thread' | 'anchor'>>;
  check(account: Account, record: FollowRecord, check: CheckMailRead): Promise<'unchanged' | 'reply' | 'check'>;
}

const finished = (record: FollowRecord) => !!record.stopped || record.status === 'reply' || record.status === 'check';
const blocked = () => new AppError(403, 'Enable personal Insights, follow-ups and the selected mailbox first.');
const stale = () => new AppError(409, 'Your follow-ups changed. Refresh before continuing.');

export class MailFollowUps {
  constructor(
    private readonly db: Pick<Repository, 'account' | 'save' | 'changed'>,
    private readonly sources: Pick<Sources, 'followedMail'>,
    private readonly config: InsightSettings,
    private readonly clock: () => number,
  ) {}

  async list(owner: string) {
    const account = await this.db.account(owner);
    const now = this.clock();
    const enabled = mailEnabled(account, this.config) && this.sources.followedMail?.enabled();
    const items = (account.continuity?.mailFollowUps ?? []).map(record => {
      const item = publicFollow(record, now);
      if (!enabled && !finished(record) && item.status !== 'expired')
        item.status = 'unavailable';

      return item;
    });

    return { items };
  }

  async create(owner: string, input: FollowRequest, authorize?: () => Promise<void>) {
    const account = await this.db.account(owner);
    if (!mailEnabled(account, this.config) || !this.sources.followedMail?.enabled()) throw blocked();
    const due = Date.parse(input.dueAt);
    const now = this.clock();
    if (!Number.isFinite(due) || due <= now || due > now + 90 * day)
      throw new AppError(400, 'Choose a future follow-up time within 90 days.');
    const rows = (account.continuity?.mailFollowUps ?? []).filter(item => !followExpired(item, now));
    if (rows.filter(item => !finished(item)).length >= 5)
      throw new AppError(422, 'You can follow up to five threads. Cancel a follow-up to add another.');
    const binding = await this.sources.followedMail.bind(account, input);
    if (!followAllowed(account.settings, binding.source)) throw blocked();
    if (rows.some(item => item.source === binding.source && item.thread === binding.thread && !finished(item)))
      throw new AppError(409, 'You already follow this thread.');
    if (authorize) await authorize();
    const createdAt = this.clock();
    if (createdAt >= due) throw stale();
    const { provider, providerAccountId, messageId, expectedEmail, dueAt, timeZone } = input;
    const record: FollowRecord = {
      id: randomUUID(), provider, providerAccountId, messageId, expectedEmail, dueAt, timeZone,
      createdAt, checkedAt: iso(createdAt), status: 'waiting', ...binding,
    };

    await this.save(account, [record, ...rows.filter(item => !finished(item)), ...rows.filter(finished).slice(0, 10)]);

    return publicFollow(record, createdAt);
  }

  async cancel(owner: string, id: string, authorize?: () => Promise<void>) {
    const account = await this.db.account(owner);
    const rows = account.continuity?.mailFollowUps ?? [];
    if (!rows.some(item => item.id === id)) throw new AppError(404, 'Follow-up unavailable.');
    if (authorize) await authorize();
    await this.save(account, rows.filter(item => item.id !== id));

    return { cancelled: true };
  }

  private async save(account: Account, mailFollowUps: FollowRecord[]) {
    const next = { ...(account.continuity ?? emptyContinuity()), mailFollowUps };
    const preferences = { ...account.settings, revision: account.revision + 1 };

    if (!await this.db.save(account, preferences, this.clock(), undefined, { next, mailChanged: true })) throw stale();
    await this.db.changed?.(account.userId, 'preferences');
  }
}

async function observe(
  provider: FollowProvider, account: Account, record: FollowRecord, now: number, poll: MailPoll,
): Promise<FollowRecord> {
  const due = Date.parse(record.dueAt);
  if (finished(record) || followExpired(record, now)) return record;
  if (!followAllowed(account.settings, record.source)) return { ...record, status: 'unavailable' };
  const last = Date.parse(record.checkedAt ?? '');
  if (last <= now && now - last < 5 * 60_000 && !(last < due && due <= now)) return record;
  const checkedAt = iso(now);

  try {
    const check = poll(record);
    await check();
    const result = await provider.check(account, record, check);
    const status = result === 'unchanged' ? (now >= due ? 'due' : 'waiting') : result;

    return { ...record, checkedAt, status };
  } catch (error) {
    if (error instanceof MailPollSuspended) return record;
    // A revoked account stops the watch. A temporary outage never means "no reply".
    const revoked = error instanceof AppError && [401, 403].includes(error.statusCode);

    return { ...record, checkedAt, status: 'unavailable', stopped: revoked };
  }
}

/** Worker only. Foreground reads cannot start a mailbox poll. */
export async function observeMail(
  account: Account, sources: Pick<Sources, 'followedMail'>, settings: InsightSettings, now: number, poll: MailPoll,
): Promise<Account> {
  const rows = account.continuity?.mailFollowUps;
  if (!rows?.length || !mailEnabled(account, settings) || !sources.followedMail?.enabled()) return account;
  const next: FollowRecord[] = [];
  for (let i = 0; i < rows.length; i += 2) {
    const pair = rows.slice(i, i + 2).filter(row => now < Date.parse(row.dueAt) + 14 * day);
    next.push(...await Promise.all(pair.map(row => observe(sources.followedMail!, account, row, now, poll))));
  }

  return { ...account, continuity: { ...account.continuity!, mailFollowUps: next } };
}
