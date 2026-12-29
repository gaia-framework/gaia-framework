import { z } from 'zod';
import type { CalendarIntegrationService } from '../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { day, iso, personal, type Candidate, type Evidence } from '../../../domain/Insight.js';
import {
  collectBounded,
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
import { SourceError } from '../SourceChecks.js';

import { uniqueInstant } from '../../../domain/CommitmentDate.js';
const calendar = z.object({ id: z.string().min(1), name: z.string() });
const instant = z.iso.datetime({ offset: true });
const freeBusy = z.object({
  busy: z.array(z.object({ start: instant, end: instant })),
  errors: z.array(z.unknown()).max(0),
  incomplete: z.literal(false),
});
const scheduleItem = z.object({
  calendarId: z.string(),
  status: z.string().optional(),
  showAs: z.string().optional(),
  incomplete: z.literal(false).optional(),
  start: z.object({ dateTime: instant.optional(), date: z.iso.date().optional() }),
  end: z.object({ dateTime: instant.optional(), date: z.iso.date().optional() }),
});

function overlaps(start: string, end: string, now: number) {
  if (Date.parse(start) >= Date.parse(end)) throw new SourceError('incomplete');
  return Date.parse(start) <= now && now < Date.parse(end);
}

function calendarBlock(raw: unknown, id: string, zone: string) {
  const event = scheduleItem.parse(raw);
  if (event.calendarId !== id) throw new SourceError('blocked');
  if (event.status === 'cancelled' || event.status === 'declined' || event.showAs === 'free') return [];
  const instantFor = (v: typeof event.start) =>
    {
    if (v.dateTime) {
      return Date.parse(v.dateTime);
    }
    if (v.date) {
      return uniqueInstant(v.date, 0, 0, zone);
    }
    return undefined;
  };
  const start = instantFor(event.start),
    end = instantFor(event.end);
  // Exchange permits timed appointments with no duration. They occupy no
  // planning time. A malformed or empty all-day interval is still incomplete.
  if (start === end && event.start.dateTime && event.end.dateTime) return [];
  if (start === undefined || end === undefined || end <= start) throw new SourceError('incomplete');
  return [{ start, end }];
}

function occupied(raw: unknown, calendarId: string, now: number) {
  const event = scheduleItem.parse(raw);
  if (event.calendarId !== calendarId) throw new SourceError('blocked');
  if (event.status === 'cancelled' || event.status === 'declined' || event.showAs === 'free') return false;
  if (event.start.dateTime && event.end.dateTime) {
    if (Date.parse(event.start.dateTime) === Date.parse(event.end.dateTime)) return false;
    return overlaps(event.start.dateTime, event.end.dateTime, now);
  }
  // The provider already intersected all-day occurrences with the requested interval.
  if (event.start.date && event.end.date && event.start.date < event.end.date) return true;
  throw new SourceError('incomplete');
}

const meeting = z.object({
  id: z.string().min(1),
  calendarId: z.string(),
  title: z.string().trim().min(1).max(1024),
  version: z.string().min(1),
  status: z.string(),
  incomplete: z.literal(false).optional(),
  start: z.object({ dateTime: z.iso.datetime({ offset: true }) }),
  end: z.object({ dateTime: z.iso.datetime({ offset: true }) }),
  organizer: z.object({ self: z.boolean() }).optional(),
  attendees: z.array(z.object({ self: z.boolean().optional(), response: z.string().optional() })),
  url: z.string().optional(),
  description: z.string().optional(),
});
const metadata = z.object({
  id: z.string(),
  name: z.string().min(1),
  folder: z.literal(false).optional(),
  trashed: z.literal(false).optional(),
  modifiedTime: z.iso.datetime({ offset: true }),
  url: z.string().optional(),
  webViewLink: z.string().optional(),
});

interface Selection {
  account: OfficeAccount;
  calendarId: string;
  calendarName: string;
  source: string;
  documents?: string;
}

type Event = z.infer<typeof meeting>;

function attending(event: Event, account: OfficeAccount): boolean {
  if (!event.attendees.some((guest) => !guest.self)) return false;
  if (account.provider === 'microsoft') {
    return event.status === 'accepted' || (event.status === 'organizer' && !!event.organizer?.self);
  }
  if (event.status !== 'confirmed') return false;
  const self = event.attendees.find((attendee) => attendee.self);
  return self ? self.response === 'accepted' : !!event.organizer?.self;
}

function calendarTime(value: string, timeZone: string) {
  return (
    new Intl.DateTimeFormat('en', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    }).format(new Date(value)) +
    ' (' +
    timeZone +
    ')'
  );
}

