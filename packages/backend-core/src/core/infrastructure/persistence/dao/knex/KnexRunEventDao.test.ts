import assert from 'node:assert/strict';
import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import type { RunEvent } from '../../../../domain/models/runs/RunEvent.js';
import { KnexRunEventDao } from './KnexRunEventDao.js';
import { KnexMediaReferenceRecorder, type MediaReferenceRecorder } from '../../repositories/media/KnexMediaReferenceRecorder.js';

describe('KnexRunEventDao', () => {
  let knex: Knex;
  let dao: KnexRunEventDao;

  beforeEach(async () => {
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await knex.schema.createTable('run_events', table => {
      table.string('id').primary();
      table.string('runId').notNullable();
      table.integer('sequence').notNullable();
      table.string('type').notNullable();
      table.json('payload').notNullable();
      table.timestamp('createdAt').notNullable();
      table.unique(['runId', 'sequence']);
    });
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as LoggerService;
    const mediaReferences: MediaReferenceRecorder = {
      addReferences: async () => undefined,
      replaceReferences: async () => undefined,
      deleteReferences: async () => undefined,
      deleteReferencesForOwners: async () => undefined,
    };
    dao = new KnexRunEventDao(logger, knex, mediaReferences);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  const event = (payload: unknown = { delta: 'hello' }): RunEvent => ({
    id: 'event-1', runId: 'run-1', sequence: 1, type: 'message.delta', payload,
    createdAt: new Date('2026-09-25T00:00:00Z'),
  });

  function useRecorder(recorder: MediaReferenceRecorder): void {
    dao = new KnexRunEventDao({ debug() {}, info() {}, warn() {}, error() {} }, knex, recorder);
  }

  async function createMediaTables(): Promise<void> {
    await knex.schema.createTable('media', table => {
      table.string('id').primary();
      table.string('status');
      table.string('referenceState');
      table.timestamp('updatedAt');
    });
    await knex.schema.createTable('media_references', table => {
      table.string('mediaId');
      table.string('ownerType');
      table.string('ownerId');
      table.string('contentPath');
      table.string('contentPathHash');
      table.unique(['mediaId', 'ownerType', 'ownerId', 'contentPathHash']);
    });
  }

  it('does not consume sequence numbers on retries or failed progress writes', async () => {
    await knex.schema.createTable('run_event_sequences', table => {
      table.string('runId').primary();
      table.integer('lastSequence').notNullable();
    });
    const input = event();
    const repeated = await Promise.all([dao.appendOnce(input), dao.appendOnce(input)]);
    expect(repeated.map(row => row.sequence)).to.deep.equal([1, 1]);
    const recorder = new KnexMediaReferenceRecorder();
    recorder.addReferences = async () => { throw new Error('failed references'); };
    useRecorder(recorder);
    await assert.rejects(dao.appendOnce({ ...input, id: 'retry' }), /failed references/);
    useRecorder(new KnexMediaReferenceRecorder());
    expect((await dao.appendOnce({ ...input, id: 'retry' })).sequence).to.equal(2);
  });

  it('persists reference-free events with one atomic statement and retains sequence uniqueness', async () => {
    useRecorder(new KnexMediaReferenceRecorder());
    const statements: string[] = [];
    knex.on('query', query => statements.push(query.sql));
    await dao.append(event());
    expect(statements).to.have.length(1);
    expect(statements[0]).to.match(/^insert into/i);
    let failure: unknown;
    try { await dao.append({ ...event(), id: 'duplicate-sequence' }); } catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect(await dao.list('run-1')).to.have.length(1);
  });

  it('looks up an existing event by exact Run and event identity with decoded persisted payload', async () => {
    const saved = event({ toolInvocation: { toolInvocationId: 'original', status: 'completed' } });
    await dao.append(saved);
    const found = await dao.findById(saved.runId, saved.id);
    expect(found).not.to.be.null;
    expect(found?.payload).to.deep.equal(saved.payload);
    expect(await dao.findById('foreign-run', saved.id)).to.be.null;
    expect(await dao.findById(saved.runId, 'missing')).to.be.null;
  });

  it('retains transactions for recorders without a reference preflight', async () => {
    useRecorder({
      addReferences: async () => { throw new Error('attachment failed'); },
      replaceReferences: async () => undefined,
      deleteReferences: async () => undefined,
      deleteReferencesForOwners: async () => undefined,
    });
    let failure: unknown;
    try { await dao.append(event()); } catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect(await dao.list('run-1')).to.have.length(0);
  });

  it('attaches nested media atomically and rejects unavailable media without saving an event', async () => {
    await createMediaTables();
    useRecorder(new KnexMediaReferenceRecorder());
    const payload = { message: { content: [{ type: 'image', mediaId: 'image-1' }] } };
    let failure: unknown;
    try { await dao.append(event(payload)); } catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect(await dao.list('run-1')).to.have.length(0);
    await knex('media').insert({ id: 'image-1', status: 'ready', referenceState: 'pending_reference' });
    await dao.append(event(payload));
    expect(await knex('media_references').where({ ownerType: 'run_event', ownerId: 'event-1' })).to.have.length(1);
    expect((await knex('media').first()).referenceState).to.equal('referenced');
  });

  it('rolls back the event and media attachment together when attachment fails', async () => {
    await createMediaTables();
    await knex('media').insert({ id: 'image-1', status: 'ready', referenceState: 'pending_reference' });
    class FailingRecorder extends KnexMediaReferenceRecorder {
      override async addReferences(...args: Parameters<MediaReferenceRecorder['addReferences']>): Promise<void> {
        await super.addReferences(...args);
        throw new Error('attachment failed');
      }
    }
    useRecorder(new FailingRecorder());
    let failure: unknown;
    try { await dao.append(event({ type: 'image', mediaId: 'image-1' })); } catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect(await dao.list('run-1')).to.have.length(0);
    expect(await knex('media_references')).to.have.length(0);
    expect((await knex('media').first()).referenceState).to.equal('pending_reference');
  });

  it('rejects resolved media before inserting a reference-free event', async () => {
    useRecorder(new KnexMediaReferenceRecorder());
    let failure: unknown;
    try { await dao.append(event({ content: [{ type: 'image', url: 'https://example.invalid/image' }] })); }
    catch (error) { failure = error; }
    expect(failure).to.be.instanceOf(Error);
    expect(await dao.list('run-1')).to.have.length(0);
  });

  it('appends a large ordered event batch within SQLite parameter limits', async () => {
    const events = Array.from({ length: 250 }, (_, index): RunEvent => ({
      id: `event-${index + 1}`,
      runId: 'run-1',
      sequence: index + 1,
      type: 'message.delta',
      payload: { delta: 'x' },
      createdAt: new Date('2026-08-04T00:00:00.000Z'),
    }));

    await dao.appendMany(events);

    const persisted = await dao.list('run-1');
    expect(persisted).to.have.length(250);
    expect(persisted.map(event => event.sequence)).to.deep.equal(
      Array.from({ length: 250 }, (_, index) => index + 1),
    );
  });

  it('treats an empty batch as a no-op', async () => {
    await dao.appendMany([]);
    expect(await dao.list('run-1')).to.deep.equal([]);
  });
});
