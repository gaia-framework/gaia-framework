import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexUserIdentityDao } from './KnexUserIdentityDao.js';

describe('Admin provider summary persistence', () => {
  let db: Knex;
  beforeEach(async () => {
    db = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('user_identities', table => {
      table.string('userId'); table.string('provider'); table.string('providerUserId'); table.string('passwordHash'); table.string('email');
    });
  });
  afterEach(async () => { await db.destroy(); });
  it('selects distinct user/provider pairs without loading identity IDs, email or password material', async () => {
    await db('user_identities').insert([
      { userId: 'one', provider: 'google', providerUserId: 'private-provider-id', passwordHash: 'private-hash', email: 'private@example.test' },
      { userId: 'one', provider: 'google', providerUserId: 'second-private-id' },
      { userId: 'one', provider: 'email' }, { userId: 'two', provider: 'apple' },
    ]);
    const dao = new KnexUserIdentityDao(db, { email: true, msentra: true, apple: true, google: true, passkey: { enabled: true, allowedAaguids: null } });
    const summaries = await dao.getUserProviderSummaries();
    expect(summaries).to.have.deep.members([{ userId: 'one', provider: 'google' }, { userId: 'one', provider: 'email' }, { userId: 'two', provider: 'apple' }]);
    expect(JSON.stringify(summaries)).not.to.match(/private|password|providerUserId/);
  });
});
