import { personalContextScopes } from '../../../../../application/services/projects/PersonalContextScopes.test.fixture.js';
import 'reflect-metadata';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { OutlookTool, OneDriveTool, MicrosoftCalendarTool } from './MicrosoftWorkspaceTools.js';
import { MicrosoftIntegrationServiceImpl } from '../../../../../../modules/integrations/application/services/microsoft/MicrosoftIntegrationServiceImpl.js';
import { MicrosoftCalendarService } from '../../../../../../modules/integrations/application/services/microsoft/calendar/MicrosoftCalendarService.js';
import { ToolRegistry } from '../../registry/ToolRegistry.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { ApprovedExternalOperationFailure } from '../../../../../../shared/integrations/ApprovedExternalOperationFailure.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { toModelVisibleToolFailure } from '../../executors/ToolExecutionFailure.js';
import { OperationCancelledError } from '../../../../../domain/errors/OperationCancelledError.js';

describe('Microsoft tool admission and approval', () => {
  const sandbox = sinon.createSandbox();
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let microsoft: sinon.SinonStubbedInstance<MicrosoftIntegrationServiceImpl>;
  let calendarService: sinon.SinonStubbedInstance<MicrosoftCalendarService>;
  let outlook: OutlookTool;
  let drive: OneDriveTool;
  let calendar: MicrosoftCalendarTool;
  beforeEach(() => {
    config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    microsoft = sandbox.createStubInstance(MicrosoftIntegrationServiceImpl);
    calendarService = sandbox.createStubInstance(MicrosoftCalendarService);
    microsoft.availableCapabilities.resolves(['outlook.read', 'onedrive.read']);
    microsoft.execute.resolves({ ok: true });
    calendarService.availableCapabilities.resolves(['calendar.read']);
    outlook = new OutlookTool(microsoft, config);
    drive = new OneDriveTool(microsoft, config);
    calendar = new MicrosoftCalendarTool(calendarService, config);
  });
  afterEach(() => sandbox.restore());
  it('gates every function by its own capability and refreshes availability after revocation', async () => {
    const registry = new ToolRegistry(config,
      [outlook, drive, calendar],
      personalContextScopes);

    const available = await registry.resolveForUser('owner');

    expect(available).to.have.length(13);
    expect(available.map((item) => item.name)).not.to.include('outlook_send');
    expect(microsoft.availableCapabilities.calledOnce).to.equal(true);
    expect(calendarService.availableCapabilities.calledOnce).to.equal(true);
    microsoft.availableCapabilities.resolves([]);
    calendarService.availableCapabilities.resolves([]);

    expect(await registry.resolveForUser('owner')).to.deep.equal([]);
  });
  it('requires exact mandatory approval for sends and calendar writes only', () => {
    expect(outlook.getApprovalPolicy().outlook_send).to.include({
      mode: 'always',
      mandatory: true,
      preview: 'exact',
      approvalCategory: 'email_send',
    });
    expect(drive.getApprovalPolicy()).to.deep.equal({});
    expect(Object.keys(calendar.getApprovalPolicy())).to.deep.equal([
      'microsoft_calendar_create',
      'microsoft_calendar_update',
      'microsoft_calendar_cancel',
      'microsoft_calendar_respond',
    ]);

    for (const policy of Object.values(calendar.getApprovalPolicy()))
      expect(policy).to.include({ mandatory: true, preview: 'exact' });

    expect(
      outlook.getSchemas().find((item) => item.name === 'outlook_send')?.parameters?.required,
    ).to.include('providerAccountId');
    expect(
      drive.getSchemas().find((item) => item.name === 'onedrive_browse')?.parameters,
    ).to.have.nested.property('properties.maxResults.maximum', 50);
  });
  it('never exposes tools when the Microsoft operator flag is disabled', async () => {
    config.getOptionalBoolean.withArgs('integrations.microsoft.enabled').returns(false);

    expect(
      new ToolRegistry(config,
      [outlook, drive, calendar],
      personalContextScopes).getAllSupportedTools(),
    ).to.deep.equal([]);
    expect(microsoft.availableCapabilities.called).to.equal(false);
  });
  it('binds reads through the owner service before checkpointing', async () => {
    const args = { query: 'report' };
    microsoft.prepareRead.resolves({ ...args, providerAccountId: 'tenant:account' });

    expect(await drive.prepareArguments('onedrive_search', args, 'owner')).to.deep.equal({
      ...args,
      providerAccountId: 'tenant:account',
    });

    expect(microsoft.prepareRead.firstCall.args).to.deep.equal(['owner', 'onedrive.search', args]);
  });
  it('prepares calendar reads through the account owner before checkpointing', async () => {
    const args = { eventId: 'event' };
    const prepared = { ...args, providerAccountId: 'tenant:account', calendarId: 'calendar' };
    calendarService.prepareRead.resolves(prepared);

    expect(await calendar.prepareArguments('microsoft_calendar_event', args, 'owner')).to.equal(prepared);
    sinon.assert.calledOnceWithExactly(calendarService.prepareRead, 'owner', 'event', args);
    sinon.assert.notCalled(calendarService.prepareMutation);
  });

  it('rejects direct send handlers without durable invocation identity and forwards trusted authority', async () => {
    let error: unknown;

    try {
      await outlook.handle('outlook_send', { digest: 'digest' }, 'owner');
    } catch (caught) {
      error = caught;
    }

    expect(error).to.have.property('code', 'tool_approval_required');
    expect(microsoft.execute.called).to.equal(false);
    const abortSignal = new AbortController().signal;
    const authorizeDispatch = async () => undefined;
    const context = {
      runId: 'run',
      userId: 'owner',
      abortSignal,
      authorizeDispatch,
      invocation: { providerToolCallId: 'call' },
    } as ToolExecutionContext;

    await outlook.handle('outlook_send', { digest: 'digest' }, 'owner', 'conversation', context);

    expect(microsoft.execute.firstCall.args).to.deep.equal([
      'owner',
      'outlook.send',
      { digest: 'digest' },
      { operationKey: 'run:call', approvedDigest: 'digest', abortSignal, authorizeDispatch },
    ]);
  });
  it('preserves proven dispatch outcomes and safe guidance for Outlook failures', async () => {
    const context = { runId: 'run', userId: 'owner', invocation: { providerToolCallId: 'call' } } as ToolExecutionContext;

    for (const outcome of ['not_executed', 'unknown'] as const) {
      const code = outcome === 'unknown' ? 'external_outcome_unknown' : 'microsoft_throttled';
      microsoft.execute.rejects(new ApprovedExternalOperationFailure(
        new AppError(429, 'refresh-secret and private provider response', { code, details: { retryAfterSeconds: 45 } }),
        outcome
      ));
      let failure: unknown;

      try { await outlook.handle('outlook_send', { digest: 'digest' }, 'owner', undefined, context); } catch (error) { failure = error; }

      expect(failure).to.include({ code, outcome, retryable: false });
      expect((failure as Error).message).not.to.include('refresh-secret');
      expect((failure as Error).message).to.include('45 seconds');
    }
  });

  it('forwards read cancellation and reports temporary contention without approval or write uncertainty', async () => {
    const abortSignal = new AbortController().signal;
    const context = { userId: 'owner', abortSignal } as ToolExecutionContext;
    microsoft.execute.rejects(new AppError(409, 'private cache data', { code: 'microsoft_cache_busy' }));
    calendarService.read.rejects(new AppError(409, 'private cache data', { code: 'microsoft_cache_busy' }));

    for (const [tool, name] of [[outlook, 'outlook_read_message'], [drive, 'onedrive_metadata'], [calendar, 'microsoft_calendar_event']] as const) {
      const failure = await tool.handle(name, {}, 'owner', undefined, context).catch((error: unknown) => error);

      const visible = toModelVisibleToolFailure(failure);

      expect(visible.error).to.include({ code: 'microsoft_cache_busy', retryable: true, outcome: 'not_executed' });
      expect(visible.error.message).not.to.match(/approval|preview|private/i);
    }

    expect(microsoft.execute.firstCall.args).to.deep.equal(['owner', 'outlook.message', {}, undefined, abortSignal]);
    expect(calendarService.read.firstCall.args).to.deep.equal(['owner', 'event', {}, abortSignal]);
  });

  it('uses safe read-only guidance for throttling and permissions while retaining cancellation', async () => {
    for (const [status, code, retryable] of [[429, 'microsoft_throttled', true], [403, 'microsoft_permission_denied', false]] as const) {
      microsoft.execute.rejects(new AppError(status, 'secret provider detail', { code, details: { retryAfterSeconds: 45 } }));

      const failure = await outlook.handle('outlook_search', {}, 'owner').catch((error: unknown) => error);

      const visible = toModelVisibleToolFailure(failure);

      expect(visible.error).to.include({ code, retryable, outcome: 'not_executed' });
      expect(visible.error.message).not.to.match(/approval|secret/i);
    }

    const controller = new AbortController();
    controller.abort();
    microsoft.execute.rejects(controller.signal.reason);
    const context = { userId: 'owner', abortSignal: controller.signal } as ToolExecutionContext;

    const failure = await outlook.handle('outlook_search', {}, 'owner', undefined, context).catch((error: unknown) => error);

    expect(failure).to.be.instanceOf(OperationCancelledError);
  });

  it('does not imply an uncertain mutation or expose untyped read transport errors', async () => {
    microsoft.execute.rejects(new TypeError('private provider token-response details'));

    const failure = await outlook.handle('outlook_read_message', {}, 'owner').catch((error: unknown) => error);

    const visible = toModelVisibleToolFailure(failure);

    expect(visible.error).to.include({ code: 'integration_read_failed', retryable: false, outcome: 'not_executed' });
    expect(visible.error.message).not.to.match(/private|approval|uncertain/i);
  });

  it('preserves definite provider read rejection without blaming valid arguments or exposing its body', async () => {
    microsoft.execute.rejects(new AppError(400, 'Tenant does not have a SPO license. private request details', {
      code: 'microsoft_provider_rejected',
    }));

    const failure = await drive.handle('onedrive_search', {}, 'owner').catch((error: unknown) => error);

    const visible = toModelVisibleToolFailure(failure);

    expect(visible.error).to.include({ code: 'microsoft_provider_rejected', retryable: false, outcome: 'not_executed' });
    expect(visible.error.message).to.include('service availability, licensing and access');
    expect(visible.error.message).not.to.match(/SPO|private|invalid|approval/i);
  });
});
