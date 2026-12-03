import { expect } from 'chai';
import createKnex, { type Knex } from 'knex';
import type { RunRecoveryProjection } from '../../../../domain/models/runs/RunRecoveryProjection.js';
import { up as createProjections } from '../../db/knex/migrations/runs/20260412110000_create_run_recovery_projections_table.js';
import { up as addFailureMetadata } from '../../db/knex/migrations/runs/20260807000100_add_run_failure_metadata.js';
import { KnexRunRecoveryProjectionDao } from './KnexRunRecoveryProjectionDao.js';

describe('KnexRunRecoveryProjectionDao SQLite conditional writes', () => {
  let database: Knex;
  let dao: KnexRunRecoveryProjectionDao;
  const createdAt = new Date('2026-10-25T10:00:00Z');
  const projection = (latestSequence: number, text: string): RunRecoveryProjection => ({
    runId: 'run', conversationId: 'conversation', status: 'failed', latestSequence,
    partialMessageId: null, partialContentItems: [{ type: 'text', contentItemId: 'answer', text }],
    resultMessageId: null, errorMessage: 'Failed', errorCode: 'provider_timeout', errorRetryable: true,
    createdAt, updatedAt: new Date('2026-10-25T10:01:00Z'), terminalAt: new Date('2026-10-25T10:01:00Z'),
  });

  beforeEach(async () => {
    database = createKnex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database.raw('PRAGMA foreign_keys = ON');
    await database.schema.createTable('runs', table => table.string('id').primary());
    await createProjections(database);
    await addFailureMetadata(database);
    await database('runs').insert({ id: 'run' });
    dao = new KnexRunRecoveryProjectionDao({ debug() {}, info() {}, warn() {}, error() {} }, database);
  });

  afterEach(async () => database.destroy());

  it('persists a same-sequence repaired projection after its source events are pruned', async () => {
    await database.schema.createTable('run_events', table => { table.integer('sequence').primary(); });
    await database('run_events').insert([1, 2, 3, 4].map(sequence => ({ sequence })));
    await dao.saveIfSequenceAdvances(projection(4, 'First third'));

    const repaired = { ...projection(4, 'First second third'), errorMessage: 'Repaired failure detail',
      errorCode: 'upstream_timeout', errorRetryable: false,
      createdAt: new Date('2026-10-25T11:00:00Z'), updatedAt: new Date('2026-10-25T11:01:00Z') };

    expect(await dao.saveIfSequenceIsCurrentOrNewer(repaired)).to.equal(true);
    await database('run_events').delete();

    const retained = await dao.getByRunId('run');

    expect(retained?.partialContentItems).to.deep.equal(repaired.partialContentItems);
    expect(retained?.errorMessage).to.equal(repaired.errorMessage);
    expect(retained?.errorCode).to.equal(repaired.errorCode);
    expect(retained?.errorRetryable).to.equal(false);
    expect(Number(retained?.createdAt)).to.equal(createdAt.getTime());
    expect(Number(retained?.updatedAt)).to.equal(repaired.updatedAt.getTime());
  });

  it('rejects a strict same-sequence duplicate without reporting the ignored insert as applied', async () => {
    const original = projection(4, 'Original');

    expect(await dao.saveIfSequenceAdvances(original)).to.equal(true);

    expect(await dao.saveIfSequenceAdvances(projection(4, 'Duplicate'))).to.equal(false);
    expect((await dao.getByRunId('run'))?.partialContentItems).to.deep.equal(original.partialContentItems);
  });

  for (const mode of ['saveIfSequenceAdvances', 'saveIfSequenceIsCurrentOrNewer'] as const) {
    it(`inserts, advances and rejects older projections through ${mode}`, async () => {
      expect(await dao[mode](projection(4, 'Original'))).to.equal(true);
      expect(await dao[mode](projection(3, 'Older'))).to.equal(false);
      expect((await dao.getByRunId('run'))?.partialContentItems).to.deep.equal(projection(4, 'Original').partialContentItems);
      expect(await dao[mode]({ ...projection(5, 'Newer'), createdAt: new Date('2026-10-25T11:00:00Z') })).to.equal(true);
      expect(await dao[mode](projection(4, 'Late older snapshot'))).to.equal(false);
      expect((await dao.getByRunId('run'))?.latestSequence).to.equal(5);
      expect((await dao.getByRunId('run'))?.partialContentItems).to.deep.equal(projection(5, 'Newer').partialContentItems);
      expect(Number((await dao.getByRunId('run'))?.createdAt)).to.equal(createdAt.getTime());
    });
  }

  it('reports only one applied strict insert when concurrent writers use the same sequence', async () => {
    const results = await Promise.all(['First', 'Second'].map(text => dao.saveIfSequenceAdvances(projection(4, text))));

    expect(results.filter(Boolean)).to.have.length(1);
    expect(await database('run_recovery_projections')).to.have.length(1);

    const winner = results[0] ? 'First' : 'Second';

    expect((await dao.getByRunId('run'))?.partialContentItems).to.deep.equal(projection(4, winner).partialContentItems);
  });
});
