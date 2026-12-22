import { rejects } from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import createKnex from 'knex';
import { expect } from 'chai';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../../../core/domain/models/projects/ContextScope.js';
import { DeskService } from '../../desk/DeskService.js';
import { DeskAccess } from '../../desk/DeskAccess.js';
import { ConnectedDeskGateway } from '../../../../infrastructure/services/desk/ConnectedDeskGateway.js';
import { PrivateDocumentRenderer } from '../../../../infrastructure/services/desk/PrivateDocumentRenderer.js';
import { KnexDeskRepository } from '../../../../infrastructure/persistence/repositories/KnexDeskRepository.js';
import { up as operations } from '../../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';
import { up as createDesk } from '../../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261219000100_create_integration_desk.js';
import { up as proposals } from '../../../../infrastructure/persistence/db/knex/migrations/google_integrations/20261219000200_desk_proposals.js';
import sinon from 'sinon';
import { GoogleCalendarService } from './GoogleCalendarService.js';
import { GoogleIntegrationAppService } from '../GoogleIntegrationAppService.js';
import { GoogleWorkspaceGatewayImpl } from '../../../../infrastructure/services/google/GoogleWorkspaceGatewayImpl.js';
import { KnexExternalOperationRepository } from '../../../../infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { ApprovedExternalOperationService } from '../../ApprovedExternalOperationService.js';
import type { CalendarMutationPreview, ExternalOperationContext } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { ConfigService } from '@gaia-framework/config';
import type { RunApprovalCheckpoint, RunApprovalJsonValue } from '../../../../../../core/domain/models/runs/RunApproval.js';
import { DefaultContentMediaService } from '../../../../../../core/application/services/media/DefaultContentMediaService.js';
import { RunApprovalRepositoryImpl } from '../../../../../../core/infrastructure/persistence/repositories/runs/RunApprovalRepositoryImpl.js';
import { ToolRegistry } from '../../../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { DefaultRunApprovalService } from '../../../../../../core/infrastructure/services/runs/approval/DefaultRunApprovalService.js';
import { ApprovalCheckpointToolExecutionCoordinator } from '../../../../../../core/infrastructure/services/runs/approval/ApprovalCheckpointToolExecutionCoordinator.js';
import { GoogleCalendarTool } from '../../../../../../core/infrastructure/ai/tools/implementations/google/GoogleCalendarTools.js';
import { FunctionToolExecutor } from '../../../../../../core/infrastructure/ai/tools/executors/FunctionToolExecutor.js';
import { DefaultToolExecutor } from '../../../../../../core/infrastructure/ai/tools/executors/DefaultToolExecutor.js';
import { WinstonLoggerService } from '../../../../../../core/infrastructure/services/logging/WinstonLoggerService.js';

