import { rejects } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import moment from 'moment-timezone';
import { MicrosoftCalendarService } from './MicrosoftCalendarService.js';
import { MicrosoftIntegrationAppService } from '../MicrosoftIntegrationAppService.js';
import { MicrosoftGraphGatewayImpl } from '../../../../infrastructure/services/microsoft/MicrosoftGraphGatewayImpl.js';
import { KnexExternalOperationRepository } from '../../../../infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { KnexMicrosoftIntegrationRepository } from '../../../../infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import { ApprovedExternalOperationService } from '../../ApprovedExternalOperationService.js';
import {
  graphRecurrence,
  microsoftOccurrence,
  microsoftChanges,
} from './MicrosoftCalendarContent.js';
import type { MicrosoftAccount } from '../../../../domain/models/MicrosoftIntegration.js';
import { DefaultRunApprovalService } from '../../../../../../core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import type { RunApprovalJsonValue } from '../../../../../../core/domain/models/runs/RunApproval.js';
import type { CalendarEvent } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';

describe('MicrosoftCalendarService', () => {
  const sandbox = sinon.createSandbox();
  let accounts: sinon.SinonStubbedInstance<MicrosoftIntegrationAppService>;
  let graph: sinon.SinonStubbedInstance<MicrosoftGraphGatewayImpl>;
  let repository: sinon.SinonStubbedInstance<KnexMicrosoftIntegrationRepository>;
  let approved: sinon.SinonStubbedInstance<ApprovedExternalOperationService>;
  let service: MicrosoftCalendarService;
  let account: MicrosoftAccount;
  let event: Record<string, unknown>;
  const times = {
    start: { dateTime: '2026-11-01T12:00:00-05:00', timeZone: 'America/New_York' },
    end: { dateTime: '2026-11-01T13:00:00-05:00', timeZone: 'America/New_York' },
  };
  const args = {
    providerAccountId: 'tenant:account',
    calendarId: 'calendar',
    sendUpdates: 'all',
    changes: { summary: 'Exact title', ...times },
  };
  const context = {
    operationKey: 'run:call',
    abortSignal: new AbortController().signal,
    authorizeDispatch: async () => undefined,
  };
  beforeEach(() => {
    accounts = sandbox.createStubInstance(MicrosoftIntegrationAppService);
    graph = sandbox.createStubInstance(MicrosoftGraphGatewayImpl);
    repository = sandbox.createStubInstance(KnexMicrosoftIntegrationRepository);
    approved = sandbox.createStubInstance(ApprovedExternalOperationService);
    account = {
      providerAccountId: 'tenant:account',
      username: 'person@example.com',
      accountKind: 'organization',
      enabledCapabilities: ['calendar.read', 'calendar.write'],
      preferredCalendarId: 'calendar',
      version: 0,
    } as MicrosoftAccount;
    event = {
      id: 'event',
      '@odata.etag': '"version1"',
      type: 'singleInstance',
      subject: 'Old',
      start: { dateTime: '2026-11-01T17:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-11-01T18:00:00', timeZone: 'UTC' },
      isOrganizer: true,
      attendees: [],
    };
    accounts.account.callsFake(async () => account);
    accounts.authorizedAccount.callsFake(async () => account);
    accounts.withAccess.callsFake(async (_user, _account, _capability, action) =>
      action('access', account, async () => undefined, async () => undefined),
    );
    graph.request.callsFake(async (_token, method, path, body) => {
      if (method !== 'GET') {
        const response: Record<string, unknown> = { id: 'new-event', ...body };

        for (const field of ['start', 'end']) {
          const time = body?.[field] as { dateTime: string; timeZone: string } | undefined;

          if (time && time.timeZone !== 'UTC') response[field] = {
            dateTime: moment.tz(time.dateTime, time.timeZone).utc().format('YYYY-MM-DDTHH:mm:ss.SSS'), timeZone: 'UTC',
          };
        }

        return response;
      }
      if (path.startsWith('/me?')) return { mail: account.username };
      if (path.includes('/events/')) return event;
      if (path === '/me/calendars/calendar')
        return {
          id: 'calendar',
          name: 'My calendar',
          canEdit: true,
          owner: { address: account.username },
        };
      if (path.includes('/calendarView')) return { value: [event] };

      return { value: [{ id: 'calendar', name: 'My calendar', canEdit: true }] };
    });
    approved.execute.callsFake(async (_identity, _context, revalidate, dispatch) => {
      await revalidate();

      return dispatch(() => undefined);
    });
    service = new MicrosoftCalendarService(accounts, graph, repository, approved);
  });
  afterEach(() => sandbox.restore());
  it('freezes the selected account and preferred calendar before a paused read resumes', async () => {
    const prepared = await service.prepareRead('owner', 'event', { eventId: 'event' });

    expect(prepared).to.deep.equal({ eventId: 'event', providerAccountId: 'tenant:account', calendarId: 'calendar' });
    account.preferredCalendarId = 'replacement-calendar';
    await service.read('owner', 'event', prepared);

    expect(accounts.withAccess.lastCall.args.slice(0, 3)).to.deep.equal(['owner', 'tenant:account', 'calendar.read']);
    expect(graph.request.lastCall.args[2]).to.equal('/me/calendars/calendar/events/event');
  });

  it('checks connected guests outside the Microsoft lease and private versions after acquiring it', async () => {
    const preview = await service.prepareMutation('owner', 'create', {
      ...args, changes: { ...args.changes, attendees: [{ email: 'old@example.test' }] },
    });
    let leasing = false;
    accounts.withAccess.callsFake(async (_user, _id, _capability, action) => {
      leasing = true;
      try {
        return await action('access', account, async () => undefined, async () => undefined);
      } finally {
        leasing = false;
      }
    });
    const verifyAttendees = sandbox.spy(async () => {
      expect(leasing).to.equal(false);

      return async () => {
        expect(leasing).to.equal(true);
        throw new Error('Contact changed while acquiring the lease.');
      };
    });

    await rejects(service.executeMutation('owner', preview, { ...context, verifyAttendees }), /Contact changed/);
    sinon.assert.calledOnce(verifyAttendees);
    expect(graph.request.getCalls().every(call => call.args[1] === 'GET')).to.equal(true);
  });

  it('returns a previous Microsoft receipt without reading stale guests or opening a second lease', async () => {
    const preview = await service.prepareMutation('owner', 'create', {
      ...args, changes: { ...args.changes, attendees: [{ email: 'old@example.test' }] },
    });
    const ledger = sandbox.createStubInstance(KnexExternalOperationRepository);
    ledger.claim.callsFake(async identity => ({
      ...identity, claimed: false, status: 'succeeded', result: { eventId: 'saved' },
    }));
    const calendar = new MicrosoftCalendarService(accounts, graph, repository, new ApprovedExternalOperationService(ledger));
    const verifyAttendees = sandbox.stub().rejects(new Error('Stale contact'));
    accounts.withAccess.resetHistory();

    const result = await calendar.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest, verifyAttendees });

    expect(result).to.include({ eventId: 'saved', deduplicated: true });
    sinon.assert.notCalled(verifyAttendees);
    sinon.assert.notCalled(accounts.withAccess);
  });

  it('captures the actual default calendar ID when no preferred calendar is configured', async () => {
    account.preferredCalendarId = undefined;
    graph.request.withArgs('access', 'GET', '/me/calendar?$select=id').resolves({ id: 'default-calendar' });

    expect(await service.prepareRead('owner', 'events', {})).to.deep.equal({
      providerAccountId: 'tenant:account', calendarId: 'default-calendar',
    });
  });

  it('cancels calendar selection before the subsequent event GET and schedule lookup before POST', async () => {
    for (const operation of ['event', 'availability'] as const) {
      const controller = new AbortController();
      account.preferredCalendarId = undefined;
      graph.request.resetHistory();
      graph.request.callsFake(async () => {
        controller.abort();

        return { id: 'calendar', owner: { address: account.username } };
      });

      const failure = await service.read('owner', operation, {
        eventId: 'event',
        ...(operation === 'availability' ? { calendarId: 'calendar' } : {}),
        timeMin: '2026-11-01T12:00:00Z', timeMax: '2026-11-01T13:00:00Z',
      }, controller.signal).catch((error: unknown) => error);

      expect(failure).to.equal(controller.signal.reason);
      expect(graph.request.calledOnce).to.equal(true);
      expect(graph.request.firstCall.args[4]).to.equal(controller.signal);
    }
  });

  it('passes cancellation through personal availability paging and calendar event reads', async () => {
    account.accountKind = 'personal';
    const controller = new AbortController();
    graph.listAll.callsFake(async () => {
      controller.abort();

      return [];
    });

    const failure = await service.read('owner', 'availability', {
      calendarId: 'calendar', timeMin: '2026-11-01T12:00:00Z', timeMax: '2026-11-01T13:00:00Z',
    }, controller.signal).catch((error: unknown) => error);

    expect(failure).to.equal(controller.signal.reason);
    expect(graph.listAll.firstCall.args[2]).to.equal(controller.signal);
    const next = new AbortController();

    await service.read('owner', 'event', { calendarId: 'calendar', eventId: 'event' }, next.signal);

    expect(graph.request.lastCall.args[4]).to.equal(next.signal);
  });
  it('marks bounded calendar reads and blocks incomplete prior state before every mutation preview', async () => {
    event.subject = 't'.repeat(1025);
    event.body = { content: 'd'.repeat(8001) };
    event.location = { displayName: 'l'.repeat(2049) };
    event.attendees = Array.from({ length: 101 }, () => ({ emailAddress: { address: 'guest@example.com' } }));

    const read = (await service.read('owner', 'event', { ...args, eventId: 'event' })).event as CalendarEvent;

    expect(read.truncatedFields).to.deep.equal(['title', 'description', 'location', 'attendees']);
    expect([read.title.length, read.description!.length, read.location!.length, read.attendees.length]).to.deep.equal([1024, 8000, 2048, 100]);

    for (const operation of ['update', 'cancel', 'respond'] as const) {
      let error: unknown;

      try {
        await service.prepareMutation(
          'owner',
          operation,
          { ...args, eventId: 'event', changes: operation === 'respond' ? { responseStatus: 'declined' } : { summary: 'After' } }
        );
      }
      catch (caught) { error = caught; }

      expect(error).to.have.property('code', 'calendar_preview_incomplete');
      expect(String(error)).not.to.include('dddd');
    }

    event.subject = 't'.repeat(1024);
    event.location = { displayName: 'l'.repeat(2048) };
    event.attendees = [];

    for (const operation of ['update', 'cancel'] as const) {
      await rejected(() => service.prepareMutation('owner', operation, { ...args, eventId: 'event', changes: { summary: 'After' } }));
    }

    event.body = { content: 'd'.repeat(8000) };

    expect((await service.read('owner', 'event', { ...args, eventId: 'event' })).event).not.to.have.property('truncatedFields');

    sinon.assert.notCalled(approved.execute);
  });
  it('keeps the exact core approval hash stable through durable JSON checkpoint storage', async () => {
    const approvals: DefaultRunApprovalService = Object.create(DefaultRunApprovalService.prototype);

    for (const operation of ['create', 'update'] as const) {
      const preview = await service.prepareMutation('owner', operation, {
        ...args,
        ...(operation === 'update' ? { eventId: 'event' } : {}),
      });

      const restored = JSON.parse(JSON.stringify(preview)) as RunApprovalJsonValue;

      expect(approvals.hashToolArguments(preview as unknown as RunApprovalJsonValue))
        .to.equal(approvals.hashToolArguments(restored));
      expect(preview).to.deep.equal(restored);

      await service.executeMutation('owner', restored as unknown as typeof preview, { ...context, approvedDigest: preview.digest });
    }

    expect(graph.request.getCalls().filter(call => call.args[1] !== 'GET')).to.have.length(2);
  });
  it('freezes exact verified account/calendar identity, change payload and notification policy', async () => {
    const preview = await service.prepareMutation('owner', 'create', args);

    expect(preview).to.include({
      accountEmail: 'person@example.com',
      calendarName: 'My calendar',
      calendarId: 'calendar',
      provider: 'microsoft',
      sendUpdates: 'all',
    });

    const result = await service.executeMutation('owner', preview, {
      ...context,
      approvedDigest: preview.digest,
    });

    expect(result).to.include({ status: 'succeeded', eventId: 'new-event' });
    const dispatch = graph.request.getCalls().find((call) => call.args[1] === 'POST')!;

    expect(dispatch.args[2]).to.equal('/me/calendars/calendar/events');
    expect(dispatch.args[3]).to.include({ subject: 'Exact title' });
    expect(dispatch.args[3]?.start).to.deep.equal({
      dateTime: '2026-11-01T17:00:00.000',
      timeZone: 'UTC',
    });
    expect(dispatch.args[3]?.transactionId).to.be.a('string');
  });
  it('dispatches the exact two instants across a fall-back fold without changing approved local times', async () => {
    const changes = {
      summary: 'Across the repeated hour',
      start: { dateTime: '2026-11-01T01:15:00-04:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-01T01:45:00-05:00', timeZone: 'America/New_York' },
    };

    for (const operation of ['create', 'update'] as const) {
      const preview = await service.prepareMutation('owner', operation, {
        ...args, changes,
        ...(operation === 'update' ? { eventId: 'event' } : {})
      });

      expect(preview.changes).to.deep.equal(changes);

      await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

      const request = graph.request.getCalls().filter(call => call.args[1] !== 'GET').at(-1)!;

      expect(request.args[3]?.start).to.deep.equal({ dateTime: '2026-11-01T05:15:00.000', timeZone: 'UTC' });
      expect(request.args[3]?.end).to.deep.equal({ dateTime: '2026-11-01T06:45:00.000', timeZone: 'UTC' });
    }
  });
  it('returns explicit UTC instants with bounded original timezone labels and keeps unchanged-time edits valid', async () => {
    event.start = { dateTime: '2026-11-01T05:15:00.0000000', timeZone: 'UTC' };
    event.end = { dateTime: '2026-11-01T06:45:00.0000000', timeZone: 'UTC' };
    event.originalStartTimeZone = 'America/New_York';
    event.originalEndTimeZone = 'Eastern Standard Time';

    const read = (await service.read('owner', 'event', { ...args, eventId: 'event' })).event as CalendarEvent;

    expect(read.start).to.deep.equal({ dateTime: '2026-11-01T05:15:00.000Z', timeZone: 'UTC', originalTimeZone: 'America/New_York' });
    expect(read.end).to.deep.equal({ dateTime: '2026-11-01T06:45:00.000Z', timeZone: 'UTC', originalTimeZone: 'Eastern Standard Time' });

    const preview = await service.prepareMutation('owner', 'update', { ...args, eventId: 'event', changes: { summary: 'Updated title' } });
    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

    const patch = graph.request.getCalls().find(call => call.args[1] === 'PATCH')!.args[3];

    expect(patch).to.deep.equal({ subject: 'Updated title' });
    event.originalEndTimeZone = 'x'.repeat(300);

    const bounded = (await service.read('owner', 'event', { ...args, eventId: 'event' })).event as CalendarEvent;

    expect(bounded.end.originalTimeZone).to.have.length(256);
  });
  it('keeps all-day writes and readback as date-only exclusive ranges through the fall-back day', async () => {
    const changes = { summary: 'All day', start: { date: '2026-11-01' }, end: { date: '2026-11-02' } };

    const preview = await service.prepareMutation('owner', 'create', { ...args, changes });
    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

    const body = graph.request.getCalls().find(call => call.args[1] === 'POST')!.args[3];

    expect(body).to.include({ isAllDay: true });
    expect(body?.start).to.deep.equal({ dateTime: '2026-11-01T00:00:00', timeZone: 'UTC' });
    expect(body?.end).to.deep.equal({ dateTime: '2026-11-02T00:00:00', timeZone: 'UTC' });
    event.isAllDay = true;
    event.start = body?.start;
    event.end = body?.end;
    event.originalStartTimeZone = 'UTC';
    event.originalEndTimeZone = 'UTC';

    const read = (await service.read('owner', 'event', { ...args, eventId: 'event' })).event as CalendarEvent;

    expect(read.start).to.deep.equal({ date: '2026-11-01', originalTimeZone: 'UTC' });
    expect(read.end).to.deep.equal({ date: '2026-11-02', originalTimeZone: 'UTC' });
  });
  it('keeps recurring wall times and the IANA recurrence range across a daylight-saving transition', async () => {
    const changes = {
      summary: 'Daily at nine',
      start: { dateTime: '2026-10-31T09:00:00-04:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-10-31T10:00:00-04:00', timeZone: 'America/New_York' },
      recurrence: ['RRULE:FREQ=DAILY;COUNT=3']
    };

    const preview = await service.prepareMutation('owner', 'create', { ...args, changes });
    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

    const body = graph.request.getCalls().find(call => call.args[1] === 'POST')!.args[3];

    expect(body?.start).to.deep.equal({ dateTime: '2026-10-31T09:00:00.000', timeZone: 'America/New_York' });
    expect((body?.recurrence as Record<string, unknown>).range).to.deep.equal({ type: 'numbered', startDate: '2026-10-31', recurrenceTimeZone: 'America/New_York', numberOfOccurrences: 3 });
  });
  it('rejects ambiguous recurring fold times before approval or dispatch for both fold offsets', async () => {
    for (const offset of ['-04:00', '-05:00']) {
      await rejected(() => service.prepareMutation('owner', 'create', {
        ...args, changes: {
          summary: 'Ambiguous series',
          start: { dateTime: `2026-11-01T01:15:00${offset}`, timeZone: 'America/New_York' },
          end: { dateTime: `2026-11-01T01:45:00${offset}`, timeZone: 'America/New_York' },
          recurrence: ['RRULE:FREQ=DAILY;COUNT=2'],
        }
      }));
    }

    event.type = 'seriesMaster';
    event.recurrence = { range: { startDate: '2026-10-31', recurrenceTimeZone: 'America/New_York' } };

    await rejected(() => service.prepareMutation('owner', 'update', {
      ...args, eventId: 'event', occurrenceScope: 'series', changes: {
        start: { dateTime: '2026-11-01T01:15:00-05:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-11-01T01:45:00-05:00', timeZone: 'America/New_York' },
      }
    }));

    sinon.assert.notCalled(approved.execute);
    expect(graph.request.getCalls().filter(call => call.args[1] !== 'GET')).to.have.length(0);
  });
  it('refuses a success receipt when requested provider times are missing or have changed', async () => {
    const preview = await service.prepareMutation('owner', 'create', args);

    for (const response of [{ id: 'created' }, {
      id: 'created',
      start: { dateTime: '2026-11-01T16:00:00', timeZone: 'UTC' },
      end: { dateTime: '2026-11-01T18:00:00', timeZone: 'UTC' }
    }]) {
      graph.request.withArgs('access', 'POST').resolves(response);
      let error: unknown;

      try { await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest }); }
      catch (caught) { error = caught; }

      expect(error).to.have.property('code', 'calendar_provider_time_mismatch');
    }
  });
  it('rejects daylight-saving mismatch, backwards/all-day-mixed ranges and future-only scope', async () => {
    await rejected(() =>
      service.prepareMutation('owner', 'create', {
        ...args,
        changes: {
          ...args.changes,
          start: { dateTime: '2026-11-01T12:00:00-04:00', timeZone: 'America/New_York' },
        },
      }),
    );
    await rejected(() =>
      service.prepareMutation('owner', 'create', {
        ...args,
        changes: { summary: 'all-day', start: { date: '2026-11-02' }, end: { date: '2026-11-01' } },
      }),
    );
    await rejected(() =>
      service.prepareMutation('owner', 'update', {
        ...args,
        eventId: 'event',
        occurrenceScope: 'future',
      }),
    );
  });
  it('rejects stale approved etags and online-meeting body replacements while preserving meeting metadata on other edits', async () => {
    event.isOnlineMeeting = true;
    event.onlineMeeting = { joinUrl: 'https://teams.microsoft.com/join' };

    await rejected(() =>
      service.prepareMutation('owner', 'update', {
        ...args,
        eventId: 'event',
        changes: { description: 'replace body' },
      }),
    );
    const preview = await service.prepareMutation('owner', 'update', {
      ...args,
      eventId: 'event',
      changes: { summary: 'changed' },
    });

    event = { ...event, '@odata.etag': '"version2"' };

    await rejected(() =>
      service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest }),
    );

    expect(graph.request.getCalls().some((call) => call.args[1] === 'PATCH')).to.equal(false);
    event['@odata.etag'] = '"version1"';

    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

    const dispatch = graph.request.getCalls().find((call) => call.args[1] === 'PATCH')!;

    expect(dispatch.args[3]).to.deep.equal({ subject: 'changed' });
    expect(dispatch.args[5]).to.include({ 'If-Match': '"version1"' });
  });
  it('truthfully rejects unsupported notification suppression for attendees and supports response suppression', async () => {
    event.attendees = [{ emailAddress: { address: 'guest@example.com' } }];

    await rejected(() =>
      service.prepareMutation('owner', 'cancel', {
        ...args,
        eventId: 'event',
        sendUpdates: 'none',
      }),
    );
    await rejected(() =>
      service.prepareMutation('owner', 'update', {
        ...args,
        eventId: 'event',
        sendUpdates: 'externalOnly',
      }),
    );

    event.isOrganizer = false;
    event.attendees = [{ emailAddress: { address: account.username } }];

    const preview = await service.prepareMutation('owner', 'respond', {
      ...args,
      eventId: 'event',
      sendUpdates: 'none',
      changes: { responseStatus: 'declined' },
    });
    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

    const dispatch = graph.request.getCalls().find((call) => call.args[1] === 'POST')!;

    expect(dispatch.args[2]).to.equal('/me/calendars/calendar/events/event/decline');
    expect(dispatch.args[3]).to.deep.equal({ sendResponse: false });
  });
  it('distinguishes personal derived availability from organizational getSchedule data', async () => {
    const window = { timeMin: '2026-11-01T00:00:00Z', timeMax: '2026-11-02T00:00:00Z' };

    expect(await service.read('owner', 'availability', window)).to.include({
      source: 'microsoft-getSchedule',
    });

    account.accountKind = 'personal';
    graph.listAll.resolves([
      { id: 'busy', showAs: 'busy', start: event.start, end: event.end },
      { id: 'bad', showAs: 'busy', start: {}, end: {} },
      { id: 'free', showAs: 'free' },
    ]);

    const result = await service.read('owner', 'availability', window);

    expect(result).to.include({ source: 'accessible-calendar-events' });
    expect(result.busy).to.have.length(1);
    expect(result).to.include({ incomplete: true });
    expect(result.limitation).to.be.a('string');
  });
  it('keeps usable Graph events when another event has malformed times, attendees or identity', async () => {
    const window = { timeMin: '2026-11-01T00:00:00Z', timeMax: '2026-11-02T00:00:00Z' };
    graph.request.resolves({ value: [event, { ...event, id: 'partial', start: { dateTime: {} },
      attendees: [{ emailAddress: { address: 42 } }] }, { ...event, id: {} }] });
    const result = await service.read('owner', 'events', window);
    expect(result.incomplete).to.equal(true);
    const events = result.events as CalendarEvent[];
    expect(events.map(item => item.id)).to.deep.equal(['event', 'partial']);
    expect(events[0]).not.to.have.property('incomplete');
    expect(events[1]).to.include({ incomplete: true });
    expect(events[1].attendees).to.deep.equal([]);
    expect(events[1].start).to.deep.equal({});
  });

  it('preserves provider-returned RFC and SMTPUTF8 mailboxes through an approved title edit', async () => {
    const addresses = [
      '"guest desk"@example.org', '"guest@desk"@[ipv6:2001:DB8::7]', '𠮷田@example.jp', '"𠮷@田"@[IPv6:2001:db8::7]',
      '𠮷'.repeat(16) + '@' + ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(61)].join('.'),
    ];
    event.attendees = addresses.map(address => ({ emailAddress: { address } }));
    const request = { ...args, eventId: 'event', changes: { summary: 'Updated title' } };
    const result = await service.read('owner', 'event', request);
    expect(result).not.to.have.property('incomplete');
    expect((result.event as CalendarEvent).attendees.map(attendee => attendee.email)).to.deep.equal(addresses);
    const preview = await service.prepareMutation('owner', 'update', request);
    expect(preview.before?.attendees.map(attendee => attendee.email)).to.deep.equal(addresses);
    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });
    expect(graph.request.lastCall.args[3]).to.deep.equal({ subject: 'Updated title' });
  });

  it('preserves an attendee with an unset Graph RSVP through a title edit', async () => {
    const email = 'guest@example.org';
    const request = { ...args, eventId: 'event', changes: { summary: 'New title' } };
    event.attendees = [{ emailAddress: { address: email }, status: {} }];
    const original = await service.prepareMutation('owner', 'update', request);

    event.attendees = [{ emailAddress: { address: email }, status: { response: null } }];
    const read = await service.read('owner', 'event', request);
    expect(read).not.to.have.property('incomplete');
    const preview = await service.prepareMutation('owner', 'update', request);
    expect(preview.before?.attendees.map(attendee => attendee.email)).to.deep.equal([email]);
    expect(preview.digest).to.equal(original.digest);
    await service.executeMutation('owner', original, { ...context, approvedDigest: original.digest });
    expect(graph.request.lastCall.args[3]).to.deep.equal({ subject: 'New title' });
  });

  it('reads a zero-minute Outlook appointment and permits approved cancellation, RSVP and extending its duration', async () => {
    event.end = event.start;
    const request = { ...args, eventId: 'event' };
    const result = await service.read('owner', 'event', request);
    expect(result).not.to.have.property('incomplete');

    const extend = await service.prepareMutation('owner', 'update', {
      ...request, changes: { end: { dateTime: '2026-11-01T18:00:00Z', timeZone: 'UTC' } },
    });
    await service.executeMutation('owner', extend, { ...context, approvedDigest: extend.digest });
    expect(graph.request.lastCall.args[1]).to.equal('PATCH');

    const cancel = await service.prepareMutation('owner', 'cancel', request);
    await service.executeMutation('owner', cancel, { ...context, approvedDigest: cancel.digest });
    expect(graph.request.lastCall.args[1]).to.equal('DELETE');

    event.isOrganizer = false;
    event.attendees = [{ emailAddress: { address: account.username } }];
    const reply = await service.prepareMutation('owner', 'respond', { ...request, changes: { responseStatus: 'accepted' } });
    await service.executeMutation('owner', reply, { ...context, approvedDigest: reply.digest });
    expect(graph.request.lastCall.args[2]).to.match(/\/accept$/);
  });

  it('keeps zero-minute timed entries in a complete personal schedule and flags invalid all-day or backwards ranges', async () => {
    account.accountKind = 'personal';
    const window = { timeMin: '2026-11-01T12:00:00Z', timeMax: '2026-11-01T20:00:00Z' };
    const point = { id: 'point', start: event.start, end: event.start, showAs: 'busy', isAllDay: false };
    graph.listAll.resolves([point]);
    const schedule = await service.read('owner', 'availability', window);
    expect(schedule).not.to.have.property('incomplete');
    expect(schedule.busy).to.deep.equal([{ start: point.start, end: point.end, status: 'busy' }]);
    const query = new URL(graph.listAll.firstCall.args[1], 'https://graph.microsoft.com').searchParams;
    expect(query.get('$select')?.split(',')).to.include('isAllDay');

    for (const changed of [{ isAllDay: true }, { start: event.end }]) {
      Object.assign(event, { start: point.start, end: point.end, isAllDay: false }, changed);
      expect(await service.read('owner', 'event', { ...args, eventId: 'event' })).to.have.property('incomplete', true);
      await rejected(() => service.prepareMutation('owner', 'cancel', { ...args, eventId: 'event' }));
      graph.listAll.resolves([{ ...point, ...changed }]);
      expect(await service.read('owner', 'availability', window)).to.have.property('incomplete', true);
    }
  });

  it('blocks changes to a malformed event and keeps an accepted create receipt without an invalid ID', async () => {
    const previous = { ...event };
    const invalidResponse = { emailAddress: { address: 'guest@example.org' }, status: { response: 42 } };
    for (const malformed of [{ id: 'different' }, { '@odata.etag': {} }, { '@odata.etag': 'W/"one", "two"' }, { attendees: [null] }, { attendees: [invalidResponse] }, { end: {} }]) {
      event = { ...previous, ...malformed };
      await rejected(() => service.prepareMutation('owner', 'cancel', { ...args, eventId: 'event' }));
    }
    expect(graph.request.getCalls().every(call => call.args[1] === 'GET')).to.equal(true);
    const preview = await service.prepareMutation('owner', 'create', args);
    graph.request.withArgs('access', 'POST').resolves({ ...previous, id: {} });
    const receipt = await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });
    expect(receipt).to.include({ status: 'succeeded', incomplete: true });
    expect(receipt).not.to.have.property('eventId');
    expect(graph.request.getCalls().filter(call => call.args[1] === 'POST')).to.have.length(1);
  });

  it('distinguishes a confirmed empty schedule from an incomplete mailbox response', async () => {
    const window = { timeMin: '2026-11-01T00:00:00Z', timeMax: '2026-11-01T01:00:00Z' };
    const schedule = graph.request.withArgs('access', 'POST', '/me/calendar/getSchedule');
    schedule.resolves({ value: [{ scheduleId: account.username, availabilityView: '00' }] });
    expect(await service.read('owner', 'availability', window)).not.to.have.property('incomplete');
    schedule.resolves({ value: [{ scheduleId: account.username, availabilityView: '0' }] });
    expect(await service.read('owner', 'availability', window)).to.have.property('incomplete', true);
  });

  it('permits calendar selection for write-only accounts without opening read tools', async () => {
    account.enabledCapabilities = ['calendar.write'];

    await service.listForSettings('owner', account.providerAccountId);

    expect(accounts.withAccess.firstCall.args[2]).to.equal('calendar.write');
    repository.setPreferredCalendar.resolves(true);

    await service.setPreferredCalendar('owner', account.providerAccountId, 'calendar');

    expect(repository.setPreferredCalendar.firstCall.args).to.deep.equal([
      'owner',
      account.providerAccountId,
      'calendar',
      0,
    ]);
  });
  it('reasserts bounded paging query parameters and rejects incomplete mutation previews', async () => {
    const pageToken =
      'https://graph.microsoft.com/v1.0/me/calendars/calendar/calendarView?startDateTime=1900-01-01&endDateTime=2200-01-01&$top=1000&$expand=attachments&$skiptoken=opaque';

    await service.read('owner', 'events', {
      providerAccountId: account.providerAccountId,
      calendarId: 'calendar',
      timeMin: '2026-11-01T00:00:00Z',
      timeMax: '2026-11-02T00:00:00Z',
      maxResults: 10,
      pageToken,
    });

    const request = new URL(String(graph.request.lastCall.args[2]));

    expect(request.searchParams.get('startDateTime')).to.equal('2026-11-01T00:00:00Z');
    expect(request.searchParams.get('endDateTime')).to.equal('2026-11-02T00:00:00Z');
    expect(request.searchParams.get('$top')).to.equal('10');
    expect(request.searchParams.get('$skiptoken')).to.equal('opaque');
    expect(request.searchParams.has('$expand')).to.equal(false);
    event.attendees = Array.from({ length: 101 }, (_, index) => ({
      emailAddress: { address: `person${index}@example.com` },
    }));

    await rejected(() => service.prepareMutation('owner', 'cancel', { ...args, eventId: 'event' }));
  });
  it('preserves recurring series date and timezone and rejects lossy timestamp UNTIL mapping', () => {
    const converted = microsoftChanges({ recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] }, undefined, {
      range: { startDate: '2026-11-01', recurrenceTimeZone: 'Eastern Standard Time' },
    });

    expect((converted.recurrence as Record<string, unknown>).range).to.include({
      startDate: '2026-11-01',
      recurrenceTimeZone: 'Eastern Standard Time',
    });
    expect(() =>
      graphRecurrence('RRULE:FREQ=DAILY;UNTIL=20261104T010000Z', {
        dateTime: '2026-11-01T23:30:00-05:00',
        timeZone: 'America/New_York',
      }),
    ).to.throw('date-only UNTIL');
  });
  it('keeps an inherited Pacific series cutoff on its inclusive local date across DST', async () => {
    event.type = 'seriesMaster';
    event.start = { dateTime: '2026-10-30T06:30:00', timeZone: 'UTC' };
    event.end = { dateTime: '2026-10-30T07:00:00', timeZone: 'UTC' };
    event.originalStartTimeZone = 'Pacific Standard Time';
    event.originalEndTimeZone = 'Pacific Standard Time';

    for (const zone of [{ recurrenceTimeZone: null }, { recurrenceTimeZone: '' }, {}]) {
      event.recurrence = { range: { type: 'noEnd', startDate: '2026-10-29', ...zone } };

      const preview = await service.prepareMutation('owner', 'update', {
        ...args,
        eventId: 'event',
        occurrenceScope: 'series',
        changes: { recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261102'] },
      });
      await service.executeMutation('owner', preview, context);

      const patch = graph.request.lastCall.args[3];
      expect(graph.request.lastCall.args[1]).to.equal('PATCH');
      expect(patch?.recurrence).to.have.deep.property('range', {
        type: 'endDate', startDate: '2026-10-29', endDate: '2026-11-02',
      });
    }
  });
  it('freezes reminder settings, maps them to Graph and rejects wrong-provider fields', async () => {
    event.isReminderOn = true;
    event.reminderMinutesBeforeStart = 15;

    const preview = await service.prepareMutation(
      'owner',
      'update',
      { ...args, eventId: 'event', changes: { isReminderOn: true, reminderMinutesBeforeStart: 30 } }
    );

    expect(preview.before?.reminders).to.deep.equal({ isReminderOn: true, reminderMinutesBeforeStart: 15 });
    expect(preview.changes).to.deep.equal({ isReminderOn: true, reminderMinutesBeforeStart: 30 });

    await service.executeMutation('owner', preview, { ...context, approvedDigest: preview.digest });

    expect(graph.request.getCalls().find(call => call.args[1] === 'PATCH')!.args[3]).to.deep.equal({ isReminderOn: true, reminderMinutesBeforeStart: 30 });

    await rejected(() => service.prepareMutation('owner', 'create', { ...args, changes: { ...args.changes, reminders: { useDefault: true } } }));
    await rejected(() => service.prepareMutation('owner', 'create', { ...args, changes: { ...args.changes, isReminderOn: true } }));
    await rejected(() => service.prepareMutation('owner', 'create', { ...args, changes: { ...args.changes, reminderMinutesBeforeStart: 40321 } }));
    await rejected(() => service.prepareMutation(
      'owner',
      'create',
      { ...args, occurrenceScope: 'occurrence', changes: { ...args.changes, recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] } }
    ));
  });
  it('rejects yearly day selectors without a month before approval instead of narrowing their meaning', async () => {
    for (const selector of ['BYDAY=1MO', 'BYDAY=-1FR', 'BYMONTHDAY=19']) {
      await rejected(() => service.prepareMutation('owner', 'create', {
        ...args,
        changes: { ...args.changes, recurrence: [`RRULE:FREQ=YEARLY;${selector};COUNT=3`] },
      }));
    }

    expect(graph.request.getCalls().some(call => call.args[1] !== 'GET')).to.equal(false);
    expect(approved.execute.called).to.equal(false);
  });

  it('preserves supported yearly dates and month-scoped weekday rules', () => {
    const start = { date: '2026-11-19' };

    expect(graphRecurrence('RRULE:FREQ=YEARLY;COUNT=3', start).pattern).to.deep.equal({
      type: 'absoluteYearly', interval: 1, dayOfMonth: 19, month: 11,
    });
    expect(graphRecurrence('RRULE:FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=19', start).pattern).to.deep.equal({
      type: 'absoluteYearly', interval: 1, dayOfMonth: 19, month: 3,
    });
    expect(graphRecurrence('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=1MO', start).pattern).to.deep.equal({
      type: 'relativeYearly', interval: 1, daysOfWeek: ['monday'], index: 'first', month: 3,
    });
  });

  it('validates instance versus series scope and maps bounded supported recurrence patterns', () => {
    expect(() => microsoftOccurrence({ type: 'occurrence' }, 'series')).to.throw('Select occurrence');
    expect(() => microsoftOccurrence({ type: 'seriesMaster' }, 'occurrence')).to.throw('Select series');
    expect(() => microsoftOccurrence({ type: 'seriesMaster' }, 'series')).not.to.throw();
    const recurrence = graphRecurrence('RRULE:FREQ=WEEKLY;BYDAY=MO,WE;COUNT=5', {
      date: '2026-11-01',
    });

    expect(recurrence.pattern).to.deep.equal({
      type: 'weekly',
      interval: 1,
      daysOfWeek: ['monday', 'wednesday'],
      firstDayOfWeek: 'monday',
    });
    expect(recurrence.range).to.include({
      type: 'numbered',
      numberOfOccurrences: 5,
      startDate: '2026-11-01',
    });
    expect(() => graphRecurrence('RRULE:FREQ=HOURLY', { date: '2026-11-01' })).to.throw('Unsupported recurrence frequency');
    expect(() =>
      graphRecurrence('RRULE:FREQ=MONTHLY;BYDAY=MO,TU', { date: '2026-11-01' }),
    ).to.throw('one ordinal weekday');
  });
});

async function rejected(action: () => Promise<unknown>): Promise<void> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.be.instanceOf(Error);
}
