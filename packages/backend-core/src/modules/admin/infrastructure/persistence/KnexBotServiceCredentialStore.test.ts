import * as chai from 'chai';
import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import createKnex, { type Knex } from 'knex';
import { BotServiceCredentialUnitOfWork } from '../../application/services/BotServiceCredentialUnitOfWork.js';
import { up as createUsers } from '../../../user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js';
import { up as addUserVersion } from '../../../user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js';
import { up as createApiKeys } from '../../../auth/infrastructure/persistence/db/knex/migrations/api_keys/20250623004803_create_api_keys_table.js';
import type { User } from '../../../user/domain/models/User.js';
import type { ApiKey } from '../../../auth/domain/models/ApiKey.js';
import { KnexDatabaseUnitOfWork } from '../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';
import { KnexBotServiceUserStore } from '../../../user/infrastructure/persistence/BotServiceUserStore.js';
import { KnexBotServiceApiKeyStore } from '../../../auth/infrastructure/persistence/BotServiceApiKeyStore.js';

chai.use(chaiAsPromised);

describe('BotServiceCredentialUnitOfWork', () => {
  let database: Knex;
  let store: BotServiceCredentialUnitOfWork;

  beforeEach(async () => {
    database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await createUsers(database);
    await addUserVersion(database);
    await createApiKeys(database);
    store = new BotServiceCredentialUnitOfWork(
      new KnexDatabaseUnitOfWork(database),
      new KnexBotServiceUserStore(),
      new KnexBotServiceApiKeyStore(),
    );
  });

  afterEach(async () => database.destroy());

  it('creates a bot service and key atomically', async () => {
    const { user, key } = createRecords();

    await store.provision(user, key);

    expect(await database('users').where({ id: user.id }).first('servicePurpose')).to.deep.include({ servicePurpose: 'bot' });
    expect(await database('api_keys').where({ id: key.id }).first('authorizationMode')).to.deep.include({ authorizationMode: 'scoped' });
  });

  it('rolls back the service when its key cannot be inserted', async () => {
    const first = createRecords();
    await store.provision(first.user, first.key);
    const second = createRecords('bot-2', first.key.id);

    await expect(store.provision(second.user, second.key)).to.be.rejected;

    expect(await database('users').where({ id: second.user.id }).first()).to.be.undefined;
  });

  it('rolls back the service when the prepared key lacks the fixed bot preset', async () => {
    const { user, key } = createRecords();
    key.capabilities = ['bot:exchange-external-user'];

    await expect(store.provision(user, key)).to.be.rejectedWith('Invalid bot service credential');

    expect(await database('users').where({ id: user.id }).first()).to.be.undefined;
    expect(await database('api_keys').where({ id: key.id }).first()).to.be.undefined;
  });

  it('inserts the replacement and revokes the old key in one transaction', async () => {
    const { user, key } = createRecords();
    await store.provision(user, key);
    const replacement = createRecords(user.id, 'key-2').key;

    await store.rotate(user.id, key.id, replacement);

    expect((await database('api_keys').where({ id: key.id }).first()).revokedAt).not.to.be.null;
    expect(await database('api_keys').where({ id: replacement.id }).first()).not.to.be.undefined;
  });

  it('replaces an obsolete scoped Bot Service key with the current preset', async () => {
    const { user, key } = createRecords();
    await store.provision(user, key);
    await database('api_keys').where({ id: key.id }).update({
      capabilities: JSON.stringify([
        'bot:exchange-external-user',
        'bot:create-link-token',
        'bot:create-unlink-token',
      ]),
    });
    const replacement = createRecords(user.id, 'key-2').key;

    await store.rotate(user.id, key.id, replacement);

    expect((await database('api_keys').where({ id: key.id }).first()).revokedAt).not.to.be.null;
    expect(JSON.parse((await database('api_keys').where({ id: replacement.id }).first()).capabilities)).to.have.members([
      'bot:create-link-token',
      'bot:create-unlink-token',
      'bot:exchange-external-user',
      'bot:receive-deliveries',
    ]);
  });

  it('deletes a bot service and every credential in one transaction', async () => {
    const { user, key } = createRecords();
    await store.provision(user, key);

    expect(await store.deleteService(user.id)).to.equal(true);
    expect(await database('users').where({ id: user.id }).first()).to.be.undefined;
    expect(await database('api_keys').where({ userId: user.id }).first()).to.be.undefined;
  });

  function createRecords(userId = 'bot-1', keyId = 'key-1'): { user: User; key: ApiKey } {
    const now = new Date();
    return {
      user: {
        id: userId, name: 'Bot', type: 'service', servicePurpose: 'bot', status: 'active', role: 'user',
        createdBy: 'admin', createdAt: now, updatedAt: now, stateVersion: 0,
      },
      key: {
        id: keyId, userId, name: 'Bot key', hashedSecret: 'hash', createdBy: 'admin', createdAt: now,
        authorizationMode: 'scoped', capabilities: [
          'bot:create-link-token', 'bot:create-unlink-token', 'bot:exchange-external-user',
          'bot:receive-deliveries',
        ],
      },
    };
  }
});
