import { strict as assert } from 'node:assert';
import { Container } from 'inversify';
import sinon from 'sinon';
import { ExternalProviderRejection } from '../../../../../shared/integrations/ExternalProviderRejection.js';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { DeviceTypes } from '../../../../devices/infrastructure/di/types.js';
import { IntegrationTypes } from '../../../../integrations/infrastructure/di/types.js';
import { microsoftEvent } from '../../../../integrations/application/services/microsoft/calendar/MicrosoftCalendarContent.js';
import type { Account, SourceDiagnostic } from '../../../application/Ports.js';
import { hash, reference } from '../../../application/Selection.js';
import { defaults, personal, iso, day, type Candidate } from '../../../domain/Insight.js';
import { deadlineHint } from '../workspace/MailInsights.js';
import { emptyContinuity } from '../../../domain/continuity/Continuity.js';
import { ConnectedSources } from '../ConnectedSources.js';
import { dependencyNumber } from '../github/GitHubDependencies.js';
import { memoryRules } from '../../../domain/MemoryRules.js';

const now = Date.parse('2026-12-12T14:00:00Z');
const owner = 'owner';
const email = 'owner@example.org';
const calendarId = 'calendar-A';
const providerAccountId = 'account-A';

function workspace(provider = 'google') {
  const capabilities = ['gmail.read', 'drive.read', 'calendar.read', 'outlook.read'];
  return {
    provider,
    providerAccountId,
    email,
    providerAccountUsername: email,
    status: 'connected',
    grantedCapabilities: capabilities,
    enabledCapabilities: capabilities,
    tenantId: 'tenant-A',
  };
}

function commitment(summary: string): Candidate {
  return {
    ...personal,
    key: 'item',
    kind: 'commitment',
    title: 'Review',
    summary,
    why: 'Reminder',
    verifiedAt: iso(now),
    expiresAt: iso(now + day),
    classification: 'supported',
    urgent: false,
    evidence: [{ label: 'Memory', source: 'memory', observedAt: iso(now - 4 * day), excerpt: summary }],
    actions: [],
  };
}

const event = {
  calendarId,
  id: 'event-1',
  version: 'v1',
  title: 'Planning',
  status: 'confirmed',
  start: { dateTime: iso(now + 3600_000) },
  end: { dateTime: iso(now + 7200_000) },
  attendees: [{ self: true, response: 'accepted' }, { self: false }],
  description: 'https://docs.google.com/document/d/meetingAgendaId/edit',
};

function fixture(features: string[]) {
  const container = new Container();
  container.bind(SharedTypes.ConfigService).toConstantValue({
    getOptionalBoolean: (path: string) =>
      features.some((feature) => path === 'proactiveIntelligence.' + feature + 'Enabled'),
  });
  const account: Account = {
    userId: owner,
    since: now - 7 * day,
    revision: 1,
    due: now,
    settings: { ...defaults(), enabled: true, sources: [] },
  };
  const sources = new ConnectedSources(container);
  async function grant(...kinds: string[]) {
    const all = await sources.catalog(owner);
    account.settings.sources = [
      'memory',
      ...all.filter((source) => kinds.includes(source.kind)).map((source) => source.id),
    ];
    assert.ok(account.settings.sources.length > 1);
  }
  const read = (items: Candidate[] = []) => sources.collect(account, personal, now, items);
  return { container, account, sources, grant, read };
}

