import { expect } from 'chai';
import knex, { type Knex } from 'knex';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { decodeAssistantTools, KnexAssistantDao } from './KnexAssistantDao.js';
import { ToolReferenceSchema } from '../../../api/v1/requests/chat/ToolReferenceSchema.js';

describe('KnexAssistantDao', () => {
  let database: Knex;
  let dao: KnexAssistantDao;

  beforeEach(async () => {
    database = knex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await database.schema.createTable('instructions', (table) => {
      table.uuid('id').primary();
      table.string('userId').notNullable();
      table.text('content').notNullable();
      table.timestamp('createdAt').notNullable();
      table.timestamp('updatedAt').notNullable();
    });
    await database.schema.createTable('assistants', (table) => {
      table.uuid('id').primary();
      table.string('name').notNullable();
      table.text('description').notNullable();
      table.string('model').notNullable();
      table.timestamp('createdAt').notNullable();
      table.string('externalId').nullable();
      table.string('createdBy').notNullable();
      table.uuid('instructionsId').nullable();
      table.json('tools').nullable();
      table.json('delegation').nullable();
      table.string('voiceDelegationMode').nullable();
    });
    dao = new KnexAssistantDao(createLoggerStub(), database);
  });

  afterEach(async () => database.destroy());

  it('round-trips enabled and explicitly disabled delegation through owner-scoped Assistant persistence', async () => {
    const assistant = { id: 'delegating', name: 'Helper', description: '', model: 'model', instructions: 'Help.',
      createdAt: new Date().toISOString(), createdBy: 'owner', delegation: { enabled: true } };
    await dao.saveAssistant(assistant);
    expect((await dao.getAssistantForUser('delegating', 'owner'))?.delegation).to.deep.equal({ enabled: true });
    expect((await dao.listAssistantsForUser('owner'))[0].delegation).to.deep.equal({ enabled: true });
    await dao.saveAssistant({ ...assistant, delegation: { enabled: false } });
    expect((await dao.getAssistantForUser('delegating', 'owner'))?.delegation).to.deep.equal({ enabled: false });
    expect(await dao.getAssistantForUser('delegating', 'other')).to.be.null;
  });

  for (const name of ['', '   ']) {
    it('rejects blank tool policy before writing an assistant', async () => {
      expect(ToolReferenceSchema.safeParse({ name }).success).to.equal(false);
      let rejected = false;
      try {
        await dao.saveAssistant({ id: 'invalid', name: 'Fixture', description: 'Fixture', model: 'model',
          instructions: 'Help.', createdAt: new Date().toISOString(), createdBy: 'owner', tools: [{ name }] });
      } catch { rejected = true; }
      expect(rejected).to.equal(true);
      expect(await database('assistants').select('*')).to.deep.equal([]);
      expect(await database('instructions').select('*')).to.deep.equal([]);
    });
  }

  for (const tools of [[], [{ name: 'imageEditing' }], [{ name: 'imageGeneration' }, { name: 'imageEditing' }]]) {
    it(`round-trips ${tools.length} assistant tools as arrays through SQLite owner-scoped reads and listings`, async () => {
      await dao.saveAssistant({ id: 'assistant-tools', name: 'Image assistant', description: 'Fixture',
        model: 'model', instructions: 'Help with images.', createdAt: new Date().toISOString(), createdBy: 'user-1', tools });
      expect((await dao.getAssistantForUser('assistant-tools', 'user-1'))?.tools).to.deep.equal(tools);
      expect((await dao.listAssistantsForUser('user-1'))[0].tools).to.deep.equal(tools);
      expect(await dao.getAssistantForUser('assistant-tools', 'other-owner')).to.be.null;
    });
  }

  it('also decodes native PostgreSQL JSON arrays and fails closed on malformed tool policy', () => {
    expect(decodeAssistantTools([{ name: 'imageEditing' }])).to.deep.equal([{ name: 'imageEditing' }]);
    for (const value of [null, undefined, 'null']) expect(decodeAssistantTools(value)).to.be.null;
    expect(() => decodeAssistantTools('{')).to.throw(SyntaxError);
    for (const value of ['{}', '["imageEditing"]', [{ name: '' }]]) {
      expect(() => decodeAssistantTools(value)).to.throw(Error, 'Invalid stored Assistant tool configuration');
    }
  });

  it('persists normalized instructions and enforces owner-scoped reads', async () => {
    await dao.saveAssistant({
      id: 'assistant-1',
      name: 'Reviewer',
      description: 'Reviews code',
      model: 'model',
      instructions: '  Review precisely.  ',
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    expect((await dao.getAssistantForUser('assistant-1', 'user-1'))?.instructions)
      .to.equal('Review precisely.');
    expect(await dao.getAssistantForUser('assistant-1', 'user-2')).to.be.null;
    expect(await dao.listAssistantsForUser('user-2')).to.deep.equal([]);
  });

  for (const tools of [undefined, null, []]) {
    it(`preserves ${tools === undefined ? 'omitted' : JSON.stringify(tools)} tool policy through save, read, list and update`, async () => {
      const saved = await dao.saveAssistant({ id: 'policy', name: 'Policy fixture', description: 'Fixture',
        model: 'model', instructions: 'Help.', createdAt: new Date().toISOString(), createdBy: 'owner', tools });
      const expected = tools ?? null;
      expect(saved.tools).to.deep.equal(expected);
      expect((await database('assistants').where({ id: 'policy' }).first()).tools)
        .to.equal(tools == null ? null : '[]');
      const read = await dao.getAssistantForUser('policy', 'owner');
      expect(read?.tools).to.deep.equal(expected);
      expect((await dao.listAssistantsForUser('owner'))[0].tools).to.deep.equal(expected);
      expect((await dao.saveAssistant(read!)).tools).to.deep.equal(expected);
    });
  }

  it('rejects blank instructions', async () => {
    const failure = await captureFailure(dao.saveAssistant({
      id: 'assistant-blank',
      name: 'Reviewer',
      description: 'Reviews code',
      model: 'model',
      instructions: '   ',
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    }));
    expect(failure.message).to.equal('Assistant instructions are required');
  });

  it('enforces ownership in the delete mutation', async () => {
    await dao.saveAssistant({
      id: 'assistant-delete',
      name: 'Reviewer',
      description: 'Reviews code',
      model: 'model',
      instructions: 'Review precisely.',
      createdAt: new Date().toISOString(),
      createdBy: 'user-1',
    });

    expect(await dao.deleteAssistant('assistant-delete', 'user-2')).to.equal(false);
    expect(await dao.getAssistantForUser('assistant-delete', 'user-1')).not.to.be.null;
    expect(await dao.deleteAssistant('assistant-delete', 'user-1')).to.equal(true);
    expect(await dao.getAssistantForUser('assistant-delete', 'user-1')).to.be.null;
  });
});

const createLoggerStub = (): LoggerService => ({
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
}) as unknown as LoggerService;

async function captureFailure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
    throw new Error('Expected operation to fail');
  } catch (error) {
    return error as Error;
  }
}