function upcoming(ctx: ReadContext, selection: Selection, event: Event): Candidate | undefined {
  const starts = Date.parse(event.start.dateTime);
  if (event.calendarId !== selection.calendarId || starts <= ctx.now || starts > ctx.now + day) return;
  if (!attending(event, selection.account) || Date.parse(event.end.dateTime) <= starts) return;
  const time = calendarTime(event.start.dateTime, ctx.account.settings.timeZone);
  const url = allowedURL(event.url, [
    'calendar.google.com',
    'www.google.com',
    'outlook.office.com',
    'outlook.live.com',
  ]);
  return {
    ...personal,
    // An RSVP can change the provider version without changing this occurrence.
    key: key(selection.source, event.id, iso(starts)),
    kind: 'meeting',
    title: 'Prepare for ' + event.title.slice(0, 180),
    summary: 'Starts ' + time + '.',
    why: 'An accepted or organized meeting on your selected calendar starts within a day.',
    classification: 'verified',
    urgent: false,
    verifiedAt: iso(ctx.now),
    expiresAt: iso(starts),
    meetingEnd: event.end.dateTime,
    actions: ['draft'],
    evidence: [
      {
        label: selection.calendarName,
        source: selection.source,
        excerpt: event.title + ' · ' + time,
        observedAt: iso(ctx.now),
        ...(url ? { url } : {}),
      },
    ],
  };
}

