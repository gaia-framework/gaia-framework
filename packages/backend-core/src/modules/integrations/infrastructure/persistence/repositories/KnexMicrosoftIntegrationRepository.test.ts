import { expect } from 'chai';
import sinon from 'sinon';
import createKnex, { type Knex } from 'knex';
import { ConfigService } from '@gaia-framework/config';
import { KnexMicrosoftIntegrationRepository } from './KnexMicrosoftIntegrationRepository.js';
import {
  up,
  down,
} from '../db/knex/migrations/microsoft_integrations/20261023000400_create_microsoft_integrations.js';
import type { MicrosoftAccount } from '../../../domain/models/MicrosoftIntegration.js';

describe('KnexMicrosoftIntegrationRepository', () => {
  let db: Knex;
  let repository: KnexMicrosoftIntegrationRepository;
  const sandbox = sinon.createSandbox();
  const record: Omit<MicrosoftAccount, 'version' | 'cacheVersion'> = {
    userId: 'owner',
    providerAccountId: 'tenant:local',
    tenantId: 'tenant',
    localAccountId: 'local',
    homeAccountId: 'home.tenant',
    username: 'person@example.com',
    accountKind: 'organization',
    enabledCapabilities: ['outlook.read', 'onedrive.read'],
    grantedScopes: ['Mail.Read', 'Files.Read'],
    reconnectRequired: false,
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
    await up(db);

    const config = sandbox.createStubInstance(ConfigService);
    config.getString.withArgs('integrations.oauthTokenEncryptionKey').returns('ab'.repeat(32));
    repository = new KnexMicrosoftIntegrationRepository(db, config);

    await repository.saveAuthorizedAccount(record, 'secret serialized refresh/cache');
  });
  afterEach(async () => {
    sandbox.restore();

    await db.destroy();
  });

  it('encrypts the entire serialized cache in typed storage and excludes it from account results', async () => {
    const row = await db('microsoft_integration_accounts').first();

    expect(JSON.stringify(row)).not.to.include('secret serialized');
    expect(JSON.parse(row.encryptedCache)).to.have.keys('iv', 'content', 'tag');

    expect(await repository.getAccount('owner', record.providerAccountId)).not.to.have.property(
      'encryptedCache',
    );
    expect(await repository.getAccount('other', record.providerAccountId)).to.be.undefined;
    const lease = await repository.acquireCacheLease(
      'owner',
      record.providerAccountId,
      'writer',
      Date.now() + 30_000,
    );

    expect(lease?.serializedCache).to.equal('secret serialized refresh/cache');
  });
  it('grants one competing cache writer and protects persisted versions', async () => {
    const leases = await Promise.all(
      ['a', 'b'].map((owner) =>
        repository.acquireCacheLease('owner', record.providerAccountId, owner, Date.now() + 30_000),
      ),
    );

    expect(leases.filter(Boolean)).to.have.length(1);
    const lease = leases.find((value) => value)!;

    expect(
      await repository.persistCache('owner', record.providerAccountId, lease, 'new cache', [
        'Mail.Read',
      ]),
    ).to.equal(true);
    expect(
      await repository.persistCache('owner', record.providerAccountId, lease, 'stale cache', [
        'Mail.Send',
      ]),
    ).to.equal(false);
    expect(
      await repository.persistCache('other', record.providerAccountId, lease, 'cross owner', []),
    ).to.equal(false);
  });
  it('renews only live owned leases and prevents an expired writer from overwriting its successor', async () => {
    const lease = await repository.acquireCacheLease(
      'owner',
      record.providerAccountId,
      'a',
      Date.now() + 30_000,
    );

    expect(
      await repository.renewCacheLease('owner', record.providerAccountId, 'b', Date.now() + 30_000),
    ).to.equal(false);
    expect(
      await repository.renewCacheLease('owner', record.providerAccountId, 'a', Date.now() + 30_000),
    ).to.equal(true);
    await db('microsoft_integration_accounts').update({ cacheLeaseExpiresAt: Date.now() - 1 });

    expect(
      await repository.renewCacheLease('owner', record.providerAccountId, 'a', Date.now() + 30_000),
    ).to.equal(false);
    expect(
      await repository.acquireCacheLease(
        'owner',
        record.providerAccountId,
        'b',
        Date.now() + 30_000,
      ),
    ).to.not.be.undefined;
    expect(
      await repository.persistCache('owner', record.providerAccountId, lease!, 'expired cache', []),
    ).to.equal(false);
  });
  it('invalidates cache authority on reconnect and capability changes and never resurrects deletion', async () => {
    const lease = await repository.acquireCacheLease(
      'owner',
      record.providerAccountId,
      'a',
      Date.now() + 30_000,
    );

    expect(await repository.saveAuthorizedAccount(record, 'reconnected cache', 0)).to.equal(true);
    expect(
      await repository.persistCache('owner', record.providerAccountId, lease!, 'old refresh', []),
    ).to.equal(false);
    expect(
      await repository.setPolicy('owner', record.providerAccountId, ['onedrive.read'], 1),
    ).to.equal(true);
    expect(
      await repository.setPolicy('owner', record.providerAccountId, ['outlook.send'], 1),
    ).to.equal(false);
    await repository.removeAccount('owner', record.providerAccountId);

    expect(await repository.saveAuthorizedAccount(record, 'resurrection', 2)).to.equal(false);
  });
  it('keeps service defaults independent and clears references on local disconnect', async () => {
    await repository.setDefault('owner', 'outlook', record.providerAccountId);
    await repository.setDefault('owner', 'onedrive', record.providerAccountId);
    await repository.createDownload({
      id: 'download',
      userId: 'owner',
      providerAccountId: record.providerAccountId,
      service: 'onedrive',
      resource: { itemId: 'item' },
      name: 'file',
      mimeType: 'text/plain',
      size: 1,
      sha256: 'hash',
      expiresAt: Date.now() + 30_000,
    });

    expect(await repository.defaults('owner')).to.deep.equal({
      outlook: record.providerAccountId,
      onedrive: record.providerAccountId,
    });
    expect(await repository.getDownload('other', 'download')).to.be.undefined;
    await repository.setPolicy('owner', record.providerAccountId, ['onedrive.read'], 0);

    expect(await repository.defaults('owner')).to.deep.equal({
      onedrive: record.providerAccountId,
    });
    await repository.removeAccount('owner', record.providerAccountId);

    expect(await repository.defaults('owner')).to.deep.equal({});
    expect(await repository.getDownload('owner', 'download')).to.be.undefined;
  });
  it('scopes transactions, expires pending authorizations and supports an additive rollback', async () => {
    await repository.createTransaction({
      txnId: 'transaction',
      userId: 'owner',
      status: 'pending',
      expiresAt: Date.now() - 1,
    });

    expect(await repository.getTransaction('other', 'transaction')).to.be.undefined;
    expect(await repository.getTransaction('owner', 'transaction')).to.include({
      status: 'failed',
      error: 'expired',
    });
    await down(db);

    expect(await db.schema.hasTable('users')).to.equal(true);
  });
});
