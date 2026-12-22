import { randomUUID } from 'node:crypto';
import { AppError } from '../../../../shared/types/errorTypes.js';
import { emptyContinuity } from '../../domain/continuity/Continuity.js';
import { iso, type InsightSettings } from '../../domain/Insight.js';
import { briefingDue, publicBriefing, type BriefingRecord, type BriefingRequest } from '../../domain/MailBriefing.js';
import { followAllowed } from '../../domain/MailFollowUp.js';
import type { Account, Repository, Sources } from '../Ports.js';
import { mailEnabled, MailPollSuspended, type CheckMailRead, type MailPoll } from './MailPoll.js';

export interface BriefingProvider {
  enabled(): boolean;
  authorizeBriefing(account: Account, input: BriefingRequest): Promise<string>;
  countUnread(account: Account, target: BriefingRecord, now: number, check: CheckMailRead): Promise<{ unread: number; partial: boolean }>;
}

type Source = Pick<Sources, 'followedMail'>;

const blocked = () => new AppError(403, 'Enable personal Insights, follow-ups and access to this mailbox.');

export class MailBriefings {
  constructor(
    private readonly db: Pick<Repository, 'account' | 'save' | 'changed'>,
    private readonly sources: Source,
    private readonly config: InsightSettings,
    private readonly clock: () => number,
  ) {}

  async list(owner: string) {
    const account = await this.db.account(owner);
    const enabled = mailEnabled(account, this.config) && !!this.sources.followedMail?.enabled();
    const rows = account.continuity?.mailBriefings ?? [];

    return { items: rows.map(row => publicBriefing(row, enabled && followAllowed(account.settings, row.source))) };
  }

  async create(owner: string, input: BriefingRequest, authorize?: () => Promise<void>) {
    const account = await this.db.account(owner);
    if (!mailEnabled(account, this.config) || !this.sources.followedMail?.enabled()) throw blocked();
    const rows = account.continuity?.mailBriefings ?? [];
    if (rows.some(row => row.provider === input.provider && row.providerAccountId === input.providerAccountId))
      throw new AppError(409, 'Remove the existing briefing for this mailbox before scheduling another.');
    if (rows.length >= 5) throw new AppError(422, 'You can schedule up to five mailboxes.');
    const source = await this.sources.followedMail.authorizeBriefing(account, input);
    if (!followAllowed(account.settings, source)) throw blocked();
    if (authorize) await authorize();
    const record: BriefingRecord = {
      ...input, id: randomUUID(), source, createdAt: this.clock(), status: 'scheduled',
    };
    await this.save(account, [record, ...rows]);

    return publicBriefing(record, true);
  }

  async cancel(owner: string, id: string, authorize?: () => Promise<void>) {
    const account = await this.db.account(owner);
    const rows = account.continuity?.mailBriefings ?? [];
    if (!rows.some(row => row.id === id)) throw new AppError(404, 'Briefing unavailable.');
    if (authorize) await authorize();
    await this.save(account, rows.filter(row => row.id !== id));

    return { cancelled: true };
  }

  private async save(account: Account, mailBriefings: BriefingRecord[]) {
    const next = { ...(account.continuity ?? emptyContinuity()), mailBriefings };
    const preferences = { ...account.settings, revision: account.revision + 1 };
    if (!await this.db.save(account, preferences, this.clock(), undefined, { next, mailChanged: true }))
      throw new AppError(409, 'Refresh your mail briefings before continuing.');
    await this.db.changed?.(account.userId, 'preferences');
  }
}

async function observe(
  provider: BriefingProvider, account: Account, record: BriefingRecord, now: number, poll: MailPoll,
): Promise<BriefingRecord> {
  if (!briefingDue(record, now)) return record;
  const checkedAt = iso(now);
  try {
    if (!followAllowed(account.settings, record.source)) throw blocked();
    const check = poll(record);
    await check();
    const { unread, partial } = await provider.countUnread(account, record, now, check);

    return { ...record, checkedAt, status: 'available', unread, partial };
  } catch (error) {
    if (error instanceof MailPollSuspended) return record;
    const stopped = error instanceof AppError && [401, 403].includes(error.statusCode);

    return { ...record, checkedAt, status: 'unavailable', unread: undefined, partial: undefined, stopped };
  }
}

// No candidate, prompt, model or notification. Only the owner sees the result.
export async function observeBriefings(
  account: Account, sources: Source, settings: InsightSettings, now: number, poll: MailPoll,
): Promise<Account> {
  const records = account.continuity?.mailBriefings;
  const provider = sources.followedMail;
  if (!records?.length || !mailEnabled(account, settings) || !provider?.enabled()) return account;
  const next: BriefingRecord[] = [];
  for (let i = 0; i < records.length; i += 2) {
    const batch = records.slice(i, i + 2);

    next.push(...await Promise.all(batch.map(row => observe(provider, account, row, now, poll))));
  }

  return { ...account, continuity: { ...account.continuity!, mailBriefings: next } };
}
