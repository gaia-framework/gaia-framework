import { randomUUID } from 'node:crypto';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexGoogleIntegrationRepository } from '../../../src/modules/integrations/infrastructure/persistence/repositories/KnexGoogleIntegrationRepository.js';
import { up, down } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261023000100_create_google_integrations.js';
import { up as widenOperationKey, down as restoreOperationKey } from '../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/google_integrations/20261025000100_align_google_send_operation_key_length.js';

const describePostgres = process.env.GAIA_RUN_POSTGRES_GOOGLE_INTEGRATION_TESTS === 'true' ? describe : describe.skip;

describePostgres('Google Workspace PostgreSQL persistence', function() {
  this.timeout(30_000);
  let admin: Knex;
  let first: Knex;
  let second: Knex;
  let schemaName: string;
  let owner: KnexGoogleIntegrationRepository;
  let concurrent: KnexGoogleIntegrationRepository;

  beforeEach(async () => {
    schemaName = `google_workspace_${randomUUID().replaceAll('-', '')}`;
    admin = createPostgresClient();

    await admin.raw('CREATE SCHEMA ??', [schemaName]);

    first = createPostgresClient(schemaName);
    second = createPostgresClient(schemaName);

    await first.schema.createTable('users', table => table.string('id').primary());
    await first('users').insert([{ id: 'owner' }, { id: 'other' }]);
    await up(first);
    await widenOperationKey(first);

    owner = new KnexGoogleIntegrationRepository(first);
    concurrent = new KnexGoogleIntegrationRepository(second);
  });

  afterEach(async () => {
    await first?.destroy();
    await second?.destroy();

    if (admin && schemaName) await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);

    await admin?.destroy();
  });

  it('runs reversible migrations and preserves independent defaults under competing inserts', async () => {
    await owner.saveAccount('owner', 'one', ['gmail.read']);
    await owner.saveAccount('owner', 'two', ['gmail.read', 'drive.read']);
    await Promise.all([
      owner.setDefault('owner', 'gmail', 'one', true),
      concurrent.setDefault('owner', 'gmail', 'two', true),
    ]);
    await owner.setDefault('owner', 'drive', 'two');
    const defaults = await owner.defaults('owner');

    expect(['one', 'two']).to.include(defaults.gmail);
    expect(defaults.drive).to.equal('two');

    expect(await owner.getAccount('other', 'one')).to.be.undefined;
    await down(first);

    expect(await first.schema.hasTable('google_send_operations')).to.equal(false);
    await up(first);

    expect(await first.schema.hasTable('google_send_operations')).to.equal(true);
  });

  it('allows one policy compare-and-swap winner and cannot resurrect a removed reconnect target', async () => {
    await owner.saveAccount('owner', 'one', ['gmail.read']);
    const outcomes = await Promise.all([
      owner.saveAccount('owner', 'one', ['gmail.send'], 0),
      concurrent.saveAccount('owner', 'one', ['drive.read'], 0),
    ]);

    expect(outcomes.filter(Boolean)).to.have.length(1);

    expect((await owner.getAccount('owner', 'one'))?.version).to.equal(1);
    await owner.removeAccount('owner', 'one');

    expect(await concurrent.saveAccount('owner', 'one', ['gmail.send'], 1)).to.equal(false);
  });

  it('accepts the full application operation-key limit and recovers the saved receipt', async () => {
    const operationKey = 'k'.repeat(256);

    expect(await owner.claimSend('owner', operationKey, 'digest')).to.include({ claimed: true });
    await owner.finishSend('owner', operationKey, 'sent', { id: 'synthetic-message', providerAccountId: 'one' });

    expect(await concurrent.getSend('owner', operationKey)).to.deep.equal({
      digest: 'digest', status: 'sent', result: { id: 'synthetic-message', providerAccountId: 'one' },
    });
    expect(await concurrent.getSend('other', operationKey)).to.be.undefined;
    expect(await concurrent.claimSend('owner', operationKey, 'digest')).to.include({ claimed: false, status: 'sent' });
  });

  it('widens an existing operation column without losing its receipts or uniqueness', async () => {
    await restoreOperationKey(first);
    await owner.claimSend('owner', 'existing', 'digest');
    await owner.finishSend('owner', 'existing', 'sent', { id: 'retained' });

    expect(Number((await first('google_send_operations').columnInfo()).operationKey.maxLength)).to.equal(255);

    await widenOperationKey(first);

    expect(Number((await first('google_send_operations').columnInfo()).operationKey.maxLength)).to.equal(256);
    expect(await concurrent.getSend('owner', 'existing')).to.deep.equal({ digest: 'digest', status: 'sent', result: { id: 'retained' } });
    expect(await concurrent.claimSend('owner', 'existing', 'digest')).to.include({ claimed: false, status: 'sent' });
    expect(await owner.claimSend('owner', 'k'.repeat(256), 'digest')).to.include({ claimed: true });
  });

  it('refuses a rollback that would truncate a retained operation key', async () => {
    const operationKey = 'k'.repeat(256);

    await owner.claimSend('owner', operationKey, 'digest');

    let failure: unknown;

    try {
      await restoreOperationKey(first);
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(Error).and.have.property(
      'message',
      'Cannot narrow Gmail operation keys while 256-character keys exist.'
    );

    expect(await owner.getSend('owner', operationKey)).to.include({ digest: 'digest', status: 'sending' });
    expect(Number((await first('google_send_operations').columnInfo()).operationKey.maxLength)).to.equal(256);
  });

  it('waits for a disconnect policy lock and refuses to recreate its removed default', async () => {
    await owner.saveAccount('owner', 'one', ['gmail.read']);
    await owner.setDefault('owner', 'gmail', 'one');
    const blocker = await first.transaction();

    try {
      await new KnexGoogleIntegrationRepository(blocker).beginDisconnect('owner', 'one', 0);

      let settled = false;
      const selection = concurrent.setDefault('owner', 'gmail', 'one').then(
        () => ({ code: undefined }),
        (error: unknown) => ({ code: error instanceof Error && 'code' in error ? error.code : undefined }),
      ).finally(() => { settled = true; });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(settled).to.equal(false);

      await blocker.commit();

      expect(await selection).to.deep.equal({ code: 'google_capability_disabled' });
      expect(await owner.defaults('owner')).to.deep.equal({});
      expect(await owner.getAccount('owner', 'one')).to.include({ version: 1, revocationPending: true });
    } finally {
      if (!blocker.isCompleted()) await blocker.rollback();
    }
  });

  it('keeps the default policy locked until insertion commits so a waiting disconnect removes it', async () => {
    await owner.saveAccount('owner', 'one', ['gmail.read']);
    const blocker = await first.transaction();

    try {
      await new KnexGoogleIntegrationRepository(blocker).setDefault('owner', 'gmail', 'one', true);

      let settled = false;
      const disconnect = concurrent.beginDisconnect('owner', 'one', 0).finally(() => { settled = true; });

      await new Promise(resolve => setTimeout(resolve, 100));

      expect(settled).to.equal(false);

      await blocker.commit();

      expect(await disconnect).to.equal(true);
      expect(await owner.defaults('owner')).to.deep.equal({});
      expect(await owner.getAccount('owner', 'one')).to.include({ version: 1, revocationPending: true });
    } finally {
      if (!blocker.isCompleted()) await blocker.rollback();
    }
  });

  it('gives one durable send claimant across connections and never overwrites its confirmed outcome', async () => {
    const outcomes = await Promise.all([
      owner.claimSend('owner', 'run:call', 'digest'),
      concurrent.claimSend('owner', 'run:call', 'digest'),
    ]);

    expect(outcomes.filter(result => result.claimed)).to.have.length(1);

    await owner.finishSend('owner', 'run:call', 'sent', { id: 'synthetic-message' });
    await concurrent.finishSend('owner', 'run:call', 'unknown');

    expect(await concurrent.claimSend('owner', 'run:call', 'changed')).to.include({ claimed: false, digest: 'digest', status: 'sent' });
    expect(await concurrent.claimSend('other', 'run:call', 'digest')).to.include({ claimed: true });
  });

  it('atomically suspends authority and cascades owner data without exposing foreign downloads', async () => {
    await owner.saveAccount('owner', 'one', ['drive.read']);
    await owner.setDefault('owner', 'drive', 'one');
    await owner.createDownload({
      id: 'download', userId: 'owner', providerAccountId: 'one', service: 'drive', resource: { fileId: 'file' },
      name: 'synthetic.txt', mimeType: 'text/plain', size: 3, sha256: 'fixture', expiresAt: Date.now() + 60_000
    });

    expect(await concurrent.getDownload('other', 'download')).to.be.undefined;
    expect(await owner.beginDisconnect('owner', 'one', 0)).to.equal(true);
    expect((await concurrent.getAccount('owner', 'one'))?.revocationPending).to.equal(true);
    expect(await concurrent.defaults('owner')).to.deep.equal({});
    expect(await concurrent.getDownload('owner', 'download')).to.be.undefined;
    await owner.claimSend('owner', 'run:call', 'digest');
    await owner.createTransaction({ txnId: 'transaction', userId: 'owner', status: 'pending', expiresAt: Date.now() + 60_000 });
    await first('users').where({ id: 'owner' }).delete();

    expect(await concurrent.listAccounts('owner')).to.deep.equal([]);
    expect(await first('google_send_operations').where({ userId: 'owner' })).to.have.length(0);
    expect(await concurrent.getTransaction('owner', 'transaction')).to.be.undefined;
  });
});

function createPostgresClient(searchPath?: string): Knex {
  const connectionString = process.env.POSTGRES_INTEGRATION_DATABASE_URL;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === 'true'
    ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== 'false' }
    : undefined;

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
    pool: { min: 0, max: 2 },
  });
}
