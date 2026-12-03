import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import { up as microsoftMigration } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/microsoft_integrations/20261023000400_create_microsoft_integrations.js';
import { up as operationMigration } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';
import { KnexMicrosoftIntegrationRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import { KnexExternalOperationRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { MicrosoftIntegrationAppService } from '../../../src/modules/integrations/application/services/microsoft/MicrosoftIntegrationAppService.js';
import { MicrosoftWorkspaceOperations } from '../../../src/modules/integrations/application/services/microsoft/MicrosoftWorkspaceOperations.js';
import { MicrosoftMailSendService } from '../../../src/modules/integrations/application/services/microsoft/outlook/MicrosoftMailSendService.js';
import { MicrosoftCalendarService } from '../../../src/modules/integrations/application/services/microsoft/calendar/MicrosoftCalendarService.js';
import { MicrosoftGraphGatewayImpl } from '../../../src/modules/integrations/infrastructure/services/microsoft/MicrosoftGraphGatewayImpl.js';
import { MsalMicrosoftIdentityGateway } from '../../../src/modules/integrations/infrastructure/services/microsoft/MsalMicrosoftIdentityGateway.js';
import { OAuthTempStateAppService } from '../../../src/modules/integrations/application/services/oauth/OAuthTempStateAppService.js';
import { ApprovedExternalOperationService } from '../../../src/modules/integrations/application/services/ApprovedExternalOperationService.js';
import { ExternalProviderRejection } from '../../../src/shared/integrations/ExternalProviderRejection.js';

describe('Microsoft integration durable recovery', () => {
  const sandbox = sinon.createSandbox();
  let db: Knex;
  let repository: KnexMicrosoftIntegrationRepository;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let identity: sinon.SinonStubbedInstance<MsalMicrosoftIdentityGateway>;
  let graph: sinon.SinonStubbedInstance<MicrosoftGraphGatewayImpl>;
  let states: sinon.SinonStubbedInstance<OAuthTempStateAppService>;
  const accountId = 'tenant:account';
  const args = {
    providerAccountId: accountId,
    to: ['recipient@example.com'],
    subject: 'Exact subject',
    body: 'Exact body',
  };
  beforeEach(async () => {
    db = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });

    await db.raw('PRAGMA foreign_keys = ON');
    await db.schema.createTable('users', (table) => {
      table.string('id').primary();
    });
    await db('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await microsoftMigration(db);
    await operationMigration(db);

    config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('integrations.oauthTokenEncryptionKey').returns('ab'.repeat(32));
    config.getOptionalBoolean.withArgs('integrations.microsoft.enabled').returns(true);
    repository = new KnexMicrosoftIntegrationRepository(db, config);

    await repository.saveAuthorizedAccount(
      {
        userId: 'owner',
        providerAccountId: accountId,
        tenantId: 'tenant',
        localAccountId: 'account',
        homeAccountId: 'home',
        username: 'sender@example.com',
        accountKind: 'organization',
        enabledCapabilities: ['outlook.send', 'calendar.write'],
        grantedScopes: ['Mail.Send', 'User.Read', 'Calendars.ReadWrite'],
        reconnectRequired: false,
      },
      'refresh-secret-cache',
    );

    identity = sandbox.createStubInstance(MsalMicrosoftIdentityGateway);
    identity.acquire.resolves({
      accessToken: 'access-secret',
      scopes: ['User.Read', 'Mail.Send', 'Calendars.ReadWrite'],
      serializedCache: 'refreshed-secret-cache',
    });
    states = sandbox.createStubInstance(OAuthTempStateAppService);
    graph = sandbox.createStubInstance(MicrosoftGraphGatewayImpl);
    graph.request.callsFake(async (_token, method, path) => {
      if (method === 'GET' && path.startsWith('/me?')) return { mail: 'sender@example.com' };
      if (method === 'GET') return { id: 'calendar', name: 'Calendar', canEdit: true };

      return { httpStatus: 202 };
    });
  });
  afterEach(async () => {
    sandbox.restore();

    await db.destroy();
  });
  function services() {
    const accounts = new MicrosoftIntegrationAppService(config, states, repository, identity);
    const operations = new MicrosoftWorkspaceOperations(accounts, repository, graph);
    const approved = new ApprovedExternalOperationService(new KnexExternalOperationRepository(db));

    return {
      mail: new MicrosoftMailSendService(accounts, operations, graph, approved),
      calendar: new MicrosoftCalendarService(accounts, graph, repository, approved),
    };
  }
  function context(digest: string, operationKey = 'run:call') {
    return {
      operationKey,
      approvedDigest: digest,
      abortSignal: new AbortController().signal,
      authorizeDispatch: async () => undefined,
    };
  }
  it('reconstructs services and returns a persisted accepted receipt without another Graph send', async () => {
    const first = services().mail;

    const preview = await first.prepareSend('owner', args);
    await first.send(
      'owner',
      preview as unknown as Record<string, unknown>,
      context(preview.digest),
    );
    const replay = await services().mail.send(
      'owner',
      preview as unknown as Record<string, unknown>,
      context(preview.digest),
    );

    expect(replay).to.include({ status: 'accepted', deliveryConfirmed: false, deduplicated: true });
    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(1);

    expect(JSON.stringify(await db('microsoft_integration_accounts').first())).not.to.include(
      'secret-cache',
    );
    expect(await db('integration_external_operations').first()).to.include({
      status: 'succeeded',
      provider: 'microsoft',
      operation: 'outlook.send',
    });
  });
  it('keeps an uncertain send unknown across reconstruction and never automatically resends', async () => {
    graph.request
      .withArgs(sinon.match.string, 'POST')
      .rejects(new Error('network timeout after dispatch'));
    const first = services().mail;

    const preview = await first.prepareSend('owner', args);
    await failure(
      () =>
        first.send('owner', preview as unknown as Record<string, unknown>, context(preview.digest)),
      'external_outcome_unknown',
    );

    expect(await db('integration_external_operations').first()).to.include({ status: 'unknown' });
    await failure(
      () =>
        services().mail.send(
          'owner',
          preview as unknown as Record<string, unknown>,
          context(preview.digest),
        ),
      'external_outcome_unknown',
    );

    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(1);
  });
  it('records definitive Graph throttling as failed with retry metadata and no automatic retry', async () => {
    graph.request
      .withArgs(sinon.match.string, 'POST')
      .rejects(new ExternalProviderRejection(429, 'throttled', 'microsoft_throttled', 45));
    const first = services().mail;

    const preview = await first.prepareSend('owner', args);
    await failure(
      () =>
        first.send('owner', preview as unknown as Record<string, unknown>, context(preview.digest)),
      'microsoft_throttled',
    );
    const receipt = await db('integration_external_operations').first();

    expect(receipt).to.include({ status: 'failed' });
    expect(JSON.parse(receipt.result)).to.deep.equal({
      code: 'microsoft_throttled',
      retryAfterSeconds: 45,
    });

    await failure(
      () =>
        services().mail.send(
          'owner',
          preview as unknown as Record<string, unknown>,
          context(preview.digest),
        ),
      'external_operation_failed',
    );

    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(1);
  });
  it('records revoked dispatch authority as not dispatched and sends nothing', async () => {
    const first = services().mail;

    const preview = await first.prepareSend('owner', args);
    await repository.setPolicy('owner', accountId, [], 0);
    await failure(
      () =>
        first.send('owner', preview as unknown as Record<string, unknown>, context(preview.digest)),
      'microsoft_capability_disabled',
    );

    expect(await db('integration_external_operations').first()).to.include({
      status: 'not_dispatched',
    });

    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(0);
  });
  it('rechecks policy and lease after the final durable authorization await before sending', async () => {
    const mail = services().mail;

    const preview = await mail.prepareSend('owner', args);

    let calls = 0;
    const authority = {
      ...context(preview.digest),
      authorizeDispatch: async () => {
        calls += 1;

        if (calls === 3) await repository.setPolicy('owner', accountId, [], 0);
      },
    };

    await failure(
      () => mail.send('owner', preview as unknown as Record<string, unknown>, authority),
      'microsoft_capability_disabled',
    );

    expect(calls).to.equal(3);
    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(0);

    expect(await db('integration_external_operations').first()).to.include({
      status: 'not_dispatched',
    });
  });
  it('rechecks policy and lease after the final durable authorization await before calendar mutation', async () => {
    const calendar = services().calendar;

    const preview = await calendar.prepareMutation('owner', 'create', {
      providerAccountId: accountId,
      calendarId: 'calendar',
      sendUpdates: 'none',
      changes: { summary: 'Approved', start: { date: '2026-11-01' }, end: { date: '2026-11-02' } },
    });

    let calls = 0;
    const authority = {
      ...context(preview.digest),
      authorizeDispatch: async () => {
        calls += 1;

        if (calls === 3) await repository.setPolicy('owner', accountId, [], 0);
      },
    };

    await failure(
      () => calendar.executeMutation('owner', preview, authority),
      'microsoft_capability_disabled',
    );

    expect(calls).to.equal(3);
    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(0);

    expect(await db('integration_external_operations').first()).to.include({
      status: 'not_dispatched',
    });
  });
  it('reconciles uncertain calendar creation by the exact Graph transactionId without creating again', async () => {
    const calendar = services().calendar;

    const preview = await calendar.prepareMutation('owner', 'create', {
      providerAccountId: accountId,
      calendarId: 'calendar',
      sendUpdates: 'none',
      changes: { summary: 'Approved', start: { date: '2026-11-01' }, end: { date: '2026-11-02' } },
    });

    graph.request
      .withArgs(sinon.match.string, 'POST')
      .callsFake(async (_token, _method, _path, body) => {
        graph.listAll.resolves([{ id: 'created', ...body }]);
        throw new Error('response was lost');
      });

    const result = await calendar.executeMutation('owner', preview, context(preview.digest));

    expect(result).to.include({ eventId: 'created', reconciled: true, status: 'succeeded' });

    const replay = await services().calendar.executeMutation(
      'owner',
      preview,
      context(preview.digest),
    );

    expect(replay).to.include({ eventId: 'created', deduplicated: true });
    expect(graph.request.getCalls().filter((call) => call.args[1] === 'POST')).to.have.length(1);
  });
  it('keeps a provider-changed fold time unknown across receipt recovery and never resends', async () => {
    const calendar = services().calendar;

    const preview = await calendar.prepareMutation('owner', 'create', {
      providerAccountId: accountId, calendarId: 'calendar', sendUpdates: 'none',
      changes: {
        summary: 'Exact fold time',
        start: { dateTime: '2026-11-01T01:15:00-04:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-11-01T01:45:00-05:00', timeZone: 'America/New_York' }
      },
    });

    graph.request.withArgs(sinon.match.string, 'POST').callsFake(async (_token, _method, _path, body) => {
      const changed = { ...body, id: 'created', end: { dateTime: '2026-11-01T05:45:00.000', timeZone: 'UTC' } };
      graph.listAll.resolves([changed]);

      return changed;
    });

    await failure(() => calendar.executeMutation('owner', preview, context(preview.digest)), 'external_outcome_unknown');

    expect(await db('integration_external_operations').first()).to.include({ status: 'unknown' });
    await failure(() => services().calendar.executeMutation('owner', preview, context(preview.digest)),
      'external_outcome_unknown'
    );

    expect(graph.request.getCalls().filter(call => call.args[1] === 'POST')).to.have.length(1);

    expect(await db('integration_external_operations').first()).to.include({ status: 'unknown' });
  });
});

async function failure(action: () => Promise<unknown>, code: string): Promise<void> {
  let error: unknown;

  try {
    await action();
  } catch (caught) {
    error = caught;
  }

  expect(error).to.have.property('code', code);
}
