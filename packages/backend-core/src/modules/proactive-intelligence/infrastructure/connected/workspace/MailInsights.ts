import { z } from 'zod';
import { SourceError } from '../SourceChecks.js';
import type { MicrosoftGraphGateway } from '../../../../integrations/application/ports/providers/MicrosoftGraphGateway.js';
import type { MicrosoftIntegrationAppService } from '../../../../integrations/application/services/microsoft/MicrosoftIntegrationAppService.js';
import { day, iso, type Candidate } from '../../../domain/Insight.js';
import {
  collectBounded,
  commitments,
  consentSince,
  key,
  type Binding,
  type Connector,
  type ReadContext,
} from '../Binding.js';
import {
  accountKey,
  allowedURL,
  authorized,
  verifyAccount,
  type Office,
  type OfficeAccount,
} from './Accounts.js';

interface Message {
  id: string;
  at: number;
  from: string;
  sent: boolean;
  url?: string;
}

const gmailMessage = z.object({
  id: z.string().min(1),
  threadId: z.string(),
  internalDate: z.string().regex(/^\d{12,14}$/),
  labelIds: z.array(z.string()),
  from: z.string(),
  url: z.string().optional(),
});
const mailbox = z.object({ emailAddress: z.object({ address: z.email() }) });
const outlookMessage = z.object({
  id: z.string().min(1),
  conversationId: z.string(),
  from: mailbox,
  sender: mailbox,
  isDraft: z.literal(false),
  sentDateTime: z.iso.datetime({ offset: true }),
  receivedDateTime: z.iso.datetime({ offset: true }),
  parentFolderId: z.string().min(1),
  webLink: z.string().optional(),
});

export interface OutlookAccess {
  accounts: Pick<MicrosoftIntegrationAppService, 'withAccess'>;
  graph: Pick<MicrosoftGraphGateway, 'listAll' | 'request'>;
}

function reference(text: string, provider: Office['provider']) {
  if (!/\b(?:follow up|awaiting a reply|waiting for a reply|expecting a response)\b/i.test(text)) return;
  const hits = [
    ...text.matchAll(/\b(gmail|outlook) (?:thread|conversation)[: ]+([\w+/=-]{6,256})(?=$|[.,\s)])/gi),
  ];
  if (hits.length !== 1 || hits[0][1].toLowerCase() !== (provider === 'google' ? 'gmail' : 'outlook')) return;
  return hits[0][2];
}

function gmailRow(value: unknown, thread: string): Message {
  const row = gmailMessage.parse(value);
  const email = /^(?:[^<>,]*<([^<>]+)>|([^<>,]+))$/.exec(row.from.trim());
  if (row.threadId !== thread || row.labelIds.includes('DRAFT')) throw new Error('Unverified Gmail thread');
  return {
    id: row.id,
    at: Number(row.internalDate),
    from: z.email().parse(email?.[1] ?? email?.[2]),
    sent: row.labelIds.includes('SENT'),
    url: allowedURL(row.url, ['mail.google.com']),
  };
}

const gmailPage = z.object({
  providerAccountId: z.string(),
  id: z.string(),
  incomplete: z.literal(false).optional(),
  totalMessages: z.number().int().positive(),
  messages: z.array(z.unknown()),
  messageOffset: z.number(),
  nextMessageOffset: z.number().optional(),
  truncated: z.boolean(),
});

async function gmail(
  office: Extract<Office, { provider: 'google' }>,
  owner: string,
  providerAccountId: string,
  thread: string,
  signal: AbortSignal,
) {
  const messages: Message[] = [];
  let size: number | undefined;
  for (let page = 0; page < 4; page++) {
    signal.throwIfAborted();
    const result = gmailPage.parse(
      await office.client.execute(owner, 'gmail.thread', {
        providerAccountId,
        threadId: thread,
        maxMessages: 20,
        messageOffset: messages.length,
      }),
    );
    if (result.providerAccountId !== providerAccountId || result.id !== thread)
      throw new SourceError('blocked');
    if (result.messageOffset !== messages.length) throw new SourceError('incomplete');
    size ??= result.totalMessages;
    if (result.totalMessages !== size) throw new SourceError('incomplete');
    messages.push(...result.messages.map((value) => gmailRow(value, thread)));
    if (!result.truncated && messages.length === size) return messages;
    if (!result.truncated || result.nextMessageOffset !== messages.length) throw new SourceError('incomplete');
  }
  throw new SourceError('incomplete');
}

async function outlook(
  { accounts, graph }: OutlookAccess,
  owner: string,
  id: string,
  thread: string,
  signal: AbortSignal,
): Promise<Message[]> {
  return accounts.withAccess(
    owner,
    id,
    'outlook.read',
    async (token, account, verify) => {
      if (account.providerAccountId !== id) throw new SourceError('blocked');
      const sent = await graph.request(token, 'GET', '/me/mailFolders/sentitems?$select=id', undefined, signal);
      if (typeof sent.id !== 'string' || !sent.id) return [];
      const query = new URLSearchParams({
        $filter: "conversationId eq '" + thread + "'",
        $select: 'id,conversationId,from,sender,isDraft,sentDateTime,receivedDateTime,parentFolderId,webLink',
        $top: '50',
      });
      let complete = true;
      const rows = await graph.listAll(token, '/me/messages?' + query.toString(), signal, () => {
        complete = false;
      });
      await verify();
      if (!complete) throw new SourceError('incomplete');
      return rows.map((raw) => {
        const row = outlookMessage.parse(raw);
        const from = row.from.emailAddress.address;
        if (row.conversationId !== thread || from !== row.sender.emailAddress.address)
          throw new Error('Ambiguous conversation');
        return {
          id: row.id,
          from,
          sent: row.parentFolderId === sent.id,
          at: Math.max(Date.parse(row.sentDateTime), Date.parse(row.receivedDateTime)),
          url: allowedURL(row.webLink, ['outlook.office.com', 'outlook.live.com']),
        };
      });
    },
    signal,
  );
}

