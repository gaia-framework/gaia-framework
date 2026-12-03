import { expect } from 'chai';
import knex, { type Knex } from 'knex';
import { KnexUserPreferencesDao } from './KnexUserPreferencesDao.js';

describe('KnexUserPreferencesDao custom instructions', () => {
  let database: Knex;
  let dao: KnexUserPreferencesDao;

  beforeEach(async () => {
    database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database.schema.createTable('users', (table) => {
      table.string('id').primary();
    });
    await database.schema.createTable('instructions', (table) => {
      table.string('id').primary();
      table.string('userId').notNullable().references('id').inTable('users').onDelete('CASCADE');
      table.text('content').notNullable();
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await database.schema.createTable('user_preferences', (table) => {
      table.string('userId').primary().references('id').inTable('users').onDelete('CASCADE');
      table.text('preferences').notNullable();
      table.string('customInstructionsId').nullable().references('id').inTable('instructions').onDelete('SET NULL');
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await database('users').insert({ id: 'user-1' });
    await database('user_preferences').insert({
      userId: 'user-1',
      preferences: JSON.stringify({ theme: 'dark' }),
      customInstructionsId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    dao = new KnexUserPreferencesDao(database);
  });

  afterEach(async () => database.destroy());

  it('updates one owned row in place and preserves unrelated preferences', async () => {
    await dao.replaceCustomInstructions('user-1', '  First value  ');
    const initial = await database('user_preferences').where({ userId: 'user-1' }).first();

    const result = await dao.replaceCustomInstructions('user-1', 'Second value');
    const authoritative = await database('user_preferences').where({ userId: 'user-1' }).first();

    expect(result.instructions).to.equal('Second value');
    expect(authoritative.customInstructionsId).to.equal(initial.customInstructionsId);
    expect(JSON.parse(authoritative.preferences)).to.deep.equal({ theme: 'dark' });
    expect(await database('instructions').count<{ count: number }[]>({ count: '*' })).to.deep.equal([{ count: 1 }]);
  });

  it('clears the reference and removes the orphaned owned instruction', async () => {
    await dao.replaceCustomInstructions('user-1', 'Temporary value');

    expect(await dao.replaceCustomInstructions('user-1', '   ')).to.deep.equal({
      instructions: null,
      updatedAt: null,
    });
    const preferences = await database('user_preferences').where({ userId: 'user-1' }).first();
    expect(preferences.customInstructionsId).to.be.null;
    expect(await database('instructions').count<{ count: number }[]>({ count: '*' })).to.deep.equal([{ count: 0 }]);
  });
});
