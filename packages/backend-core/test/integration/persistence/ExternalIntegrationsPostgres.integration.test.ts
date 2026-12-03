import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import { KnexGoogleIntegrationRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexGoogleIntegrationRepository.js';
import { KnexExternalOperationRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexExternalOperationRepository.js';
import { KnexMicrosoftIntegrationRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexMicrosoftIntegrationRepository.js';
import type { MicrosoftAccount } from '../../../src/modules/integrations/domain/models/MicrosoftIntegration.js';
import type { ExternalOperationIdentity } from '../../../src/modules/integrations/domain/ports/repositories/ExternalOperationRepository.js';
import { up as googleUp } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261023000100_create_google_integrations.js';
import { up as ledgerUp, down as ledgerDown } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261023000300_create_external_operations.js';
import { up as microsoftUp, down as microsoftDown } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/microsoft_integrations/20261023000400_create_microsoft_integrations.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_EXTERNAL_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('External integrations PostgreSQL migration and authority', function() {
  this.timeout(30_000);
  const sandbox = sinon.createSandbox();
  const accountId = 'tenant:local-account';
  const identity: ExternalOperationIdentity = {
    userId: 'owner', operationKey: 'run:call', provider: 'google', providerAccountId: 'google-account',
    operation: 'calendar.create', digest: 'approved-content-hash',
  };
  let schemaName: string;
  let admin: Knex;
  let first: Knex;
  let second: Knex;
  let google: KnexGoogleIntegrationRepository;
  let operations: KnexExternalOperationRepository;
  let competingOperations: KnexExternalOperationRepository;
  let microsoft: KnexMicrosoftIntegrationRepository;
  let competingMicrosoft: KnexMicrosoftIntegrationRepository;
  let existingGoogleSnapshot: unknown[];

  beforeEach(async () => {
    schemaName = `integration_extensions_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();

    await admin.raw('CREATE SCHEMA ??', [schemaName]);

    first = createPostgresClient(schemaName);
    second = createPostgresClient(schemaName);

    await first.schema.createTable('users', table => table.string('id').primary());
    await first('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await googleUp(first);

    google = new KnexGoogleIntegrationRepository(first);

    await seedExistingGoogle();
    existingGoogleSnapshot = await googleSnapshot(first);
    await ledgerUp(first);
    await microsoftUp(first);

    operations = new KnexExternalOperationRepository(first);
    competingOperations = new KnexExternalOperationRepository(second);
    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('integrations.oauthTokenEncryptionKey').returns('ab'.repeat(32));
    microsoft = new KnexMicrosoftIntegrationRepository(first, config);
    competingMicrosoft = new KnexMicrosoftIntegrationRepository(second, config);

    await microsoft.saveAuthorizedAccount(account(), 'synthetic serialized cache');
  });

  afterEach(async () => {
    sandbox.restore();

    try {
      await Promise.all([first?.destroy(), second?.destroy()]);
    } finally {
      try {
        if (admin && /^integration_extensions_[a-f0-9]{32}$/.test(schemaName)) {
          await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
        }
      } finally {
        await admin?.destroy();
      }
    }
  });

  async function seedExistingGoogle(): Promise<void> {
    await google.saveAccount('owner', 'google-account', ['gmail.read', 'gmail.send', 'drive.read']);
    await google.setDefault('owner', 'gmail', 'google-account');
    await google.claimSend('owner', 'existing-send', 'frozen-send-digest');
    await google.finishSend('owner', 'existing-send', 'sent', { id: 'retained-message' });
    await google.createTransaction({ userId: 'owner', txnId: 'existing-oauth', status: 'pending', expiresAt: Date.now() + 60_000 });
    await google.createDownload({
      id: 'existing-download',
      userId: 'owner',
      providerAccountId: 'google-account',
      service: 'drive',
      resource: { fileId: 'retained-file' },
      name: 'retained.txt',
      mimeType: 'text/plain',
      size: 3,
      sha256: 'retained-hash',
      expiresAt: Date.now() + 60_000
    });
  }

  function account(userId = 'owner'): Omit<MicrosoftAccount, 'version' | 'cacheVersion'> {
    return {
      userId,
      providerAccountId: accountId,
      tenantId: 'tenant',
      localAccountId: 'local-account',
      homeAccountId: 'home.tenant',
      username: `${userId}@example.com`,
      accountKind: 'organization',
      reconnectRequired: false,
      enabledCapabilities: ['outlook.read', 'outlook.send', 'calendar.read', 'calendar.write'],
      grantedScopes: ['User.Read', 'Mail.Read', 'Mail.Send', 'Calendars.ReadWrite']
    };
  }

  it('upgrades and rolls back only the new tables while retaining existing Google policies, downloads, OAuth and sent receipts', async () => {
    const snapshot = await googleSnapshot(first);

    expect(snapshot).to.deep.equal(existingGoogleSnapshot);

    expect(await google.claimSend('owner', 'existing-send', 'new-digest')).to.include({ claimed: false, status: 'sent', digest: 'frozen-send-digest' });
    await microsoftDown(first);
    await ledgerDown(first);

    expect(await googleSnapshot(first)).to.deep.equal(snapshot);
    expect(await first.schema.hasTable('users')).to.equal(true);
    expect(await first.schema.hasTable('integration_external_operations')).to.equal(false);
    expect(await first.schema.hasTable('microsoft_integration_accounts')).to.equal(false);
    await ledgerUp(first);
    await microsoftUp(first);

    expect(await googleSnapshot(first)).to.deep.equal(snapshot);
  });

  it('has one external dispatch claimant across independent connections and preserves provider/account/digest identity', async () => {
    const competing = { ...identity, provider: 'microsoft' as const, providerAccountId: accountId };

    const claims = await Promise.all([operations.claim(identity), competingOperations.claim(competing)]);

    expect(claims.filter(claim => claim.claimed)).to.have.length(1);
    const winner = claims.find(claim => claim.claimed)!;
    const selected: ExternalOperationIdentity = { ...identity, provider: winner.provider, providerAccountId: winner.providerAccountId };
    const wrong = { ...selected, digest: 'different-content' };

    await competingOperations.finish(wrong, 'succeeded', { eventId: 'wrong' });

    expect(await operations.claim(identity)).to.include({ status: 'dispatching', digest: identity.digest, provider: winner.provider });
    await operations.finish(selected, 'unknown');
    await competingOperations.reconcile(selected, { eventId: 'confirmed' });
    await operations.finish(selected, 'unknown');

    expect(await operations.claim(identity)).to.include({ claimed: false, status: 'succeeded' });
    expect((await operations.claim(identity)).result).to.deep.equal({ eventId: 'confirmed' });
    expect(await competingOperations.claim({ ...identity, userId: 'other' })).to.include({ claimed: true });
  });

  it('keeps preferred calendars unique per owner/provider/account under competing writes', async () => {
    await Promise.all([
      operations.setPreferredCalendar('owner', 'google', 'shared-account', 'calendar-one'),
      competingOperations.setPreferredCalendar('owner', 'google', 'shared-account', 'calendar-two'),
    ]);
    await operations.setPreferredCalendar('owner', 'microsoft', 'shared-account', 'ms-calendar');
    await competingOperations.setPreferredCalendar('other', 'google', 'shared-account', 'other-calendar');

    expect(['calendar-one', 'calendar-two']).to.include(await operations.preferredCalendar('owner', 'google', 'shared-account'));
    expect(await operations.preferredCalendar('owner', 'microsoft', 'shared-account')).to.equal('ms-calendar');
    expect(await operations.preferredCalendar('other', 'google', 'shared-account')).to.equal('other-calendar');
    expect(await operations.preferredCalendar('owner', 'google', 'missing')).to.be.undefined;
    expect(await first('integration_preferred_calendars').where({ userId: 'owner', provider: 'google', providerAccountId: 'shared-account' })).to.have.length(1);
  });

  it('allows one Microsoft policy compare-and-swap winner and prevents cross-owner updates or deleted-account resurrection', async () => {
    expect(await competingMicrosoft.getAccount('other', accountId)).to.be.undefined;
    expect(await competingMicrosoft.setPolicy('other', accountId, ['outlook.send'], 0)).to.equal(false);
    const winners = await Promise.all([
      microsoft.setPolicy('owner', accountId, ['calendar.read'], 0),
      competingMicrosoft.setPolicy('owner', accountId, ['outlook.send'], 0),
    ]);

    expect(winners.filter(Boolean)).to.have.length(1);

    expect(await microsoft.getAccount('owner', accountId)).to.include({ version: 1 });
    await microsoft.removeAccount('owner', accountId);

    expect(await competingMicrosoft.saveAuthorizedAccount(account(), 'stale reconnect cache', 1)).to.equal(false);
  });

  it('has one encrypted cache writer across connections and refuses stale versions, foreign owners and foreign releases', async () => {
    const leases = await Promise.all([
      microsoft.acquireCacheLease('owner', accountId, 'writer-one', Date.now() + 30_000),
      competingMicrosoft.acquireCacheLease('owner', accountId, 'writer-two', Date.now() + 30_000),
    ]);

    expect(leases.filter(Boolean)).to.have.length(1);
    const lease = leases.find(value => value)!;

    expect(lease.serializedCache).to.equal('synthetic serialized cache');

    expect(JSON.stringify(await first('microsoft_integration_accounts').first())).not.to.include('synthetic serialized cache');
    expect(await microsoft.getAccount('owner', accountId)).not.to.have.property('encryptedCache');
    expect(await competingMicrosoft.acquireCacheLease('other', accountId, lease.owner, Date.now() + 30_000)).to.be.undefined;
    expect(await competingMicrosoft.persistCache('other', accountId, lease, 'foreign cache', [])).to.equal(false);
    expect(await microsoft.persistCache('owner', accountId, lease, 'confirmed new cache', ['Mail.Read'])).to.equal(true);
    expect(await competingMicrosoft.persistCache('owner', accountId, lease, 'stale cache', ['Mail.Send'])).to.equal(false);
    await competingMicrosoft.releaseCacheLease('owner', accountId, 'foreign-writer');

    expect(await competingMicrosoft.acquireCacheLease('owner', accountId, 'foreign-writer', Date.now() + 30_000)).to.be.undefined;
    await microsoft.releaseCacheLease('owner', accountId, lease.owner);
    const next = await competingMicrosoft.acquireCacheLease('owner', accountId, 'next-writer', Date.now() + 30_000);

    expect(next?.serializedCache).to.equal('confirmed new cache');
    expect(next?.cacheVersion).to.equal(1);
  });

  it('rejects an expired cache writer after takeover and invalidates authority on reconnect or policy changes', async () => {
    const original = await microsoft.acquireCacheLease('owner', accountId, 'original', Date.now() + 30_000);
    await first('microsoft_integration_accounts').where({ userId: 'owner', providerAccountId: accountId })
      .update({ cacheLeaseExpiresAt: Date.now() - 1 });

    expect(await microsoft.renewCacheLease('owner', accountId, 'original', Date.now() + 30_000)).to.equal(false);
    const replacement = await competingMicrosoft.acquireCacheLease('owner', accountId, 'replacement', Date.now() + 30_000);

    expect(replacement).to.not.be.undefined;

    expect(await microsoft.persistCache('owner', accountId, original!, 'expired overwrite', [])).to.equal(false);
    await microsoft.releaseCacheLease('owner', accountId, 'original');

    expect(await competingMicrosoft.renewCacheLease('owner', accountId, 'replacement', Date.now() + 30_000)).to.equal(true);
    expect(await microsoft.saveAuthorizedAccount(account(), 'reconnected cache', 0)).to.equal(true);
    expect(await competingMicrosoft.persistCache('owner', accountId, replacement!, 'pre-reconnect cache', [])).to.equal(false);
    const current = await competingMicrosoft.acquireCacheLease('owner', accountId, 'current', Date.now() + 30_000);

    expect(await microsoft.setPolicy('owner', accountId, ['calendar.read'], 1)).to.equal(true);
    expect(await competingMicrosoft.persistCache('owner', accountId, current!, 'pre-policy cache', [])).to.equal(false);
  });

  it('compare-and-sets Microsoft preferred calendars independently of foreign owners and stale policies', async () => {
    const selections = await Promise.all([
      microsoft.setPreferredCalendar('owner', accountId, 'calendar-one', 0),
      competingMicrosoft.setPreferredCalendar('owner', accountId, 'calendar-two', 0),
    ]);

    expect(selections.filter(Boolean)).to.have.length(1);

    expect(await competingMicrosoft.setPreferredCalendar('other', accountId, 'foreign-calendar', 1)).to.equal(false);
    expect(await competingMicrosoft.setPreferredCalendar('owner', accountId, 'stale-calendar', 0)).to.equal(false);
    const selected = await microsoft.getAccount('owner', accountId);

    expect(['calendar-one', 'calendar-two']).to.include(selected?.preferredCalendarId);
    expect(selected?.version).to.equal(1);
  });

  it('cascades deleted-owner records through new tables while retaining another owner', async () => {
    await competingMicrosoft.saveAuthorizedAccount(account('other'), 'other owner cache');
    await operations.claim(identity);
    await competingOperations.claim({ ...identity, userId: 'other' });
    await operations.setPreferredCalendar('owner', 'google', 'google-account', 'owner-calendar');
    await competingOperations.setPreferredCalendar('other', 'microsoft', accountId, 'other-calendar');
    await microsoft.setDefault('owner', 'calendar', accountId);
    await microsoft.createTransaction({ userId: 'owner', txnId: 'new-ms-oauth', status: 'pending', expiresAt: Date.now() + 60_000 });
    await microsoft.createDownload({
      id: 'new-ms-download',
      userId: 'owner',
      providerAccountId: accountId,
      service: 'outlook',
      resource: { messageId: 'message', attachmentId: 'part' },
      name: 'fixture.txt',
      mimeType: 'text/plain',
      size: 1,
      sha256: 'fixture-hash',
      expiresAt: Date.now() + 60_000
    });

    expect(await competingMicrosoft.getDownload('other', 'new-ms-download')).to.be.undefined;
    expect(await competingMicrosoft.getTransaction('other', 'new-ms-oauth')).to.be.undefined;
    await first('users').where({ id: 'owner' }).delete();

    expect(await operations.preferredCalendar('owner', 'google', 'google-account')).to.be.undefined;
    expect(await first('integration_external_operations').where({ userId: 'owner' })).to.have.length(0);
    expect(await microsoft.listAccounts('owner')).to.deep.equal([]);
    expect(await microsoft.defaults('owner')).to.deep.equal({});
    expect(await microsoft.getDownload('owner', 'new-ms-download')).to.be.undefined;
    expect(await microsoft.getTransaction('owner', 'new-ms-oauth')).to.be.undefined;
    expect(await competingMicrosoft.getAccount('other', accountId)).to.have.property('username', 'other@example.com');
    expect(await competingOperations.preferredCalendar('other', 'microsoft', accountId)).to.equal('other-calendar');
    expect(await second('integration_external_operations').where({ userId: 'other' })).to.have.length(1);
  });
});

async function googleSnapshot(knex: Knex): Promise<unknown[]> {
  return Promise.all([
    'google_integration_accounts',
    'google_integration_defaults',
    'google_oauth_transactions',
    'google_integration_downloads',
    'google_send_operations'
  ]
    .map(table => knex(table).select('*')));
}

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
    ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' } : undefined;

  return createKnex({
    client: 'pg',
    connection: connectionString ? { connectionString, ssl } : {
      host: process.env.POSTGRES_DATABASE_HOST ?? 'localhost',
      port: Number(process.env.POSTGRES_PORT ?? 5432),
      database: process.env.POSTGRES_DATABASE_NAME ?? 'gaia',
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      ssl,
    },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 }
  });
}