describe('GoogleCalendarService', () => {
  const sandbox = sinon.createSandbox();
  let accounts: sinon.SinonStubbedInstance<GoogleIntegrationAppService>;
  let gateway: sinon.SinonStubbedInstance<GoogleWorkspaceGatewayImpl>;
  let repository: sinon.SinonStubbedInstance<KnexExternalOperationRepository>;
  let service: GoogleCalendarService;
  const input = {
    providerAccountId: 'account',
    calendarId: 'team@example.com',
    sendUpdates: 'all',
    changes: {
      summary: 'Review',
      start: { dateTime: '2026-11-01T01:30:00-04:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-01T01:30:00-05:00', timeZone: 'America/New_York' }
    },
  };
  const event = {
    id: 'event',
    etag: 'version-one',
    summary: 'Before',
    start: { date: '2026-10-24' },
    end: { date: '2026-10-25' },
    organizer: { self: true },
    attendees: [
      { email: 'me@example.com', self: true, responseStatus: 'needsAction' },
      { email: 'guest@example.com', responseStatus: 'accepted' }
    ],
    conferenceData: { conferenceId: 'original-meet', entryPoints: [{ uri: 'https://meet.google.com/original' }] },
  };

  beforeEach(() => {
    accounts = sandbox.createStubInstance(GoogleIntegrationAppService);
    accounts.withAuthorization.callsFake(async (credential, operation) => operation(credential.accessToken!));
    gateway = sandbox.createStubInstance(GoogleWorkspaceGatewayImpl);
    repository = sandbox.createStubInstance(KnexExternalOperationRepository);
    accounts.authorizedCredential.resolves({
      id: 'credential',
      userId: 'owner',
      provider: 'google',
      authType: 'oauth',
      providerAccountId: 'account',
      providerAccountUsername: 'me@example.com',
      accessToken: 'token',
      createdAt: new Date(),
      updatedAt: new Date()
    });
    repository.preferredCalendar.resolves(undefined);
    repository.claim.callsFake(async identity => ({ ...identity, claimed: true, status: 'dispatching' }));
    repository.finish.resolves();
    gateway.calendar.callsFake(async (_token, method, path, _query, body) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };

      return method === 'GET' ? structuredClone(event) : { id: 'created', ...(body?.start ? { start: body.start } : {}), ...(body?.end ? { end: body.end } : {}) };
    });
    service = new GoogleCalendarService(accounts, gateway, repository, new ApprovedExternalOperationService(repository));
  });

  afterEach(() => sandbox.restore());

  it('freezes the selected account and preferred calendar before a paused read resumes', async () => {
    repository.preferredCalendar.resolves('original@example.com');
    const tool = new GoogleCalendarTool(service, sandbox.createStubInstance(ConfigService));
    const prepared = await tool.prepareArguments('google_calendar_event', { eventId: 'event' }, 'owner') as Record<string, unknown>;

    expect(prepared).to.deep.equal({ eventId: 'event', providerAccountId: 'account', calendarId: 'original@example.com' });
    repository.preferredCalendar.resolves('replacement@example.com');
    await service.read('owner', 'event', prepared);

    sinon.assert.calledOnce(repository.preferredCalendar);
    sinon.assert.calledWith(accounts.authorizedCredential, 'owner', 'calendar.read', 'account');
    expect(gateway.calendar.lastCall.args[2]).to.equal('/calendars/original%40example.com/events/event');
  });

  function authority(preview: CalendarMutationPreview): ExternalOperationContext {
    return {
      operationKey: 'run:call',
      approvedDigest: preview.digest,
      abortSignal: new AbortController().signal,
      authorizeDispatch: async () => {}
    };
  }

  it('rejects a changed Google account during linked guest resolution', async () => {
    const preview = await service.prepareMutation('owner', 'create', {
      ...input, changes: { ...input.changes, attendees: [{ email: 'guest@example.test' }] },
    });
    const original = await accounts.authorizedCredential('owner', 'calendar.write', input.providerAccountId);
    const verifyAttendees = sandbox.spy(async () => {
      accounts.authorizedCredential.resolves({ ...original, providerAccountUsername: 'other@example.test' });
    });

    await rejects(service.executeMutation('owner', preview, { ...authority(preview), verifyAttendees }));
    sinon.assert.calledOnce(verifyAttendees);
    expect(repository.finish.firstCall.args[1]).to.equal('not_dispatched');
    expect(gateway.calendar.getCalls().every(call => call.args[1] === 'GET')).to.equal(true);
  });

  for (const scenario of ['calendar read', 'final authorization', 'receipt replay']) {
    it('honors the approved guest and receipt when an address changes during ' + scenario, async () => {
      const db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
      try {
        await db.schema.createTable('users', table => { table.string('id').primary(); });
        await db('users').insert({ id: 'owner' });
        for (const migrate of [operations, createDesk, proposals]) await migrate(db);
        const config = sandbox.createStubInstance(ConfigService);
        config.getString.returns(randomBytes(32).toString('hex'));
        const ledger = new KnexExternalOperationRepository(db);
        const approved = new ApprovedExternalOperationService(ledger);
        const desk = new DeskService(
          new KnexDeskRepository(db, config), sandbox.createStubInstance(DeskAccess),
          sandbox.createStubInstance(ConnectedDeskGateway), sandbox.createStubInstance(PrivateDocumentRenderer),
          approved, { getOptionalBoolean: () => true },
        );
        const save = async (email: string, change?: { resourceId: string; version: string }) => {
          const item = await desk.prepare('owner', { provider: 'local', kind: 'contact', title: 'Sky', email, ...change });

          return desk.decide('owner', item.id, {
            digest: item.digest, revision: item.revision, decision: 'approve', reviewVersion: 1,
          });
        };
        const person = await save('old@example.test');
        const change = () => save('new@example.test', { resourceId: person.id, version: person.digest });
        const calendar = new GoogleCalendarService(accounts, gateway, ledger, approved);
        const getById = sandbox.stub().resolves({ id: 'run', userId: 'owner', conversationId: 'conversation', origin: 'interactive' });
        const privateChat = sandbox.stub().resolves(true);
        const tool = new GoogleCalendarTool(calendar, config, desk, { getById }, { privateChat });
        const name = 'google_calendar_create';
        const prepared = await tool.prepareArguments(name,
          { ...input, privateAttendees: ['Sky'] }, 'owner', PERSONAL_CONTEXT_SCOPE, 'run') as Record<string, unknown>;
        const spec = tool.getFunctions().find(entry => entry.schema.name === name)!;
        const verified = sandbox.spy(desk, 'verifyAttendees');
        const context = {
          runId: 'run', userId: 'owner', invocation: { providerToolCallId: 'call' }, contextScope: PERSONAL_CONTEXT_SCOPE,
          abortSignal: new AbortController().signal,
          authorizeDispatch: async () => {
            if (scenario === 'final authorization' && verified.called) await change();
          },
        };
        const execute = () => spec.handler(prepared, 'owner', 'conversation', context as Parameters<typeof spec.handler>[3]);
        const replay = scenario === 'receipt replay';
        if (replay) {
          await execute();
          await change();
          privateChat.resolves(false);
          expect(await execute()).to.include({ eventId: 'created', deduplicated: true });
        } else {
          if (scenario === 'calendar read') {
            gateway.calendar.onCall(gateway.calendar.callCount).callsFake(async (_token, method) => {
              expect(method).to.equal('GET');
              await change();

              return { summary: 'Team calendar', accessRole: 'owner' };
            });
          }
          await rejects(execute());
          const result = await db('integration_external_operations').first();
          expect(result.status).to.equal('not_dispatched');
        }
        expect((await desk.resolveAttendees('owner', ['Sky']))[0].email).to.equal('new@example.test');
        expect(gateway.calendar.getCalls().filter(call => call.args[1] === 'POST')).to.have.length(replay ? 1 : 0);
      } finally {
        await db.destroy();
      }
    });
  }

  it('resumes JSON-persisted create and update approvals through mandatory admission with identical hashes', async () => {
    accounts.availableCapabilities.resolves(['calendar.write']);

    for (const operation of ['create', 'update'] as const) {
      const args = operation === 'create' ? input : { ...input, eventId: 'event', changes: { summary: 'After' } };

      const preview = await service.prepareMutation('owner', operation, args);

      expect(preview).to.deep.equal(JSON.parse(JSON.stringify(preview)));
      const { coordinator, checkpoint } = approvalResume(preview);

      const resolution = await coordinator.resolveCheckpointToolCalls(checkpoint, {
        runId: 'run',
        userId: 'owner',
        selectedFunctionNames: [`google_calendar_${operation}`],
        abortSignal: new AbortController().signal,
      });

      expect(resolution.results[0].executionStatus).to.equal('succeeded');
      expect(resolution.results[0].output).to.include({ provider: 'google', eventId: operation === 'create' ? 'created' : 'event', status: 'succeeded' });
    }

    expect(gateway.calendar.getCalls().filter(call => call.args[1] === 'POST')).to.have.length(1);
    expect(gateway.calendar.getCalls().filter(call => call.args[1] === 'PATCH')).to.have.length(1);
  });

  function approvalResume(preview: CalendarMutationPreview) {
    const config = sandbox.createStubInstance(ConfigService);
    const approvalRepository = sandbox.createStubInstance(RunApprovalRepositoryImpl);
    const registry = sandbox.createStubInstance(ToolRegistry);
    const approvals = new DefaultRunApprovalService(
      config,
      approvalRepository,
      registry,
      sandbox.createStubInstance(DefaultContentMediaService)
    );
    const tool = new GoogleCalendarTool(service, config);
    const toolName = `google_calendar_${preview.operation}`;
    const hash = approvals.hashToolArguments(preview as unknown as RunApprovalJsonValue);
    const checkpoint: RunApprovalCheckpoint = JSON.parse(JSON.stringify({
      id: 'checkpoint',
      runId: 'run',
      approvalRequestId: 'approval',
      provider: 'openai_responses',
      status: 'executing',
      baseSnapshotRunId: 'run',
      baseMessageCount: 1,
      continuationDelta: [],
      createdAt: new Date(),
      updatedAt: new Date(),
      toolCalls: [{
        providerCallId: 'call', toolName, toolArguments: preview, toolArgumentsHash: hash,
        approvalRequired: true, approvalStatus: 'approved', executionStatus: 'pending'
      }],
    }));
    registry.findToolForFunction.returns(tool);
    registry.getApprovalPolicyForFunction.returns({ mode: 'always', mandatory: true });
    approvalRepository.getActiveCheckpointForRun.resolves(checkpoint);
    approvalRepository.getRequestById.resolves({
      id: 'approval', runId: 'run', userId: 'owner', checkpointId: checkpoint.id, approvalBatchHash: 'batch',
      status: 'approved', decidedByUserId: 'owner', summary: 'Exact calendar change', createdAt: new Date(),
      gatedToolCalls: [{ providerCallId: 'call', toolName, toolArgumentsHash: hash, summary: 'Exact calendar change' }],
    });
    sandbox.stub(approvals, 'claimCheckpointToolCallsForExecution').callsFake(async () => {
      checkpoint.toolCalls[0].executionStatus = 'executing';

      return checkpoint.toolCalls;
    });
    sandbox.stub(approvals, 'recordCheckpointToolCallResults').callsFake(async (_id, results) => ({
      ...checkpoint,
      toolCalls: checkpoint.toolCalls.map(call => ({ ...call, ...results.find(result => result.providerCallId === call.providerCallId) })),
    }));
    const executor = new DefaultToolExecutor(
      new FunctionToolExecutor(registry, approvalRepository, approvals),
      sandbox.createStubInstance(WinstonLoggerService)
    );

    return { checkpoint, coordinator: new ApprovalCheckpointToolExecutionCoordinator(approvals, executor) };
  }

  it('requires durable exact approval before claiming and prevents changed preview dispatch', async () => {
    const preview = await service.prepareMutation('owner', 'create', input);

    expect(await code(() => service.executeMutation('owner', preview, { operationKey: 'run:call' }))).to.equal('external_approval_required');

    sinon.assert.notCalled(repository.claim);

    expect(await code(() => service.executeMutation(
      'owner',
      { ...preview, changes: { ...preview.changes, summary: 'Changed' } },
      authority(preview)
    )))
      .to.equal('calendar_approval_changed');

    expect(gateway.calendar.getCalls().filter(call => call.args[1] !== 'GET')).to.have.length(0);
  });

  it('creates one deterministic event using the exact attendees, notifications and DST offsets', async () => {
    const preview = await service.prepareMutation(
      'owner',
      'create',
      { ...input, changes: { ...input.changes, attendees: [{ email: 'guest@example.com' }] } }
    );
    const result = await service.executeMutation('owner', preview, authority(preview));

    expect(result).to.include({ status: 'succeeded', eventId: 'created' });
    expect(result.approvedTimeRange).to.deep.equal({ start: input.changes.start, end: input.changes.end });
    const request = gateway.calendar.getCalls().find(call => call.args[1] === 'POST')!;

    expect(request.args[2]).to.equal('/calendars/team%40example.com/events');
    expect(request.args[3]).to.include({ sendUpdates: 'all' });
    expect(request.args[4]).to.include({ summary: 'Review' });
    expect(request.args[4]?.attendees).to.deep.equal(preview.changes.attendees);
    expect(request.args[4]?.start).to.deep.equal({ dateTime: '2026-11-01T05:30:00.000Z', timeZone: 'UTC' });
    expect(request.args[4]?.end).to.deep.equal({ dateTime: '2026-11-01T06:30:00.000Z', timeZone: 'UTC' });
    expect(preview.changes.start).to.deep.equal(input.changes.start);
    expect(preview.changes.end).to.deep.equal(input.changes.end);
    expect(request.args[4]?.id).to.match(/^[a-f0-9]{64}$/);
    sinon.assert.calledWith(repository.finish, sinon.match({ digest: preview.digest }), 'succeeded');
  });

  it('rejects invalid DST offsets, invalid dates, future-only and reversed all-day ranges', async () => {
    const invalidInputs = [
      {
        ...input,
        changes: { ...input.changes, start: { dateTime: '2026-07-01T10:00:00-05:00', timeZone: 'America/New_York' } }
      },
      {
        ...input,
        changes: { ...input.changes, start: { dateTime: '2026-03-08T02:30:00-05:00', timeZone: 'America/New_York' } }
      },
      { ...input, changes: { summary: 'Bad date', start: { date: '2026-02-30' }, end: { date: '2026-03-02' } } },
      { ...input, occurrenceScope: 'future' },
      { ...input, changes: { summary: 'Bad range', start: { date: '2026-10-25' }, end: { date: '2026-10-24' } } },
    ];

    for (const args of invalidInputs) expect(await code(() => service.prepareMutation('owner', 'create', args))).not.to.equal('none');
  });

  it('uses exclusive all-day end, partial updates and If-Match while preserving online meetings', async () => {
    const preview = await service.prepareMutation('owner', 'update', { ...input, eventId: 'event', changes: { summary: 'After' } });

    expect(preview.before?.onlineMeeting).to.deep.equal(event.conferenceData);

    await service.executeMutation('owner', preview, authority(preview));

    const request = gateway.calendar.getCalls().find(call => call.args[1] === 'PATCH')!;

    expect(request.args[4]).to.deep.equal({ summary: 'After' });
    expect(request.args[6]).to.equal('version-one');
  });

  it('rejects stale event versions after approval and requires explicit recurring edit scope', async () => {
    const preview = await service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' });

    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/') ? { summary: 'Team calendar', accessRole: 'owner' } : { ...event, etag: 'changed' });

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('calendar_approval_changed');

    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/') ? { summary: 'Team calendar', accessRole: 'owner' } : { ...event, recurrence: ['RRULE:FREQ=DAILY;COUNT=3'] });

    expect(await code(() => service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' }))).to.equal('calendar_invalid_arguments');
    expect((await service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event', occurrenceScope: 'series' })).occurrenceScope).to.equal('series');

    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/') ? { summary: 'Team calendar', accessRole: 'owner' } : { ...event, id: 'instance', recurringEventId: 'master' });

    expect(await code(() => service.prepareMutation('owner', 'update', { ...input, eventId: 'instance', occurrenceScope: 'series' }))).to.equal('calendar_invalid_arguments');
  });

  it('responds only for the selected account self attendee and preserves all other attendee data', async () => {
    const preview = await service.prepareMutation('owner', 'respond', { ...input, eventId: 'event', changes: { responseStatus: 'accepted' } });
    await service.executeMutation('owner', preview, authority(preview));

    const request = gateway.calendar.getCalls().find(call => call.args[1] === 'PATCH')!;

    expect(request.args[4]?.attendees).to.deep.equal([
      { ...event.attendees[0], responseStatus: 'accepted' }, event.attendees[1],
    ]);
  });

  it('returns confirmed receipt without replay, and blocks uncertain outcomes and cross-account key conflicts', async () => {
    const preview = await service.prepareMutation('owner', 'create', input);

    repository.claim.callsFake(async identity => ({ ...identity, claimed: false, status: 'succeeded', result: { eventId: 'prior' } }));

    expect(await service.executeMutation('owner', preview, authority(preview))).to.include({ eventId: 'prior', deduplicated: true });

    repository.claim.callsFake(async identity => ({ ...identity, claimed: false, status: 'unknown' }));

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('external_outcome_unknown');

    repository.claim.callsFake(async identity => ({ ...identity, providerAccountId: 'other', claimed: false, status: 'succeeded' }));

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('external_operation_conflict');

    expect(gateway.calendar.getCalls().filter(call => call.args[1] !== 'GET')).to.have.length(0);
  });

  it('never dispatches after cancellation or revoked account capability while the claim waits', async () => {
    const preview = await service.prepareMutation('owner', 'create', input);

    const controller = new AbortController();
    repository.claim.callsFake(async identity => {
      controller.abort();

      return { ...identity, claimed: true, status: 'dispatching' };
    });

    expect(await code(() => service.executeMutation('owner', preview, { ...authority(preview), abortSignal: controller.signal }))).not.to.equal('none');

    expect(gateway.calendar.getCalls().filter(call => call.args[1] !== 'GET')).to.have.length(0);
    repository.claim.callsFake(async identity => {
      accounts.authorizedCredential.rejects(new Error('permission revoked'));

      return { ...identity, claimed: true, status: 'dispatching' };
    });

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).not.to.equal('none');

    expect(gateway.calendar.getCalls().filter(call => call.args[1] !== 'GET')).to.have.length(0);
  });

  it('records uncertain delivery after an external timeout and never exposes provider errors', async () => {
    const preview = await service.prepareMutation('owner', 'create', input);

    gateway.calendar.callsFake(async (_token, method) => {
      if (method === 'GET') return { summary: 'Team calendar', accessRole: 'owner' };

      throw new Error('private token');
    });

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('external_outcome_unknown');

    sinon.assert.calledWith(repository.finish, sinon.match({ digest: preview.digest }), 'unknown');
  });

  it('bounds event searches, freezes account and uses its preferred calendar', async () => {
    repository.preferredCalendar.resolves('preferred@example.com');
    gateway.calendar.resolves({ items: [event], nextPageToken: 'next' });

    const result = await service.read('owner', 'events', { timeMin: '2026-10-23T00:00:00Z', timeMax: '2026-10-24T00:00:00Z' });

    expect(result).to.include({ calendarId: 'preferred@example.com', providerAccountId: 'account', nextPageToken: 'next' });
    expect(result.provider).to.equal('google');
    expect(gateway.calendar.lastCall.args[3]?.maxResults).to.equal('10');
    expect(gateway.calendar.lastCall.args[3]?.timeZone).to.equal('UTC');

    expect(await code(() => service.read('owner', 'events', { timeMin: '2026-01-01T00:00:00Z', timeMax: '2028-01-01T00:00:00Z' }))).to.equal('calendar_invalid_arguments');
  });

  it('requires new approval when the calendar identity changes and refuses incomplete attendee previews', async () => {
    const preview = await service.prepareMutation('owner', 'create', input);

    expect(preview).to.include({ accountEmail: 'me@example.com', calendarName: 'Team calendar' });
    gateway.calendar.resolves({ summary: 'Renamed calendar', accessRole: 'owner' });

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('calendar_approval_changed');

    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/')
      ? { summary: 'Team calendar', accessRole: 'owner' } : { ...event, attendeesOmitted: true });

    expect(await code(() => service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' }))).to.equal('calendar_preview_incomplete');
  });

  it('requests UTC event response times and returns canonical instants with original zone metadata', async () => {
    gateway.calendar.resolves({ ...event, start: input.changes.start, end: input.changes.end });

    const result = await service.read('owner', 'event', { ...input, eventId: 'event' });

    expect(gateway.calendar.lastCall.args[3]).to.deep.equal({ timeZone: 'UTC' });
    expect(result.event).to.have.deep.property(
      'start',
      { dateTime: '2026-11-01T05:30:00.000Z', timeZone: 'UTC', originalTimeZone: 'America/New_York' }
    );
    expect(result.event).to.have.deep.property(
      'end',
      { dateTime: '2026-11-01T06:30:00.000Z', timeZone: 'UTC', originalTimeZone: 'America/New_York' }
    );
  });

  it('permits write-only account calendar selection without granting read tool access', async () => {
    accounts.authorizedCredential.withArgs('owner', 'calendar.read', 'account')
      .rejects(new AppError(403, 'Read disabled.', { code: 'google_capability_disabled' }));
    gateway.calendar.withArgs('token', 'GET', '/users/me/calendarList').resolves({ items: [{ id: 'team@example.com', summary: 'Team', accessRole: 'writer' }] });

    const result = await service.listForSettings('owner', 'account');

    expect(result.calendars).to.deep.equal([{ id: 'team@example.com', name: 'Team', timeZone: undefined, primary: false, canWrite: true }]);

    await service.setPreferredCalendar('owner', 'account', 'team@example.com');

    sinon.assert.calledWithExactly(repository.setPreferredCalendar, 'owner', 'google', 'account', 'team@example.com');

    expect(await code(() => service.read('owner', 'calendars', { providerAccountId: 'account' }))).to.equal('google_capability_disabled');
  });

  it('supports all-day recurring creation with exclusive end and negative weekday ordinals', async () => {
    const changes = {
      summary: 'Monthly review',
      start: { date: '2026-10-25' },
      end: { date: '2026-10-26' },
      recurrence: ['RRULE:FREQ=MONTHLY;BYDAY=-1SU']
    };

    const preview = await service.prepareMutation('owner', 'create', { ...input, changes });

    expect(preview.changes).to.deep.equal(changes);

    await service.executeMutation('owner', preview, authority(preview));

    const request = gateway.calendar.getCalls().find(call => call.args[1] === 'POST')!;

    expect(request.args[4]?.recurrence).to.deep.equal(changes.recurrence);
  });

  it('bounds availability intervals and marks omitted or unavailable provider results incomplete', async () => {
    const window = { timeMin: '2026-10-23T00:00:00Z', timeMax: '2026-10-24T00:00:00Z' };
    gateway.calendar.resolves({ calendars: { primary: { busy: Array.from({ length: 201 }, () => ({ start: window.timeMin, end: window.timeMax })) } } });

    const result = await service.read('owner', 'availability', window);

    expect(result.availability).to.have.property('incomplete', true);
    expect((result.availability as { busy: unknown[] }).busy).to.have.length(200);
    gateway.calendar.resolves({ calendars: {} });

    expect((await service.read('owner', 'availability', window)).availability).to.have.property('incomplete', true);
  });

  it('keeps usable Google events, identifies partial records and refuses unsafe approvals', async () => {
    const window = { timeMin: '2026-10-23T00:00:00Z', timeMax: '2026-10-24T00:00:00Z' };
    const malformed = { ...event, id: 'partial', attendees: [...event.attendees, { email: {} }], etag: {} };
    gateway.calendar.resolves({ items: [event, malformed, { ...event, id: 42 }] });
    const page = await service.read('owner', 'events', window);
    expect(page).to.have.property('incomplete', true);
    const events = page.events as NonNullable<CalendarMutationPreview['before']>[];
    expect(events.map(item => item.id)).to.deep.equal(['event', 'partial']);
    expect(events[0]).not.to.have.property('incomplete');
    expect(events[1]).to.include({ incomplete: true, version: '' });
    expect(events[1].attendees).to.have.length(2);
    const invalidAddresses = [
      'no-domain', 'guest@-example.org', 'guest@sample..org', '"line\nbreak"@example.org',
      'guest@[IPv6:127.0.0.1]', 'guest@[IPv6:fe80::1%eth0]', 'guest@[IPv6:2001::db8::7]',
      '𠮷..田@example.jp', '𠮷\u0085田@example.jp', '\uD842@example.jp', 'guest@\uDFB7.example',
      '𠮷'.repeat(16) + 'a@example.jp',
      '𠮷'.repeat(16) + '@' + ['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(62)].join('.'),
    ];
    for (const change of [
      { id: 'another' }, { etag: {} }, { etag: '*' }, { attendees: [null] }, { start: { date: '2026-02-31' } },
      { start: { dateTime: '2026-W05-1', timeZone: 'UTC' }, end: { dateTime: '2026-W05-2', timeZone: 'UTC' } },
      { attendees: [{ email: 'guest@example.org', responseStatus: 17 }] },
      { attendees: [{ email: 'guest@example.org', self: 'true' }] },
      ...invalidAddresses.map(email => ({ attendees: [{ email }] })),
    ]) {
      gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/')
        ? { summary: 'Team', accessRole: 'owner' } : { ...event, ...change });
      expect(await code(() => service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' }))).to.equal('calendar_provider_event_incomplete');
    }
    expect(gateway.calendar.getCalls().every(call => call.args[1] === 'GET')).to.equal(true);
  });

  it('declines reads and existing-event previews when Google returns a null event', async () => {
    const liveGateway = new GoogleWorkspaceGatewayImpl(sandbox.createStubInstance(ConfigService));
    const calendar = new GoogleCalendarService(accounts, liveGateway, repository, new ApprovedExternalOperationService(repository));
    const fetchStub = sandbox.stub(globalThis, 'fetch').callsFake(async url => Response.json(
      String(url).includes('/users/me/calendarList/') ? { summary: 'Team', accessRole: 'owner' } : null
    ));
    const args = { ...input, eventId: 'event' };
    expect(await code(() => calendar.read('owner', 'event', args))).to.equal('google_calendar_invalid_response');
    expect(await code(() => calendar.prepareMutation('owner', 'cancel', args))).to.equal('google_calendar_invalid_response');
    expect((await calendar.prepareMutation('owner', 'create', input)).operation).to.equal('create');
    expect(fetchStub.getCalls().every(call => call.args[1]?.method === 'GET')).to.equal(true);
  });

  it('preserves guests and approved title edits when Google returns null optional attendee fields', async () => {
    const email = 'guest@example.org';
    let guest: Record<string, unknown> = { email };
    gateway.calendar.callsFake(async (_token, method, path) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };
      return method === 'GET' ? { ...event, attendees: [guest] } : { id: event.id };
    });
    const args = { ...input, eventId: event.id, changes: { summary: 'New title' } };
    const approved = await service.prepareMutation('owner', 'update', args);
    guest = { email, self: null, responseStatus: null };
    const read = await service.read('owner', 'event', args);
    expect(read).not.to.have.property('incomplete');
    const current = await service.prepareMutation('owner', 'update', args);
    expect(current.before?.attendees).to.deep.equal([{ email, response: '', self: false, organizer: false }]);
    expect(current.digest).to.equal(approved.digest);
    await service.executeMutation('owner', approved, authority(approved));
    expect(gateway.calendar.lastCall.args[4]).to.deep.equal({ summary: 'New title' });

    const rsvp = { ...args, changes: { responseStatus: 'accepted' } };
    expect(await code(() => service.prepareMutation('owner', 'respond', rsvp))).to.equal('calendar_invalid_arguments');
  });

  it('keeps Google guests without a disclosed mailbox in read results and unrelated edit approvals', async () => {
    const guest = { id: 'profile-1', displayName: 'Workshop guest', responseStatus: 'accepted' };
    const raw = { ...event, attendees: [...event.attendees, guest] };
    gateway.calendar.callsFake(async (_token, method, path) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };
      return method === 'GET' ? raw : { id: event.id };
    });
    const args = { ...input, eventId: event.id, changes: { summary: 'New title' } };
    const read = await service.read('owner', 'event', args);
    const preview = await service.prepareMutation('owner', 'update', args);
    expect(read).not.to.have.property('incomplete');
    expect(preview.before?.attendees).to.deep.equal((read.event as CalendarMutationPreview['before'])?.attendees);
    expect(preview.before?.attendees.at(-1)).to.deep.equal({
      email: '', profileId: guest.id, displayName: guest.displayName, response: 'accepted', self: false, organizer: false,
    });
    await service.executeMutation('owner', preview, authority(preview));
    expect(gateway.calendar.lastCall.args[4]).to.deep.equal({ summary: 'New title' });

    const cancel = () => service.prepareMutation('owner', 'cancel', args);
    const respond = () => service.prepareMutation('owner', 'respond', { ...args, changes: { responseStatus: 'accepted' } });
    const replace = () => service.prepareMutation('owner', 'update', { ...args, changes: { attendees: [] } });
    for (const prepare of [cancel, respond, replace]) expect(await code(prepare)).to.equal('calendar_invalid_arguments');
    guest.id = 'profile-2';
    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('calendar_approval_changed');
    expect(gateway.calendar.getCalls().filter(call => call.args[1] === 'PATCH')).to.have.length(1);
  });

  it('preserves an existing SMTPUTF8 attendee through a title-only edit', async () => {
    const email = '𠮷田@example.jp';
    gateway.calendar.withArgs('token', 'GET', '/calendars/team%40example.com/events/event')
      .resolves({ ...event, attendees: [{ email }] });
    const request = { ...input, eventId: event.id, changes: { summary: 'Updated title' } };
    const read = await service.read('owner', 'event', request);
    expect(read).not.to.have.property('incomplete');
    expect((read.event as CalendarMutationPreview['before'])?.attendees.map(attendee => attendee.email)).to.deep.equal([email]);

    const preview = await service.prepareMutation('owner', 'update', request);
    expect(preview.before?.attendees.map(attendee => attendee.email)).to.deep.equal([email]);
    await service.executeMutation('owner', preview, authority(preview));
    expect(gateway.calendar.lastCall.args[4]).to.deep.equal({ summary: 'Updated title' });
  });

  it('preserves RFC mailbox punctuation on existing invitations during reads, approvals and dispatch', async () => {
    const addresses = ['sales&support@example.org', 'guest@bücher.example', 'служба@example.xn--p1ai', 'Guest@[IPv6:2001:db8::7]'];
    const guests = addresses.map(email => ({ email, responseStatus: 'accepted' }));
    const raw = { ...event, attendees: [...event.attendees, ...guests] };
    gateway.calendar.callsFake(async (_token, method, path) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };
      return method === 'GET' ? raw : { id: raw.id };
    });
    const args = { ...input, eventId: event.id, changes: { responseStatus: 'accepted' } };
    const result = await service.read('owner', 'event', args);
    expect(result).not.to.have.property('incomplete');
    const preview = await service.prepareMutation('owner', 'respond', args);
    expect(preview.before?.attendees.map(attendee => attendee.email)).to.include.members(addresses);
    await service.executeMutation('owner', preview, authority(preview));
    expect(gateway.calendar.lastCall.args[4]?.attendees).to.deep.include.members(guests);
  });

  it('rechecks attendee data after approval and before dispatch even when Google repeats the same revision', async () => {
    let reads = 0;
    gateway.calendar.callsFake(async (_token, _method, path) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };
      reads++;
      return reads < 3 ? event : { ...event, attendees: [...event.attendees, { email: 'other@example.com', self: 'false' }] };
    });
    const preview = await service.prepareMutation('owner', 'respond', { ...input, eventId: 'event', changes: { responseStatus: 'accepted' } });
    await service.executeMutation('owner', preview, authority(preview)).catch(() => undefined);
    expect(reads).to.equal(3);
    expect(gateway.calendar.getCalls().every(call => call.args[1] === 'GET')).to.equal(true);
  });

  it('does not infer free time from malformed intervals or provider errors', async () => {
    const window = { timeMin: '2026-10-23T00:00:00Z', timeMax: '2026-10-24T00:00:00Z' };
    const valid = { start: window.timeMin, end: window.timeMax };
    gateway.calendar.resolves({ calendars: { primary: { busy: [valid, { start: {}, end: [] }], errors: [{ reason: {} }] } } });
    const result = await service.read('owner', 'availability', window);
    expect(result.availability).to.deep.include({ busy: [valid], errors: [], incomplete: true });
    gateway.calendar.resolves({ calendars: { primary: { busy: [] } } });
    expect((await service.read('owner', 'availability', window)).availability).to.deep.equal({ busy: [], errors: [], incomplete: false });
  });

  it('reconciles an accepted create whose response was lost by reading its deterministic ID without sending again', async () => {
    let acceptedId = '';
    let acceptedTimes: Record<string, unknown> = {};
    gateway.calendar.callsFake(async (_token, method, path, _query, body) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };

      if (method === 'POST') {
        acceptedId = String(body?.id);
        acceptedTimes = { start: body?.start, end: body?.end };
        throw new Error('response lost after provider acceptance');
      }

      return { id: acceptedId, ...acceptedTimes };
    });

    const preview = await service.prepareMutation('owner', 'create', input);
    const result = await service.executeMutation('owner', preview, authority(preview));

    expect(result).to.include({ eventId: acceptedId, reconciled: true, status: 'succeeded' });
    expect(gateway.calendar.getCalls().filter(call => call.args[1] === 'POST')).to.have.length(1);
    sinon.assert.calledWith(repository.finish, sinon.match({ digest: preview.digest }), 'unknown');
    sinon.assert.calledWith(
      repository.reconcile,
      sinon.match({ digest: preview.digest }),
      sinon.match({ eventId: acceptedId })
    );
  });

  it('freezes exact current and requested reminders, validates provider limits and dispatches the approved overrides', async () => {
    gateway.calendar.callsFake(async (_token, method, path) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };

      return method === 'GET' ? { ...event, reminders: { useDefault: true } } : { id: 'event' };
    });
    const reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: 15 }, { method: 'email', minutes: 60 }] };

    const preview = await service.prepareMutation('owner', 'update', { ...input, eventId: 'event', changes: { reminders } });

    expect(preview.before?.reminders).to.deep.equal({ useDefault: true });
    expect(preview.changes.reminders).to.deep.equal(reminders);

    await service.executeMutation('owner', preview, authority(preview));

    expect(gateway.calendar.getCalls().find(call => call.args[1] === 'PATCH')?.args[4]).to.deep.equal({ reminders });

    expect(await code(() => service.prepareMutation(
      'owner',
      'create',
      {
        ...input,
        changes: { ...input.changes, reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 40321 }] } }
      }
    ))).not.to.equal('none');
    expect(await code(() => service.prepareMutation(
      'owner',
      'create',
      { ...input, changes: { ...input.changes, isReminderOn: true, reminderMinutesBeforeStart: 15 } }
    ))).to.equal('calendar_invalid_arguments');
  });

  it('rejects ambiguous creation scope and recurrence changes to a single occurrence before approval', async () => {
    expect(await code(() => service.prepareMutation('owner', 'create', { ...input, occurrenceScope: 'occurrence' }))).to.equal('calendar_invalid_arguments');

    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/')
      ? { summary: 'Team calendar', accessRole: 'owner' } : { ...event, recurringEventId: 'master' });

    expect(await code(() => service.prepareMutation(
      'owner',
      'update',
      { ...input, eventId: 'event', occurrenceScope: 'occurrence', changes: { recurrence: ['RRULE:FREQ=DAILY'] } }
    ))).to.equal('calendar_invalid_arguments');
  });

  it('marks bounded read fields and rejects every mutation whose prior event is incomplete', async () => {
    const raw = {
      ...event, summary: 't'.repeat(1025), description: 'd'.repeat(8001), location: 'l'.repeat(2049),
      attendees: Array.from({ length: 101 }, () => ({ email: 'guest@example.com' }))
    };
    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/')
      ? { summary: 'Team calendar', accessRole: 'owner' } : raw);

    const result = await service.read('owner', 'event', { ...input, eventId: 'event' });

    const read = result.event as NonNullable<CalendarMutationPreview['before']>;

    expect(read.truncatedFields).to.deep.equal(['title', 'description', 'location', 'attendees']);
    expect([read.title.length, read.description!.length, read.location!.length, read.attendees.length]).to.deep.equal([1024, 8000, 2048, 100]);

    for (const operation of ['update', 'cancel', 'respond'] as const) {
      expect(await code(() => service.prepareMutation('owner', operation, {
        ...input, eventId: 'event',
        changes: operation === 'respond' ? { responseStatus: 'declined' } : { summary: 'After' }
      }))).to.equal('calendar_preview_incomplete');
    }

    raw.summary = 't'.repeat(1024);
    raw.location = 'l'.repeat(2048);
    raw.attendees = [];

    for (const operation of ['update', 'cancel'] as const) {
      expect(await code(() => service.prepareMutation('owner', operation, { ...input, eventId: 'event', changes: { summary: 'After' } }))).to.equal('calendar_preview_incomplete');
    }

    raw.description = 'd'.repeat(8000);

    expect((await service.read('owner', 'event', { ...input, eventId: 'event' })).event).not.to.have.property('truncatedFields');

    sinon.assert.notCalled(repository.claim);
  });

  it('allows appointment deletion and organizer cancellation but directs invitees to decline instead', async () => {
    let raw = { ...event, organizer: { self: false } };
    gateway.calendar.callsFake(async (_token, _method, path) => path.startsWith('/users/me/calendarList/')
      ? { summary: 'Team calendar', accessRole: 'owner' } : raw);

    expect(await code(() => service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' }))).to.equal('calendar_cancel_requires_organizer');
    expect((await service.prepareMutation('owner', 'respond', { ...input, eventId: 'event', changes: { responseStatus: 'declined' } })).operation).to.equal('respond');

    raw = { ...raw, attendees: [] };

    expect((await service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' })).operation).to.equal('cancel');

    raw = { ...event, organizer: { self: true } };

    expect((await service.prepareMutation('owner', 'cancel', { ...input, eventId: 'event' })).before?.organizer).to.deep.equal({ self: true });
  });

  it('does not confirm or reconcile an accepted write whose returned instant differs from the frozen approval', async () => {
    let acceptedId = '';
    const wrongTimes = { start: input.changes.start, end: { dateTime: '2026-11-01T01:30:00-04:00', timeZone: 'America/New_York' } };
    gateway.calendar.callsFake(async (_token, method, path, _query, body) => {
      if (path.startsWith('/users/me/calendarList/')) return { summary: 'Team calendar', accessRole: 'owner' };

      if (method === 'POST') acceptedId = String(body?.id);

      return { id: acceptedId, ...wrongTimes };
    });

    const preview = await service.prepareMutation('owner', 'create', input);

    expect(await code(() => service.executeMutation('owner', preview, authority(preview)))).to.equal('external_outcome_unknown');

    expect(gateway.calendar.getCalls().filter(call => call.args[1] === 'POST')).to.have.length(1);
    sinon.assert.calledWith(repository.finish, sinon.match.any, 'unknown');
    sinon.assert.notCalled(repository.reconcile);
  });

  it('retains recurring IANA wall times and rejects ambiguous series times before approval', async () => {
    const changes = {
      summary: 'Series',
      start: { dateTime: '2026-11-02T09:00:00-05:00', timeZone: 'America/New_York' },
      end: { dateTime: '2026-11-02T10:00:00-05:00', timeZone: 'America/New_York' },
      recurrence: ['RRULE:FREQ=DAILY;COUNT=2']
    };

    const preview = await service.prepareMutation('owner', 'create', { ...input, changes });
    await service.executeMutation('owner', preview, authority(preview));

    expect(gateway.calendar.getCalls().find(call => call.args[1] === 'POST')?.args[4]).to.deep.include(changes);

    expect(await code(() => service.prepareMutation('owner', 'create', { ...input, changes: { ...input.changes, recurrence: changes.recurrence } }))).to.equal('calendar_invalid_arguments');
  });
});

async function code(action: () => Promise<unknown>): Promise<string> {
  try {
    await action();

    return 'none';
  } catch (error) { return error && typeof error === 'object' && 'code' in error ? String(error.code) : 'validation'; }
}
