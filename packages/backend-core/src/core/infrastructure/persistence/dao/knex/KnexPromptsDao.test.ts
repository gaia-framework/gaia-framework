import { expect } from 'chai';
import knex, { type Knex } from 'knex';
import { KnexPromptsDao } from './KnexPromptsDao.js';

describe('KnexPromptsDao', () => {
  let database: Knex;
  let dao: KnexPromptsDao;

  beforeEach(async () => {
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('prompts', (table) => {
      table.uuid('id').primary();
      table.string('name').notNullable();
      table.text('description').nullable();
      table.json('content').notNullable();
      table.string('userId').notNullable();
      table.timestamp('createdAt').notNullable().defaultTo(database.fn.now());
      table.timestamp('updatedAt').notNullable().defaultTo(database.fn.now());
    });
    dao = new KnexPromptsDao(database);
  });

  afterEach(async () => database.destroy());

  it('generates IDs, hydrates content, and isolates reads by owner', async () => {
    const userOnePrompt = await dao.create({
      name: 'User one',
      description: 'Private prompt',
      content: [{ type: 'text', text: 'Hello' }],
      userId: 'user-1',
    });
    await dao.create({
      name: 'User two',
      content: [{ type: 'text', text: 'Private' }],
      userId: 'user-2',
    });

    expect(userOnePrompt.id).to.be.a('string').and.not.be.empty;
    expect(userOnePrompt.content).to.deep.equal([{ type: 'text', text: 'Hello' }]);
    expect(await dao.getByIdForUser(userOnePrompt.id, 'user-2')).to.be.undefined;
    expect((await dao.getByUser('user-1')).map((prompt) => prompt.id))
      .to.deep.equal([userOnePrompt.id]);
  });

  it('prevents cross-user updates and deletes', async () => {
    const prompt = await dao.create({
      name: 'Owned',
      content: [{ type: 'text', text: 'Original' }],
      userId: 'user-1',
    });

    expect(await dao.updateForUser(prompt.id, 'user-2', { name: 'Stolen' })).to.be.null;
    expect(await dao.deleteForUser(prompt.id, 'user-2')).to.equal(false);
    expect((await dao.getByIdForUser(prompt.id, 'user-1'))?.name).to.equal('Owned');

    const updated = await dao.updateForUser(prompt.id, 'user-1', {
      content: [{ type: 'text', text: 'Updated' }],
    });
    expect(updated?.content).to.deep.equal([{ type: 'text', text: 'Updated' }]);
    expect(await dao.deleteForUser(prompt.id, 'user-1')).to.equal(true);
  });
});
