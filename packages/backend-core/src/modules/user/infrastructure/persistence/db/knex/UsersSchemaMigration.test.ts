import { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import * as chai from 'chai';
import createKnex, { type Knex } from 'knex';
import { up as createUsers, down as dropUsers } from './migrations/users/20250623001214_create_users_table.js';

chai.use(chaiAsPromised);

describe('users schema migration', () => {
  let database: Knex;

  beforeEach(async () => {
    database = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await createUsers(database);
  });

  afterEach(async () => database.destroy());

  it('creates authentication session authority with a nonnegative zero default', async () => {
    await database('users').insert({
      id: 'existing-user',
      status: 'active',
      role: 'user',
      type: 'user',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    expect((await database('users').where({ id: 'existing-user' }).first()).authSessionVersion).to.equal(0);
    await expect(database('users').where({ id: 'existing-user' }).update({ authSessionVersion: -1 }))
      .to.be.rejected;
  });

  it('rolls back the complete users table', async () => {
    expect(await database.schema.hasColumn('users', 'authSessionVersion')).to.equal(true);
    await dropUsers(database);
    expect(await database.schema.hasTable('users')).to.equal(false);
  });
});
