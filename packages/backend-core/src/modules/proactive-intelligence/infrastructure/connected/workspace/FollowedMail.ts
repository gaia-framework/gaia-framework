import type { Container } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { sameMailbox } from '../../../../../shared/integrations/MailAddress.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { IntegrationTypes } from '../../../../integrations/infrastructure/di/types.js';
import type { DeskAccess } from '../../../../integrations/application/services/desk/DeskAccess.js';
import { DeskHttp, requireVersion, unsupported } from '../../../../integrations/infrastructure/services/desk/DeskHttp.js';
import { followUpTarget, mailSource } from '../../../../integrations/infrastructure/services/desk/DeskMailSources.js';
import type { BriefingRecord, BriefingRequest } from '../../../domain/MailBriefing.js';
import { inboxCount } from './UnreadInbox.js';
import { followAllowed, type FollowRequest, type FollowRecord } from '../../../domain/MailFollowUp.js';
import { MailPollSuspended, type CheckMailRead } from '../../../application/mail/MailPoll.js';
import type { FollowProvider } from '../../../application/mail/MailFollowUps.js';
import type { Account } from '../../../application/Ports.js';
import { accountKey, authorized, type Office, verifyAccount } from './Accounts.js';
import { SourceError } from '../SourceChecks.js';
import { inspectFollowedThread } from './FollowedThread.js';

const blocked = () => new AppError(403, 'Enable Insights access to the selected mailbox.');

function handleMailboxFailure(error: unknown): never {
  // The connection can disappear after discovery or during the final grant check.
  // A provider's missing message or a disabled deployment uses a different code.
  if (error instanceof AppError && error.statusCode === 404 && error.code === 'not_found') throw blocked();
  if (error instanceof SourceError && error.status === 'blocked') throw blocked();
  throw error;
}

export class FollowedMail implements FollowProvider {
  constructor(private readonly services: Container) {}

  enabled() {
    const config = this.services.get<ConfigService>(SharedTypes.ConfigService);

    return config.getOptionalBoolean('proactiveIntelligence.mailEnabled') !== false;
  }

  private requireEnabled(check?: CheckMailRead) {
    if (this.enabled()) return;
    if (check) throw new MailPollSuspended();
    throw blocked();
  }

  private async read<T>(
    account: Account, target: FollowRequest | FollowRecord | BriefingRequest | BriefingRecord,
    work: (http: DeskHttp, sender: string, source: string) => Promise<T>,
    check?: CheckMailRead,
  ): Promise<T> {
    const { userId } = account;
    this.requireEnabled(check);
    const { provider, providerAccountId } = target;
    const office: Office = provider === 'google'
      ? { provider, client: this.services.get(SharedTypes.GoogleIntegrationService) }
      : { provider, client: this.services.get(SharedTypes.MicrosoftIntegrationService) };
    const permission = provider === 'google' ? 'gmail.read' : 'outlook.read';
    const mailboxes = await authorized(office, userId, permission);
    const mailbox = mailboxes.find(row => row.providerAccountId === providerAccountId);
    if (!mailbox) throw blocked();
    const source = 'mail:' + accountKey(mailbox);
    if (!followAllowed(account.settings, source) || ('source' in target && source !== target.source)) throw blocked();
    const access = this.services.get<DeskAccess>(IntegrationTypes.DeskAccess);

    return access.use(userId, target, [permission], async ({ token, sender, verify }) => {
      if (check) await check();
      this.requireEnabled(check);
      const result = await work(new DeskHttp(token), mailbox.email ?? sender, source);
      await verify();
      await verifyAccount(office, userId, mailbox, permission);

      return result;
    }).catch(handleMailboxFailure);
  }

  authorizeBriefing(account: Account, input: BriefingRequest) {
    return this.read(account, input, async (_http, _sender, source) => source);
  }

  countUnread(account: Account, target: BriefingRecord, now: number, check: CheckMailRead) {
    return this.read(account, target, http => inboxCount(http, target, now), check);
  }

  bind(account: Account, request: FollowRequest) {
    return this.read(account, request, async (http, sender, source) => {
      const selected = await mailSource(http, request.provider === 'google', request.messageId, true);
      requireVersion(request.version, selected.entry.version!);
      const target = followUpTarget(selected);
      if (!target || !sameMailbox(selected.entry.email, sender) || target.email !== request.expectedEmail)
        unsupported('Choose a sent message from this mailbox with one recipient.');
      const binding = { source, thread: target.thread, anchor: target.anchor };
      if (await inspectFollowedThread(http, { ...request, ...binding }) !== 'unchanged')
        unsupported('The thread changed. Select the latest sent message.');

      return binding;
    });
  }

  check(account: Account, record: FollowRecord, check: CheckMailRead) {
    return this.read(account, record, http => inspectFollowedThread(http, record), check);
  }
}
