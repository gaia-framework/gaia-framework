import 'reflect-metadata';
import { expect } from 'chai';
import { Container } from 'inversify';
import createKnex, { type Knex } from 'knex';
import CoreTypes from './types.js';
import { registerRunEventSequenceGenerator } from './RunEventSequenceBinding.js';
import type { RunEventSequenceGenerator } from '../../domain/services/runs/RunEventSequenceGenerator.js';
import { InMemoryRunEventSequenceGenerator } from '../events/run-events/InMemoryRunEventSequenceGenerator.js';
import { KnexRunEventSequenceGenerator } from '../events/run-events/KnexRunEventSequenceGenerator.js';
import { up } from '../persistence/db/knex/migrations/runs/20261020000200_create_run_event_sequences_table.js';

describe('Run event sequence composition', () => {
  let database: Knex;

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
    await database('runs').insert({ id: 'run' });
    await database('run_events').insert({ runId: 'run', sequence: 7 });
    await up(database);
  });

  afterEach(async () => database.destroy());

  function allocator(redisEnabled: boolean, durableRunsEnabled: boolean) {
    const container = new Container();

    container.bind(CoreTypes.KnexClient).toConstantValue(database);
    registerRunEventSequenceGenerator(container, redisEnabled, durableRunsEnabled);

    return container.get<RunEventSequenceGenerator>(CoreTypes.RunEventSequenceGenerator);
  }

  for (const [redisEnabled, durableRunsEnabled] of [[false, false], [false, true], [true, false], [true, true]]) {
    it(`uses persistent identities for redis=${redisEnabled}, durable=${durableRunsEnabled} when required`, async () => {
      const sequence = allocator(redisEnabled, durableRunsEnabled);

      expect(sequence).to.be.instanceOf(redisEnabled || durableRunsEnabled
        ? KnexRunEventSequenceGenerator : InMemoryRunEventSequenceGenerator);
      await sequence.initialize('run', 7);

      expect(await sequence.next('run')).to.equal(8);
    });
  }

  it('retains an unappended durable identity after replacement without Redis', async () => {
    const first = allocator(false, true);

    await first.initialize('run', 7);

    const outstanding = await first.next('run');

    expect(await database('run_events').where({ runId: 'run', sequence: outstanding })).to.have.length(0);

    const replacement = allocator(false, true);

    await replacement.initialize('run', 7);

    expect(await replacement.next('run')).to.equal(outstanding + 1);
    await replacement.clear('run');

    const restarted = allocator(false, true);

    await restarted.initialize('run', 0);

    expect(await restarted.next('run')).to.equal(outstanding + 2);
  });
});
