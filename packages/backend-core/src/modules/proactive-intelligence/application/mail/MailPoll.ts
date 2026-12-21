import { visible } from '../../domain/CategoryPolicy.js';
import type { InsightSettings } from '../../domain/Insight.js';
import type { BriefingRecord } from '../../domain/MailBriefing.js';
import { followAllowed, type FollowRecord } from '../../domain/MailFollowUp.js';
import type { Account, Repository } from '../Ports.js';

export const mailEnabled = (account: Pick<Account, 'settings'>, settings: InsightSettings) =>
  settings.enabled && !settings.shadow && visible(settings, 'follow_up')
  && account.settings.enabled && !account.settings.paused && !account.settings.shadow
  && account.settings.categories.includes('follow_up');

export class MailPollSuspended extends Error {}
export type CheckMailRead = () => Promise<void>;
export type MailPoll = (target: FollowRecord | BriefingRecord) => CheckMailRead;

// A user can cancel a single check, pause Insights or switch to shadow mode
// while an earlier batch runs or a provider credential is being acquired.
export function mailPoll(
  db: Pick<Repository, 'mailLease'>, account: Account, token: string,
  settings: InsightSettings, clock: () => number, signal?: AbortSignal,
): MailPoll {
  return target => async () => {
    const current = await db.mailLease(account, token, clock());
    if (signal?.aborted || !current || !mailEnabled(current, settings) || !followAllowed(current.settings, target.source))
      throw new MailPollSuspended();
    const rows = 'thread' in target ? current.continuity?.mailFollowUps : current.continuity?.mailBriefings;
    if (!rows?.some(row => row.id === target.id && row.source === target.source && !row.stopped))
      throw new MailPollSuspended();
  };
}