function lastOutbound(messages: Message[], owner: string) {
  if (new Set(messages.map((message) => message.id)).size !== messages.length) return;
  if (messages.some((message) => message.sent && message.from.toLowerCase() !== owner.toLowerCase())) return;
  const sorted = messages.sort((a, b) => a.at - b.at);
  const last = sorted.at(-1);
  // A draft, reply, receipt, alias, automatic response, timestamp tie or missing page makes
  // absence uncertain. This adapter makes no statements about other conversations.
  if (!last?.sent || sorted.at(-2)?.at === last.at) return;
  return last;
}

function followUps(
  ctx: ReadContext,
  messages: Message[],
  mailbox: OfficeAccount,
  source: string,
  items: Candidate[],
): Candidate[] {
  const owner = mailbox.email ?? mailbox.providerAccountUsername;
  const last = lastOutbound(messages, owner);
  if (!last || last.at < consentSince(ctx.account, source) || ctx.now - last.at < 2 * day) return [];
  return items.map((item) => ({
    ...ctx.scope,
    key: key(source, item.key, last.id),
    kind: 'follow_up',
    title: 'A thread to follow up on',
    summary: 'Your message was the last one visible in the selected thread when checked.',
    why: 'You identified this thread for follow-up. At least two days have passed. Replies elsewhere are unknown.',
    classification: 'supported',
    urgent: false,
    verifiedAt: iso(ctx.now),
    expiresAt: item.expiresAt,
    actions: ['draft'],
    evidence: [
      ...item.evidence,
      {
        source,
        label: owner,
        excerpt: 'Last visible message · Sent by you',
        observedAt: iso(last.at),
        ...(last.url ? { url: last.url } : {}),
      },
    ],
  }));
}

function targetsMailbox(text: string, account: OfficeAccount, accounts: OfficeAccount[], soleGrant: boolean) {
  // A named mailbox must never fall back to another grant after revocation or disconnection.
  const words = new Set(
    text
      .toLowerCase()
      .split(/[\s,;:<>()"“”]+/)
      .map((word) => word.replace(/[.!?]$/, '')),
  );
  const named = accounts.filter((row) =>
    [row.email, row.providerAccountUsername].some((name) => name && words.has(name.toLowerCase())),
  );
  const addresses = [...words].filter((word) => word.includes('@'));
  if (!named.length) return soleGrant && !addresses.length;
  return named.length === 1 && named[0] === account && addresses.length <= 1;
}

function linkedThreads(ctx: ReadContext, account: OfficeAccount, accounts: OfficeAccount[]) {
  const selected = accounts.filter((row) => ctx.account.settings.sources.includes('mail:' + accountKey(row)));
  const linked = new Map<string, Candidate[]>();
  if (!selected.includes(account)) return linked;
  for (const item of commitments(ctx)) {
    const thread = reference(item.summary, account.provider);
    if (!thread || !targetsMailbox(item.summary, account, accounts, selected.length === 1)) continue;
    const items = linked.get(thread) ?? [];
    items.push(item);
    linked.set(thread, items);
  }
  return linked;
}

export class MailInsights implements Connector {
  constructor(
    private readonly office: Office,
    private readonly microsoft?: OutlookAccess,
  ) {}

  async bindings(userId: string): Promise<Binding[]> {
    const google = this.office.provider === 'google';
    const capability = google ? 'gmail.read' : 'outlook.read';
    const accounts = await authorized(this.office, userId, capability);
    return accounts.map((account) => {
      const id = 'mail:' + accountKey(account);
      const label = (google ? 'Gmail' : 'Outlook') + ' · ' + account.providerAccountUsername;
      return {
        source: {
          id,
          kind: 'mail',
          label,
          description: 'Review only threads explicitly named by ID in follow-up commitments. No mail is sent.',
        },
        read: async (ctx, signal) => {
          const linked = linkedThreads(ctx, account, accounts);
          if (linked.size > 5) ctx.failed?.(id, new SourceError('incomplete'));
          const rows = await collectBounded(
            [...linked].slice(0, 5),
            async ([thread, items]) => {
              const messages = await this.read(userId, account.providerAccountId, thread, signal);
              return followUps(ctx, messages, account, id, items);
            },
            signal,
            (error) => ctx.failed?.(id, error),
          );
          if (rows.length) await verifyAccount(this.office, userId, account, capability);
          return rows;
        },
      };
    });
  }

  private async read(owner: string, accountId: string, thread: string, signal: AbortSignal) {
    if (this.office.provider === 'google') return gmail(this.office, owner, accountId, thread, signal);
    if (!this.microsoft) return [];
    return outlook(this.microsoft, owner, accountId, thread, signal);
  }
}