describe('Proactive Intelligence connected sources', () => {
  afterEach(() => sinon.restore());

  it('does not discover disabled providers or read ungranted resources', async () => {
    const disabled = fixture([]);
    const provider = { listAccounts: sinon.stub().rejects() };
    disabled.container.bind(SharedTypes.GoogleIntegrationService).toConstantValue(provider);
    assert.deepEqual(await disabled.sources.catalog(owner), []);
    const enabled = fixture(['calendar', 'mail']);
    enabled.container.bind(SharedTypes.GoogleIntegrationService).toConstantValue(provider);
    assert.deepEqual(await enabled.read(), []);
    assert.equal(provider.listAccounts.callCount, 0);
  });

  it('checks only granted Google calendar intervals after opt-in, including focus blocks without attendees', async () => {
    const { account, container, sources, grant } = fixture(['calendar']);
    const listAccounts = sinon.stub().resolves({ accounts: [workspace()] });
    const execute = sinon.stub().rejects();
    const read = sinon.stub();
    read.withArgs(owner, 'calendars').resolves({
      providerAccountId,
      calendars: [
        { id: calendarId, name: 'Work' },
        { id: 'other', name: 'Private' },
      ],
    });
    const availability = read.withArgs(owner, 'availability');
    const interval = { start: iso(now), end: iso(now + 60_000) };
    const result = {
      providerAccountId,
      calendarId,
      availability: { busy: [interval], errors: [], incomplete: false },
    };
    availability.resolves(result);
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({ listAccounts, execute });
    container.bind(SharedTypes.GoogleCalendarService).toConstantValue({ read });
    await grant('calendar', 'document');
    const [memory, work, , documents] = account.settings.sources;
    account.settings.sources = [memory, work, documents];
    account.settings.categories = [];
    listAccounts.resetHistory();
    assert.equal(await sources.busy(account, now), false);
    account.settings.respectAvailability = true;
    account.settings.paused = true;
    assert.equal(await sources.busy(account, now), false);
    account.settings.paused = false;
    account.settings.shadow = true;
    assert.equal(await sources.busy(account, now), false);
    account.settings.shadow = false;
    assert.equal(listAccounts.callCount, 0);
    assert.equal(await sources.busy(account, now), true);
    assert.equal(availability.callCount, 1);
    assert.deepEqual(availability.firstCall.args[2], {
      providerAccountId,
      calendarId,
      timeMin: iso(now),
      timeMax: iso(now + 1000),
    });
    assert.equal(await sources.busy(account, now + 60_000), false);
    result.availability.incomplete = true;
    await assert.rejects(sources.busy(account, now), /incomplete/);
    result.availability.incomplete = false;
    listAccounts.resolves({ accounts: [] });
    await assert.rejects(sources.busy(account, now), /incomplete/);
    assert.equal(availability.callCount, 3);
    assert.equal(execute.callCount, 0);
  });

  it('offers solo events only on request and rejects cancelled, ambiguous or stale selections',async()=>{
    const {account,container,sources,grant,read:collect}=fixture(['calendar']);
    const listAccounts=sinon.stub().resolves({accounts:[workspace('microsoft')]});
    const read=sinon.stub();
    read.withArgs(owner,'calendars').resolves({providerAccountId,calendars:[{id:calendarId,name:'Work'}]});
    const solo={...event,organizer:{self:true},status:'organizer',attendees:[]};
    const events=read.withArgs(owner,'events').resolves({providerAccountId,calendarId,events:[
      solo,{...solo,status:'cancelled'}, {...solo,organizer:{self:false}}, {...solo,calendarId:'wrong'},
      {...solo,incomplete:true}, {...solo,start:{dateTime:iso(now-1000)}},
    ]});
    container.bind(SharedTypes.MicrosoftIntegrationService).toConstantValue({listAccounts});
    container.bind(SharedTypes.MicrosoftCalendarService).toConstantValue({read});
    assert.deepEqual((await sources.appointments(account,now)).items,[]);
    assert.equal(events.callCount,0);
    await grant('calendar');
    const list=await sources.appointments(account,now);
    assert.equal(list.items.length,1);
    assert.equal(list.items[0].title,solo.title);
    assert.equal(list.items[0].key.length,43);
    assert(!JSON.stringify(list).includes(solo.description));
    assert(!JSON.stringify(list).includes(solo.id));
    assert.equal((await collect()).length,0);
    account.settings.sources=[];
    assert.deepEqual((await sources.appointments(account,now)).items,[]);
  });
  it('limits Microsoft busy checks to the selected calendar view, never the whole mailbox schedule', async () => {
    const { account, container, sources, grant } = fixture(['calendar']);
    const listAccounts = sinon.stub().resolves({ accounts: [workspace('microsoft')] });
    const read = sinon.stub();
    read.withArgs(owner, 'calendars').resolves({
      providerAccountId,
      calendars: [{ id: calendarId, name: 'Work' }],
    });
    const item = { calendarId, start: { dateTime: iso(now - 5000) }, end: { dateTime: iso(now + 5000) } };
    const events = read.withArgs(owner, 'events');
    const respond = (changes: object) =>
      events.resolves({
        calendarId,
        providerAccountId,
        events: [{ ...item, ...changes }],
      });
    container.bind(SharedTypes.MicrosoftIntegrationService).toConstantValue({ listAccounts });
    container.bind(SharedTypes.MicrosoftCalendarService).toConstantValue({ read });
    await grant('calendar');
    account.settings.respectAvailability = true;
    const marker = { ...item, start: item.end };
    events.resolves({ calendarId, providerAccountId, events: [marker, item] });
    assert.deepEqual(await sources.calendarWindow(account, now, now + 42 * day), {
      busy: [{ start: now - 5000, end: now + 5000 }],
      incomplete: false,
    });
    respond(marker);
    assert.equal(await sources.busy(account, now), false);
    respond({ status: 'organizer' });
    assert.equal(await sources.busy(account, now), true);
    for (const status of ['cancelled', 'declined']) {
      respond({ status });
      assert.equal(await sources.busy(account, now), false);
    }
    respond({ status: 'accepted', showAs: 'free' });
    assert.equal(await sources.busy(account, now), false);
    respond({ start: item.end, end: item.start });
    assert.equal((await sources.calendarWindow(account, now, now + 42 * day)).incomplete, true);
    respond({ calendarId: 'other' });
    await assert.rejects(sources.busy(account, now), /incomplete/);
    assert.equal(read.withArgs(owner, 'availability').callCount, 0);
  });

  it('honors only fresh device availability telemetry from the exact stream and owner', async () => {
    const { account, container, sources, grant } = fixture(['device']);
    const device = {
      userId: owner,
      id: 'device1',
      trusted: true,
      status: 'online',
      supportedEvents: ['metric.sample', 'device.activity', 'focus.changed'],
    };
    const sample = {
      userId: owner,
      deviceId: device.id,
      sessionId: 'session',
      eventType: 'device.activity',
      id: 'event1',
      occurredAt: new Date(now - 1000),
      receivedAt: new Date(now - 500),
    };
    const listEvents = sinon.stub();
    container.bind(DeviceTypes.ConnectedDeviceAppService).toConstantValue({
      listDevices: sinon.stub().resolves([device]),
      getDevice: sinon.stub().resolves(device),
      listEvents,
    });
    await grant('device');
    account.settings.respectAvailability = true;
    const [memory, metric, activity] = account.settings.sources;
    account.settings.sources = [memory, metric];
    assert.equal(await sources.busy(account, now), false);
    assert.equal(listEvents.callCount, 0);
    account.settings.sources.push(activity);
    for (const payload of [{ busy: true }, { active: true }, { state: 'focused' }, { inCall: true }]) {
      listEvents.resolves([{ ...sample, payload }]);
      assert.equal(await sources.busy(account, now), true);
    }
    assert.equal(listEvents.firstCall.args[2].eventType, sample.eventType);
    listEvents.resolves([{ ...sample, payload: { state: 'idle' } }]);
    assert.equal(await sources.busy(account, now), false);
    await assert.rejects(sources.busy(account, now + 300_000), /incomplete/);
    account.grantedAt = { [activity]: now };
    await assert.rejects(sources.busy(account, now), /incomplete/);
    account.grantedAt = {};
    listEvents.resolves([{ ...sample, userId: 'other', payload: { state: 'idle' } }]);
    await assert.rejects(sources.busy(account, now), /incomplete/);
    listEvents.rejects(Object.assign(new Error('private'), { statusCode: 429 }));
    await assert.rejects(sources.busy(account, now), /incomplete/);
    const attempts = listEvents.callCount;
    await assert.rejects(sources.busy(account, now + 1000), /incomplete/);
    assert.equal(listEvents.callCount, attempts);
  });

  it('requires one explicit blocker and an exact repository name in any supported PR notation', () => {
    const bound = [
      'My release depends on pull request #19 of owner/repo.',
      'I will ship after OWNER/REPO PR #19 merges.',
      'I will release next week. PR #19 in owner/repo is the blocker.',
      'I cannot ship until owner/repo#19 merges.',
    ];
    const unrelated = [
      'I was blocked by owner/repo#19 but found a workaround.',
      'I will ship after owner/repo PR #19 or #7 lands.',
      'I am not blocked by owner/repo#19.',
      'I will ship once owner/repo#19.2 lands.',
      'I will ship once owner/repo#019 lands.',
      'I will ship once sub-owner/repo PR #19 lands.',
      'I will ship after lunch. I also read owner/repo#19.',
    ];
    for (const text of bound) assert.equal(dependencyNumber(text, 'owner/repo'), 19);
    for (const text of unrelated) assert.equal(dependencyNumber(text, 'owner/repo'), undefined);
  });

  it('reports incomplete reads, isolates rate limits and keeps provider errors out of diagnostics', async () => {
    const { container, sources, account, grant } = fixture(['mail', 'device']);
    const execute = sinon.stub().resolves({ providerAccountId, incomplete: true });
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
      execute,
    });
    const device = { userId: owner, id: 'alarm', trusted: true, supportedEvents: ['connection'] };
    const listEvents = sinon.stub().resolves([
      {
        id: 'private-event',
        userId: owner,
        deviceId: 'alarm',
        eventType: 'connection',
        occurredAt: new Date(now - 5000),
        receivedAt: new Date(now - 3000),
        severity: 'error',
      },
    ]);
    container.bind(DeviceTypes.ConnectedDeviceAppService).toConstantValue({
      listDevices: sinon.stub().resolves([device]),
      getDevice: sinon.stub().resolves(device),
      listEvents,
    });
    await grant('mail', 'device');
    const items = [commitment('I will follow up on Gmail thread thread777')];
    const inspect = async (at: number) => {
      const events: SourceDiagnostic[] = [];
      const cards = await sources.collect(account, personal, at, items, (event) => events.push(event));
      assert.deepEqual(
        cards.map((card) => card.kind),
        ['device'],
      );
      assert.equal(events.length, 2);
      assert.equal(events.find((event) => event.source.startsWith('device:'))?.status, 'ok');
      assert.doesNotMatch(JSON.stringify(events), /secret|@|thread777|private-event/);
      return events.find((event) => event.source.startsWith('mail:'))!;
    };
    assert.equal((await inspect(now)).status, 'incomplete');
    execute.rejects(Object.assign(new Error('secret'), { statusCode: 429, retryAfterMs: 120000 }));
    const blocked = await inspect(now + 1000);
    assert.equal(blocked.status, 'rate_limited');
    assert.equal(blocked.retryAt, now + 121000);
    assert.deepEqual(await inspect(now + 60000), blocked);
    assert.equal(execute.callCount, 2);
    execute.resolves({ providerAccountId, incomplete: true });
    assert.equal((await inspect(now + 121000)).status, 'incomplete');
    assert.equal(execute.callCount, 3);
    assert.equal(listEvents.callCount, 4);
  });

  it('limits diagnostics to the selected owner and exact destination grants', async () => {
    const { container, sources, account, grant } = fixture(['device']);
    const device = { userId: owner, id: 'sensor', trusted: true, supportedEvents: ['diagnostic'] };
    container.bind(DeviceTypes.ConnectedDeviceAppService).toConstantValue({
      listDevices: sinon.stub().resolves([device]),
    });
    await grant('device');
    const events: SourceDiagnostic[] = [];
    const report = (event: SourceDiagnostic) => events.push(event);
    device.trusted = false;
    await sources.collect(account, personal, now, [], report);
    assert.deepEqual(events, [{ source: account.settings.sources[1], checkedAt: now, status: 'blocked' }]);
    await sources.collect(account, { ...personal, projectId: 'other' }, now, [], report);
    account.settings.paused = true;
    await sources.collect(account, personal, now, [], report);
    assert.equal(events.length, 1);
  });

  it('limits calendar reads to the chosen account and calendar, paginates, and stops on revocation', async () => {
    const { container, read, account, sources, grant } = fixture(['calendar']);
    const google = {
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
      execute: sinon.stub().resolves({
        providerAccountId,
        file: {
          id: 'meetingAgendaId',
          name: 'Agenda',
          modifiedTime: iso(now - 10_000),
        },
      }),
    };
    const current = structuredClone(event);
    const calendar = {
      read: async (_owner: string, operation: string, args: Record<string, unknown>) => {
        assert.equal(args.providerAccountId, providerAccountId);
        if (operation === 'calendars')
          return { providerAccountId, calendars: [{ id: calendarId, name: 'Work' }] };
        assert.equal(args.calendarId, calendarId);
        return args.pageToken
          ? { providerAccountId, calendarId, events: [current] }
          : { providerAccountId, calendarId, events: [], nextPageToken: 'page-2' };
      },
    };
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue(google);
    container.bind(SharedTypes.GoogleCalendarService).toConstantValue(calendar);
    container
      .bind(SharedTypes.MicrosoftIntegrationService)
      .toConstantValue({ listAccounts: sinon.stub().rejects() });
    container.bind(SharedTypes.MicrosoftCalendarService).toConstantValue({});
    await grant('calendar');
    assert.equal((await read())[0].kind, 'meeting');
    assert.equal(google.execute.callCount, 0);
    await grant('calendar', 'document');
    assert.equal((await read())[0].evidence[1].excerpt, 'Agenda');
    account.settings.sources.push('project:p');
    assert.deepEqual(await sources.collect(account, { ...personal, projectId: 'p' }, now, []), []);
    current.status = 'cancelled';
    assert.deepEqual(await read(), []);
    current.status = 'confirmed';
    current.attendees[0].response = 'declined';
    assert.deepEqual(await read(), []);
    current.attendees[0].response = 'accepted';
    google.listAccounts.resolves({ accounts: [{ ...workspace(), providerAccountId: 'another' }] });
    assert.deepEqual(await read(), []);
  });

  it('retains one delivery identity across calendar revisions and equivalent offsets', async () => {
    const { container, account, read, grant } = fixture(['calendar']);
    const current = structuredClone(event);
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
    });
    container.bind(SharedTypes.GoogleCalendarService).toConstantValue({
      read: async (_owner: string, operation: string) =>
        operation === 'calendars'
          ? { providerAccountId, calendars: [{ id: calendarId, name: 'Work' }] }
          : { providerAccountId, calendarId, events: [current] },
    });
    await grant('calendar');
    const [initial] = await read();
    const fingerprint = (item: Candidate) => reference(account, item, now).fingerprint;
    current.version = 'another-attendee-replied';
    current.start.dateTime = '2026-12-12T10:00:00-05:00';
    const [updated] = await read();
    assert.equal(fingerprint(updated), fingerprint(initial));
    assert.equal(hash(updated), hash(initial));
    current.start.dateTime = iso(now + 5400_000);
    const [rescheduled] = await read();
    assert.notEqual(fingerprint(rescheduled), fingerprint(initial));
    assert.equal(rescheduled.expiresAt, current.start.dateTime);
    current.status = 'cancelled';
    assert.deepEqual(await read(), []);
  });

  it('checks Graph response, attendance and cancellation before suggesting a meeting', async () => {
    const { container, read, grant } = fixture(['calendar']);
    const appointment = {
      id: 'meeting',
      subject: 'Practice',
      changeKey: 'revision-1',
      responseStatus: { response: 'accepted' },
      isOrganizer: false,
      isCancelled: false,
      attendees: [{ emailAddress: { address: 'guest@example.org' } }],
      start: { dateTime: '2026-12-12T15:00:00.0000000', timeZone: 'UTC' },
      end: { dateTime: '2026-12-12T16:00:00.0000000', timeZone: 'UTC' },
    };
    container.bind(SharedTypes.MicrosoftIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace('microsoft')] }),
    });
    container.bind(SharedTypes.MicrosoftCalendarService).toConstantValue({
      read: async (_owner: string, operation: string) => {
        if (operation === 'calendars')
          return { providerAccountId, calendars: [{ id: calendarId, name: 'Work' }] };
        return { providerAccountId, calendarId, events: [microsoftEvent(appointment, calendarId, email)] };
      },
    });
    await grant('calendar');
    const [accepted] = await read();
    assert.equal(accepted.kind, 'meeting');
    assert.equal(accepted.expiresAt, iso(now + 3600000));
    assert.equal(accepted.urgent, false);
    appointment.isCancelled = true;
    assert.deepEqual(await read(), []);
    appointment.isCancelled = false;
    appointment.responseStatus.response = 'tentativelyAccepted';
    assert.deepEqual(await read(), []);
    appointment.responseStatus.response = 'organizer';
    assert.deepEqual(await read(), []);
    appointment.isOrganizer = true;
    assert.equal((await read())[0].kind, 'meeting');
    appointment.attendees = [];
    assert.deepEqual(await read(), []);
  });

  it('never redirects a named thread to the remaining mailbox after a grant is withdrawn', async () => {
    const { container, grant, read, account } = fixture(['mail']);
    const second = {
      ...workspace(),
      providerAccountId: 'account-B',
      providerAccountUsername: 'b@example.org',
      email: 'b@example.org',
    };
    const execute = sinon.stub().rejects();
    const listAccounts = sinon.stub().resolves({ accounts: [workspace(), second] });
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({ listAccounts, execute });
    await grant('mail');
    const chosen = commitment('I will follow up on Gmail thread thread777 from OWNER@example.org.');
    const ambiguous = commitment(
      'I will follow up on Gmail thread thread777 from owner@example.org or b@example.org',
    );
    const unnamed = commitment('I will follow up on Gmail thread thread777');
    await read([ambiguous, unnamed]);
    assert.equal(execute.callCount, 0);
    await read([chosen]);
    assert.equal(execute.callCount, 1);
    assert.equal(execute.firstCall.args[2].providerAccountId, providerAccountId);
    execute.resetHistory();
    const [memory, , remaining] = account.settings.sources;
    account.settings.sources = [memory, remaining];
    await read([chosen, ambiguous]);
    assert.equal(execute.callCount, 0);
    listAccounts.resolves({ accounts: [second] });
    await read([chosen]);
    assert.equal(execute.callCount, 0);
    await read([unnamed]);
    assert.equal(execute.callCount, 1);
    assert.equal(execute.firstCall.args[2].providerAccountId, 'account-B');
  });

  it('spends the mail read budget once per distinct thread and keeps evidence for each commitment', async () => {
    const { container, grant, read } = fixture(['mail']);
    const execute = sinon.stub().callsFake(async (_owner, _action, { threadId }) => ({
      providerAccountId,
      id: threadId,
      messages: [
        { id: threadId, from: email, threadId, internalDate: String(now - 3 * day), labelIds: ['SENT'] },
      ],
      messageOffset: 0,
      totalMessages: 1,
      truncated: false,
    }));
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
      execute,
    });
    await grant('mail');
    const items = Array.from({ length: 6 }, (_, index) => ({
      ...commitment('I will follow up on Gmail thread ' + (index === 5 ? 'thread888' : 'thread777')),
      key: 'item-' + index,
    }));
    const rows = await read(items);
    assert.deepEqual(
      execute.getCalls().map((call) => call.args[2].threadId),
      ['thread777', 'thread888'],
    );
    assert.equal(new Set(rows.map((row) => row.key)).size, 6);
    assert.deepEqual(
      rows.map((row) => row.evidence[0]),
      items.map((item) => item.evidence[0]),
    );
  });

  it('uses a date hint only for an approved named thread and never copies mail content into a deadline', async () => {
    const { container, grant, read, account } = fixture(['mail']);
    const reply = {
      id: 'reply',
      from: 's@example.org',
      threadId: 'thread777',
      internalDate: String(now - day),
      labelIds: ['INBOX'],
      subject: 'Re: status',
      snippet: 'The delivery deadline moved to Wednesday. confidential draft text',
    };
    const page = {
      providerAccountId,
      id: 'thread777',
      messages: [reply],
      messageOffset: 0,
      totalMessages: 1,
      truncated: false,
    };
    const execute = sinon.stub().resolves(page);
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
      execute,
    });
    await grant('mail');
    const items = [commitment('I will follow up on Gmail thread thread777')];
    assert.deepEqual(await read(items), []);
    account.settings.investigate = true;
    account.continuity = { ...emptyContinuity(), backgroundInvestigations: true };
    const hints = await read(items);
    assert.equal(hints.length, 1);
    assert.equal(hints[0].confirmedDueAt, undefined);
    assert.match(hints[0].summary, /Wednesday/);
    assert.doesNotMatch(JSON.stringify(hints), /confidential draft/);
    assert.equal(hints[0].originatingCommitment, items[0].key);
    account.settings.shadow = true;
    assert.deepEqual(await read(items), []);
    for (const message of [
      'Deadline moved to Friday or Monday',
      'What if the deadline moved to Friday?',
      'The deadline moved to 2026-02-31',
      'Deadline moved to Friday. No change needed.',
    ])
      assert.equal(deadlineHint(undefined, message), undefined);
    assert.equal(deadlineHint('Re: Deadline moved to Friday', 'Thanks.'), undefined);
  });

  it('accepts only a complete explicitly named Gmail thread with a verified last outbound message', async () => {
    const { container, grant, read, account } = fixture(['mail']);
    const message = {
      id: 'm1',
      from: email,
      threadId: 'thread777',
      internalDate: String(now - 3 * day),
      labelIds: ['SENT'],
    };
    const page = {
      providerAccountId,
      id: 'thread777',
      messages: [message],
      messageOffset: 0,
      totalMessages: 1,
      truncated: false,
    };
    const execute = sinon.stub().resolves(page);
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
      execute,
    });
    await grant('mail');
    const items = [commitment('I will follow up on Gmail thread thread777')];
    assert.deepEqual(await read([commitment('I will follow up on mail')]), []);
    assert.equal(execute.callCount, 0);
    assert.equal((await read(items))[0].kind, 'follow_up');
    account.grantedAt = { memory: now - day };
    assert.deepEqual(await read(items), []);
    assert.equal(execute.callCount, 1);
    account.settings.sources = account.settings.sources.map((id) => (id === 'memory' ? 'learned' : id));
    items[0].evidence[0].source = 'learned';
    assert.equal((await read(items))[0].kind, 'follow_up');
    const mailId = account.settings.sources.find((id) => id.startsWith('mail:'))!;
    account.grantedAt = { [mailId]: now - day };
    assert.deepEqual(await read(items), []);
    account.grantedAt = {};
    execute.resolves({ ...page, truncated: true });
    assert.deepEqual(await read(items), []);
    execute.resolves({ ...page, messages: [{ ...message, from: 'alias@example.org' }] });
    assert.deepEqual(await read(items), []);
    execute.resolves({
      ...page,
      totalMessages: 2,
      messages: [
        message,
        {
          ...message,
          id: 'm2',
          from: 'reply@example.org',
          internalDate: String(now - day),
          labelIds: ['INBOX'],
        },
      ],
    });
    assert.deepEqual(await read(items), []);
  });

  it('keeps incomplete calendar discovery separate from a healthy linked account', async () => {
    const { container, sources, account, grant } = fixture(['calendar']);
    const second = {
      ...workspace(),
      providerAccountId: 'other',
      providerAccountUsername: 'other@example.org',
    };
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace(), second] }),
    });
    let incomplete = false;
    const calendar = {
      read: async (_userId: string, operation: string, args: Record<string, unknown>) => {
        const id = args.providerAccountId;
        if (id === second.providerAccountId && incomplete) return { providerAccountId: id, incomplete: true };
        if (operation === 'calendars')
          return { providerAccountId: id, calendars: [{ id: calendarId, name: 'Work' }] };
        return { providerAccountId: id, calendarId, events: [event] };
      },
    };
    container.bind(SharedTypes.GoogleCalendarService).toConstantValue(calendar);
    await grant('calendar');
    incomplete = true;
    const diagnostics: SourceDiagnostic[] = [];
    const cards = await sources.collect(account, personal, now, [], (item) => diagnostics.push(item));
    assert.equal(cards.length, 1);
    assert.deepEqual(diagnostics.map((item) => item.status).sort(), ['incomplete', 'ok']);
    assert.equal(diagnostics.find((item) => item.status === 'ok')?.source, cards[0].evidence[0].source);
  });

  it('drops a result if revocation starts during a calendar read', async () => {
    const { container, sources, account, grant } = fixture(['calendar']);
    const mailbox = { ...workspace(), revocationPending: false };
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [mailbox] }),
    });
    const calendar = {
      read: async (_userId: string, operation: string) => {
        if (operation === 'calendars')
          return { providerAccountId, calendars: [{ id: calendarId, name: 'Work' }] };
        mailbox.revocationPending = true;
        return { providerAccountId, calendarId, events: [event] };
      },
    };
    container.bind(SharedTypes.GoogleCalendarService).toConstantValue(calendar);
    await grant('calendar');
    const diagnostics: SourceDiagnostic[] = [];
    const cards = await sources.collect(account, personal, now, [], (item) => diagnostics.push(item));
    assert.deepEqual(cards, []);
    assert.equal(mailbox.revocationPending, true);
    assert.equal(diagnostics[0].status, 'blocked');
  });

  it('does not turn partial Graph reads or unsent Outlook drafts into negative evidence', async () => {
    const { container, grant, read, account, sources } = fixture(['mail']);
    const from = { emailAddress: { address: email } };
    const item = {
      id: 'm1',
      conversationId: 'thread777',
      from,
      sender: from,
      isDraft: false,
      parentFolderId: 'sent',
      sentDateTime: iso(now - 3 * day),
      receivedDateTime: iso(now - 3 * day),
    };
    const listAll = sinon.stub().resolves([item]);
    container.bind(SharedTypes.MicrosoftIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace('microsoft')] }),
    });
    container.bind(IntegrationTypes.MicrosoftIntegrationAppService).toConstantValue({
      withAccess: async (
        _user: string,
        id: string,
        scope: string,
        action: (...args: unknown[]) => unknown,
      ) => {
        assert.equal(scope, 'outlook.read');
        return action('test', { providerAccountId: id }, async () => {});
      },
    });
    container.bind(IntegrationTypes.MicrosoftGraphGateway).toConstantValue({
      listAll,
      request: sinon.stub().resolves({ id: 'sent' }),
    });
    await grant('mail');
    const items = [commitment('I will follow up on Outlook conversation thread777')];
    const reports: SourceDiagnostic[] = [];
    const capture = (event: SourceDiagnostic) => reports.push(event);
    listAll
      .onFirstCall()
      .rejects(new ExternalProviderRejection(400, 'private', 'microsoft_provider_rejected'));
    assert.deepEqual(await sources.collect(account, personal, now, items, capture), []);
    assert.equal(reports[0].status, 'incomplete');
    assert.equal(reports[0].retryAt, undefined);
    assert.equal((await read(items))[0].kind, 'follow_up');
    listAll.resolves([{ ...item, isDraft: true }]);
    assert.deepEqual(await read(items), []);
    listAll.callsFake(async (_token, _path, _signal, incomplete) => {
      incomplete();
      return [item];
    });
    assert.deepEqual(await read(items), []);
  });

  it('honors provider retry seconds without disclosing any provider details', async () => {
    const { container, sources, grant, account } = fixture(['mail']);
    const execute = sinon.stub().rejects(new ExternalProviderRejection(429, 'private', 'throttled', 155));
    container.bind(SharedTypes.GoogleIntegrationService).toConstantValue({
      listAccounts: sinon.stub().resolves({ accounts: [workspace()] }),
      execute,
    });
    await grant('mail');
    const events: SourceDiagnostic[] = [];
    const items = [commitment('I will follow up on Gmail thread thread777')];
    const capture = (event: SourceDiagnostic) => events.push(event);
    await sources.collect(account, personal, now, items, capture);
    assert.deepEqual(events, [
      { source: account.settings.sources[1], checkedAt: now, status: 'rate_limited', retryAt: now + 155000 },
    ]);
    await sources.collect(account, personal, now + 154999, items, capture);
    assert.equal(execute.callCount, 1);
    await sources.collect(account, personal, now + 155000, items, capture);
    assert.equal(execute.callCount, 2);
  });

  it('checks the exact GitHub repository and head, withholding a stale check after a new push', async () => {
    const { container, grant, read } = fixture(['github']);
    const repo = { full_name: 'org/app', id: 52 };
    const records = [
      {
        provider: 'github',
        isPrimary: true,
        authType: 'oauth',
        providerAccountId: '37',
        createdAt: new Date(0),
      },
    ];
    container.bind(IntegrationTypes.IntegrationAppService).toConstantValue({
      listConnectedIntegrations: sinon.stub().resolves({ integrations: records }),
    });
    const resolve = sinon
      .stub()
      .resolves({ token: 'test', strategy: 'oauth', identity: { id: '37', login: 'account' } });
    container.bind(SharedTypes.GitHubInteractiveCredentialProvider).toConstantValue({ resolve });
    const pull = {
      number: 17,
      head: { sha: 'a'.repeat(40) },
      base: { repo },
      merged: false,
      merged_at: null as string | null,
      state: 'open',
    };
    let pushed = false;
    sinon.stub(globalThis, 'fetch').callsFake(async (path) => {
      if (String(path).includes('/user/repos?')) return Response.json([repo]);
      if (String(path).includes('/check-runs?')) {
        const head = pull.head.sha;
        if (pushed) pull.head.sha = 'b'.repeat(40);
        return Response.json({
          total_count: 1,
          check_runs: [
            {
              name: 'CI',
              head_sha: head,
              completed_at: iso(now - 500),
              status: 'completed',
              conclusion: 'failure',
            },
          ],
        });
      }
      return Response.json(pull);
    });
    await grant('github');
    const fromMemory = (quote: string) =>
      memoryRules([{ id: 'release', observed: now - 2000, basis: 'saved', quote }], personal, now, 'UTC');
    const evidence = 'I will release tomorrow. PR #17 in org/app is the blocker.';
    const [linked] = await read(fromMemory(evidence));
    assert.equal(linked.kind, 'dependency');
    assert.equal(linked.summary, evidence);
    for (const quote of [
      'I will release tomorrow. PR #17 in org/app is unrelated.',
      'I will release tomorrow. PR #17 in org/app is no longer a blocker.',
      'I will release tomorrow after org/app#18. PR #17 in org/app is the blocker.',
      'I will release tomorrow. PR #17 in org/app is the blocker. Actually I canceled it.',
    ])
      assert.deepEqual(fromMemory(quote), [], quote);
    assert.deepEqual(await read(fromMemory(evidence.replace('org/app', 'org/other'))), []);
    const items = [commitment('I will release after org/app#17 merges')];
    assert.equal((await read(items))[0].kind, 'dependency');
    assert.deepEqual(resolve.lastCall.args[0].repository, { owner: 'org', name: 'app' });
    pushed = true;
    assert.deepEqual(await read(items), []);
    pull.merged = true;
    pull.merged_at = iso(now - 1000);
    pull.state = 'closed';
    assert.match((await read(items))[0].title, /merged/);
    assert.equal(dependencyNumber('I will release once #17 merges', 'org/app'), undefined);
    assert.equal(dependencyNumber('I will release after org/app#17 and org/lib#18', 'org/app'), undefined);
    assert.equal(dependencyNumber('I will release after https://github.com/org/app/pull/17', 'org/app'), 17);
    records[0].providerAccountId = 'new-account';
    assert.deepEqual(await read(items), []);
  });

  it('requires sustained readings with stable units, rejects gaps and suppresses after recovery or revocation', async () => {
    const { container, read, grant } = fixture(['device']);
    const device = {
      userId: owner,
      id: 'device1',
      trusted: true,
      status: 'online',
      supportedEvents: ['metric.sample'],
    };
    const sample = (minutes: number, value: number) => ({
      userId: owner,
      deviceId: device.id,
      sessionId: 'session',
      eventType: 'metric.sample',
      id: String(minutes),
      occurredAt: new Date(now - minutes * 60_000),
      receivedAt: new Date(now - minutes * 60_000),
      payload: { metric: 'disk', value, capacity: 100, unit: 'GB' },
    });
    const events = [sample(25, 74), ...[20, 15, 10, 5].map((minutes) => sample(minutes, 94))];
    const listEvents = sinon.stub().resolves(events);
    container.bind(DeviceTypes.ConnectedDeviceAppService).toConstantValue({
      listDevices: sinon.stub().resolves([device]),
      getDevice: sinon.stub().resolves(device),
      listEvents,
    });
    await grant('device');
    assert.equal((await read())[0].kind, 'trend');
    listEvents.resolves([...events, sample(0, 83)]);
    assert.equal((await read())[0].kind, 'trend');
    listEvents.resolves([...events, sample(0, 70)]);
    assert.deepEqual(await read(), []);
    listEvents.resolves(events.filter((event) => event.id !== '10'));
    assert.deepEqual(await read(), []);
    listEvents.resolves(events);
    events[1].payload.unit = 'MB';
    assert.deepEqual(await read(), []);
    events[1].payload.unit = 'GB';
    device.trusted = false;
    assert.deepEqual(await read(), []);
  });

  it('does not treat a sliding metric window or a gap as recovery and a new episode', async () => {
    const { container, sources, account, grant } = fixture(['device']);
    const device = { userId: owner, id: 'disk', trusted: true, supportedEvents: ['metric.sample'] };
    const minute = 60_000;
    const sample = (at: number, value: number) => ({
      userId: owner,
      deviceId: device.id,
      sessionId: 'one',
      eventType: 'metric.sample',
      id: String(at),
      occurredAt: new Date(now + at * minute),
      receivedAt: new Date(now + at * minute),
      payload: { metric: 'space', unit: 'GB', capacity: 100, value },
    });
    const events = [sample(-5, 76)];
    container.bind(DeviceTypes.ConnectedDeviceAppService).toConstantValue({
      listDevices: sinon.stub().resolves([device]),
      getDevice: sinon.stub().resolves(device),
      listEvents: async (_user: string, _id: string, query: { from: Date; to: Date }) =>
        events.filter((entry) => entry.occurredAt >= query.from && entry.occurredAt <= query.to),
    });
    await grant('device');
    const at = (minutes: number) => sources.collect(account, personal, now + minutes * minute, []);
    const episodes = new Set<string>();
    for (let minutes = 0; minutes <= 120; minutes += 5) {
      events.push(sample(minutes, 95));
      const rows = await at(minutes);
      if (minutes === 15) {
        assert.equal(rows.length, 1);
        assert.equal(rows[0].evidence[0].observedAt, events[0].occurredAt.toISOString());
      }
      if (minutes > 60) assert.deepEqual(rows, []);
      for (const item of rows) episodes.add(reference(account, item, now).fingerprint);
    }
    assert.equal(episodes.size, 1);
    events.push(sample(125, 80));
    for (const t of [130, 135, 140, 145]) events.push(sample(t, 95));
    assert.deepEqual(await at(145), []);
    events.push(sample(150, 70));
    for (const t of [160, 165, 170, 175]) events.push(sample(t, 95));
    assert.deepEqual(await at(175), []);
    events.push(sample(180, 79));
    for (const t of [185, 190, 195, 200]) events.push(sample(t, 95));
    const [reopened] = await at(200);
    assert.equal(reopened.kind, 'trend');
    assert.equal(episodes.has(reference(account, reopened, now).fingerprint), false);
  });
});
