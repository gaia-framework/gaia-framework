import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import { KnexRunEventSequenceGenerator } from './KnexRunEventSequenceGenerator.js';
import { up, down } from '../../persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js';

describe('KnexRunEventSequenceGenerator', () => {
  let database: Knex;
  let first: KnexRunEventSequenceGenerator;
  let second: KnexRunEventSequenceGenerator;

  beforeEach(async () => {
    database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database.raw('PRAGMA foreign_keys = ON');
    await database.schema.createTable('runs', table => table.uuid('id').primary());
    await database.schema.createTable('run_events', table => {
      table.uuid('runId');
      table.integer('sequence');
    });
    await database.schema.createTable('run_recovery_projections', table => {
      table.uuid('runId').primary();
      table.integer('latestSequence');
    });
    await database('runs').insert([{ id: 'active' }, { id: 'terminal' }, { id: 'empty' }, { id: 'pruned' }]);
    await database('run_events').insert([
      { runId: 'active', sequence: 2 }, { runId: 'active', sequence: 7 },
      { runId: 'terminal', sequence: 12 },
    ]);
    await database('run_recovery_projections').insert([
      { runId: 'active', latestSequence: 5 }, { runId: 'terminal', latestSequence: 10 },
      { runId: 'pruned', latestSequence: 100 },
    ]);
    await up(database);
    first = new KnexRunEventSequenceGenerator(database);
    second = new KnexRunEventSequenceGenerator(database);
  });

  afterEach(async () => database.destroy());

  it('migrates existing active and terminal Runs above their persisted event sequences', async () => {
    expect(await first.next('active')).to.equal(8);
    expect(await first.next('terminal')).to.equal(13);
    expect(await first.next('empty')).to.equal(1);
  });

  it('preserves allocated but unappended events after replacement and repeated initialization', async () => {
    const outstanding = await first.next('active');

    expect(await database('run_events').where({ runId: 'active', sequence: outstanding })).to.have.length(0);
    await second.initialize('active', 7);

    expect(await second.next('active')).to.equal(outstanding + 1);
    await first.initialize('active', 0);

    expect(await first.next('active')).to.equal(outstanding + 2);
  });

  it('migrates the retained projection high water after old terminal events have been pruned', async () => {
    expect(await database('run_events').where({ runId: 'pruned' })).to.have.length(0);
    expect(await first.next('pruned')).to.equal(101);
  });

  it('serializes concurrent allocators and initializer without lowering or duplicating sequences', async () => {
    const allocated = await Promise.all(Array.from({ length: 40 }, (_, index) =>
      (index % 2 ? first : second).next('active')));

    expect(allocated.sort((left, right) => left - right)).to.deep.equal(Array.from({ length: 40 }, (_, index) => index + 8));
    await Promise.all([first.initialize('active', 1), second.initialize('active', 60)]);

    expect(await first.next('active')).to.equal(61);
  });

  it('does not recycle terminal identities during cleanup, replay or late cancellation', async () => {
    const before = await first.next('terminal');

    await first.clear('terminal');
    await second.initialize('terminal', 0);

    expect(await second.next('terminal')).to.equal(before + 1);
  });

  it('retains allocations if persisted events are pruned and only deletes counters with their Run', async () => {
    const before = await first.next('active');

    await database('run_events').where({ runId: 'active' }).delete();

    expect(await second.next('active')).to.equal(before + 1);
    await database('runs').where({ id: 'active' }).delete();

    expect(await database('run_event_sequences').where({ runId: 'active' })).to.have.length(0);
    expect(await database('run_event_sequences').where({ runId: 'terminal' })).to.have.length(1);
  });

  it('rejects allocations for a deleted Run instead of creating an unowned counter', async () => {
    let failure: unknown;

    try { await first.next('missing'); } catch (error) { failure = error; }

    expect(failure).to.be.instanceOf(Error);
    expect(await database('run_event_sequences').where({ runId: 'missing' })).to.have.length(0);
  });

  it('reverses the migration without deleting existing Runs or events', async () => {
    await down(database);

    expect(await database.schema.hasTable('run_event_sequences')).to.equal(false);
    expect(await database('runs')).to.have.length(4);
    expect(await database('run_events')).to.have.length(3);
  });
});
