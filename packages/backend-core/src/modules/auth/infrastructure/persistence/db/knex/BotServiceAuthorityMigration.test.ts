import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from '../../../../../user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserVersion, down as dropUserVersion } from '../../../../../user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createApiKeys, down as dropApiKeys } from './migrations/api_keys/20250623004803_create_api_keys_table.js';

describe('bot service authority fresh schema', () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await createUsers(database);
    await addUserVersion(database);
    await createApiKeys(database);
  });

  afterEach(async () => database.destroy());

  it('creates service purpose in the initial users schema without granting bot authority', async () => {
    await database('users').insert({
      id: 'service-1',
      type: 'service',
      servicePurpose: 'general',
      status: 'active',
    });

    const persisted = await database('users').where({ id: 'service-1' }).first();
    expect(persisted.servicePurpose).to.equal('general');
  });

  it('stores scoped capabilities and defaults legacy keys to full authority', async () => {
    const now = new Date();
    await database('api_keys').insert({
      id: 'legacy', userId: 'service-1', name: 'legacy', hashedSecret: 'hash', createdBy: 'owner',
      createdAt: now, updatedAt: now,
    });
    const legacy = await database('api_keys').where({ id: 'legacy' }).first();
    expect(legacy.authorizationMode).to.equal('full');
    expect(JSON.parse(legacy.capabilities)).to.deep.equal([]);

    await database('api_keys').insert({
      id: 'bot', userId: 'bot-1', name: 'bot', hashedSecret: 'hash', createdBy: 'owner',
      authorizationMode: 'scoped', capabilities: JSON.stringify(['bot:exchange-external-user']),
      createdAt: now, updatedAt: now,
    });
    expect(JSON.parse((await database('api_keys').where({ id: 'bot' }).first()).capabilities))
      .to.deep.equal(['bot:exchange-external-user']);

    const indexes: Array<{ name: string }> = await database.raw("PRAGMA index_list('api_keys')");
    expect(indexes.map(index => index.name)).to.include('api_keys_authorizationMode_revokedAt_idx');
  });

  it('rolls back the fresh API-key and users schema', async () => {
    expect(await database.schema.hasColumn('users', 'servicePurpose')).to.equal(true);
    await dropApiKeys(database);
    expect(await database.schema.hasTable('api_keys')).to.equal(false);
    await dropUserVersion(database);
    await dropUsers(database);
    expect(await database.schema.hasTable('users')).to.equal(false);
  });

});