// Only provider-native file IDs from the event itself. Never dereference a supplied URL.
async function linkedFile(
  office: Office,
  ctx: ReadContext,
  selection: Selection,
  event: Event,
  signal: AbortSignal,
): Promise<Evidence[]> {
  if (!selection.documents || !ctx.account.settings.sources.includes(selection.documents)) return [];
  if (ctx.permitted?.(selection.documents) === false) return [];
  const google =
    /(?:^|[\s(])https:\/\/docs\.google\.com\/(?:document|spreadsheets|presentation)\/d\/([\w-]{10,180})(?:\/|$)/;
  const microsoft = /(?:^|[\s(])https:\/\/onedrive\.live\.com\/\?id=([\w!-]{5,180})(?:[\s&)]|$)/;
  const match = (office.provider === 'google' ? google : microsoft).exec(event.description ?? '');
  if (!match) return [];
  signal.throwIfAborted();
  const providerAccountId = selection.account.providerAccountId;
  const user = ctx.account.userId;
  const result =
    office.provider === 'google'
      ? await office.client.execute(user, 'drive.metadata', { providerAccountId, fileId: match[1] })
      : await office.client.execute(
          user,
          'onedrive.metadata',
          { providerAccountId, itemId: match[1] },
          undefined,
          signal,
        );
  if (result.providerAccountId !== providerAccountId) throw new SourceError('blocked');
  await verifyAccount(
    office,
    user,
    selection.account,
    office.provider === 'google' ? 'drive.read' : 'onedrive.read',
  );
  return linkedEvidence(ctx, result.file, match[1], selection.documents);
}

function linkedEvidence(ctx: ReadContext, raw: unknown, fileId: string, source: string): Evidence[] {
  const file = metadata.safeParse(raw);
  if (!file.success || file.data.id !== fileId) return [];
  const observed = Date.parse(file.data.modifiedTime);
  if (observed < consentSince(ctx.account, source) || observed > ctx.now) return [];
  const url = allowedURL(file.data.webViewLink ?? file.data.url, ['drive.google.com', 'onedrive.live.com']);
  return [
    {
      label: 'Linked document',
      excerpt: file.data.name,
      observedAt: file.data.modifiedTime,
      source,
      ...(url ? { url } : {}),
    },
  ];
}

async function pages(
  service: Pick<CalendarIntegrationService, 'read'>,
  userId: string,
  account: OfficeAccount,
  signal: AbortSignal,
  query?: Record<string, unknown>,
): Promise<unknown[]> {
  const operation = query ? 'events' : 'calendars';
  const result: unknown[] = [];
  let pageToken: string | undefined;
  for (let index = 0; index < 4; index++) {
    signal.throwIfAborted();
    const page = await service.read(
      userId,
      operation,
      {
        ...query,
        providerAccountId: account.providerAccountId,
        pageToken,
        maxResults: 50,
      },
      signal,
    );
    const data = page[operation];
    if (page.providerAccountId !== account.providerAccountId) throw new SourceError('blocked');
    if (page.incomplete || !Array.isArray(data)) throw new SourceError('incomplete');
    if (query && query.calendarId !== page.calendarId) throw new SourceError('blocked');
    result.push(...data);
    if (page.nextPageToken == null) return result;
    pageToken = z.string().min(1).parse(page.nextPageToken);
  }
  throw new SourceError('incomplete');
}

export class CalendarInsights implements Connector {
  constructor(
    private readonly office: Office,
    private readonly service: Pick<CalendarIntegrationService, 'read'>,
  ) {}

  async bindings(
    userId: string,
    signal: AbortSignal,
    grants?: readonly string[],
    failed?: ReadContext['failed'],
  ): Promise<Binding[]> {
    const accounts = await authorized(this.office, userId, 'calendar.read');
    return collectBounded(
      accounts,
      async (account) => {
        const prefix = 'calendar:' + accountKey(account) + ':';
        if (grants && !grants.some((id) => id.startsWith(prefix))) return [];
        const calendars = await pages(this.service, userId, account, signal);
        const docs = this.office.provider === 'google' ? 'drive.read' : 'onedrive.read';
        const capabilities: readonly string[] = account.enabledCapabilities;
        const granted: readonly string[] = account.grantedCapabilities;
        const documents =
          capabilities.includes(docs) && granted.includes(docs)
            ? 'document:' + accountKey(account)
            : undefined;
        const bindings = calendars.map((value) => {
          const item = calendar.parse(value);
          return this.binding({
            account,
            calendarId: item.id,
            calendarName: item.name,
            source: prefix + key(item.id),
            documents,
          });
        });
        if (documents)
          bindings.push({
            source: {
              kind: 'document',
              id: documents,
              label: 'Linked files · ' + account.providerAccountUsername,
              description:
                'Read names and modification times of explicitly linked files on selected calendars.',
            },
            read: async () => [],
          });
        return bindings;
      },
      signal,
      (error, account) => {
        const id = accountKey(account);
        for (const grant of grants ?? []) {
          if (grant.startsWith('calendar:' + id + ':') || grant === 'document:' + id) failed?.(grant, error);
        }
      },
    );
  }

  private async busy(selection: Selection, ctx: ReadContext, signal: AbortSignal) {
    const { account, calendarId } = selection;
    const { userId } = ctx.account;
    const window = { calendarId, timeMin: iso(ctx.now), timeMax: iso(ctx.now + 1000) };
    let busy: boolean;
    if (this.office.provider === 'google') {
      const providerAccountId = account.providerAccountId;
      const result = await this.service.read(
        userId,
        'availability',
        { providerAccountId, ...window },
        signal,
      );
      if (result.providerAccountId !== providerAccountId || result.calendarId !== calendarId)
        throw new SourceError('blocked');
      const intervals = freeBusy.parse(result.availability).busy;
      busy = intervals.some(({ start, end }) => overlaps(start, end, ctx.now));
    } else {
      // Organization getSchedule covers a mailbox, including calendars the owner never selected.
      // Only read this calendar's view and ignore titles, links and descriptions.
      const events = await pages(this.service, userId, account, signal, window);
      busy = events.some((raw) => occupied(raw, calendarId, ctx.now));
    }
    signal.throwIfAborted();
    await verifyAccount(this.office, userId, account, 'calendar.read');
    return busy;
  }

  private async calendarWindow(selection: Selection, ctx: ReadContext, signal: AbortSignal, until: number) {
    const { account, calendarId } = selection;
    const { userId, settings } = ctx.account;
    const window = { calendarId, timeMin: iso(ctx.now), timeMax: iso(until) };
    // Only the selected calendar's time ranges leave this adapter. Never fetch
    // linked files or expose meeting titles for long-range planning.
    const intervals = await (async () => {
      if (this.office.provider !== 'google') {
        const values = await pages(this.service, userId, account, signal, window);
        return values.flatMap((value) => calendarBlock(value, calendarId, settings.timeZone));
      }
      const result = await this.service.read(
        userId,
        'availability',
        { providerAccountId: account.providerAccountId, ...window },
        signal,
      );
      if (result.providerAccountId !== account.providerAccountId || result.calendarId !== calendarId)
        throw new SourceError('blocked');
      return freeBusy.parse(result.availability).busy.map(({ start, end }) => {
        if (Date.parse(end) <= Date.parse(start)) throw new SourceError('incomplete');
        return { start: Date.parse(start), end: Date.parse(end) };
      });
    })();
    signal.throwIfAborted();
    await verifyAccount(this.office, userId, account, 'calendar.read');
    return intervals;
  }

  // On-demand personal picker only. Solo appointments do not become unsolicited meeting alerts.
  private async appointments(selection: Selection, ctx: ReadContext, signal: AbortSignal) {
    const { account, calendarId, source } = selection;
    const user = ctx.account.userId;
    const until = ctx.now + 7 * day;
    const events = await pages(this.service, user, account, signal, {
      calendarId, timeMin: iso(ctx.now), timeMax: iso(until),
    });
    await verifyAccount(this.office, user, account, 'calendar.read');
    return events.flatMap(raw => {
      const event = meeting.safeParse(raw).data;
      if (!event || event.calendarId !== calendarId) return [];
      const starts = Date.parse(event.start.dateTime);
      const own = event.organizer?.self && (account.provider === 'microsoft'
        ? event.status === 'organizer' : event.status === 'confirmed');
      if (!own && !attending(event, account)) return [];
      if (starts <= ctx.now || starts > until || Date.parse(event.end.dateTime) <= starts) return [];
      return [{ source, key: key(user, source, event.id), title: event.title.slice(0,180), startsAt: iso(starts) }];
    });
  }

  private binding(selection: Selection): Binding {
    const label = selection.calendarName + ' · ' + selection.account.providerAccountUsername;
    return {
      source: {
        id: selection.source,
        kind: 'calendar',
        label,
        description: 'Check upcoming meetings. With availability enabled, defer alerts during busy time.',
      },
      appointments: (ctx, signal) => this.appointments(selection, ctx, signal),
      calendarWindow: (ctx, signal, until) => this.calendarWindow(selection, ctx, signal, until),
      busy: (ctx, signal) => this.busy(selection, ctx, signal),
      read: async (ctx, signal) => {
        const events = await pages(this.service, ctx.account.userId, selection.account, signal, {
          calendarId: selection.calendarId,
          timeMin: iso(ctx.now),
          timeMax: iso(ctx.now + day),
        });
        if (events.length > 30) ctx.failed?.(selection.source, new SourceError('incomplete'));
        const rows = await collectBounded(
          events.slice(0, 30),
          async (raw) => {
            const parsed = meeting.safeParse(raw);
            if (!parsed.success) return [];
            const item = upcoming(ctx, selection, parsed.data);
            if (!item) return [];
            const files = await linkedFile(this.office, ctx, selection, parsed.data, signal).catch(
              (error) => {
                if (selection.documents) ctx.failed?.(selection.documents, error);
                return [];
              },
            );
            item.evidence.push(...files);
            return [item];
          },
          signal,
          (error) => ctx.failed?.(selection.source, error),
        );
        if (rows.length)
          await verifyAccount(this.office, ctx.account.userId, selection.account, 'calendar.read');
        return rows;
      },
    };
  }
}
