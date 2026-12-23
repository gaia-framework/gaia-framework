import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';

import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import { TeamObserver } from './TeamObserver.js';
import { observeTeamUsage } from './teamUsage.js';

describe('Agent Team committed observations', () => {
  let db: Knex;
  let increment: sinon.SinonStub;
  let metrics: MetricsService;

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    increment = sinon.stub();
    metrics = { incrementCounter: increment, recordHistogram: sinon.stub() } as unknown as MetricsService;

    await db.schema.createTable('subagent_usage_reservations', table => {
      for (const field of ['userId', 'rootRunId', 'runId', 'actualUsage']) table.text(field);
      table.integer('estimatedCostMicroUnits');
      table.integer('createdAt');
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('discards rolled-back messaging and never changes a commit when the exporter throws', async () => {
    const observer = new TeamObserver(db, metrics);

    await assert.rejects(db.transaction(async trx => {
      observer.messages(trx, 'send', []);
      throw new Error('rollback');
    }), /rollback/);

    sinon.assert.notCalled(increment);
    increment.throws(new Error('offline'));

    await db.transaction(async trx => {
      observer.messages(trx, 'send', []);
      sinon.assert.notCalled(increment);
    });

    sinon.assert.calledOnceWithExactly(increment, 'gaia.agent_teams.messages', 1, { outcome: 'queued' });
  });

  it('counts each reservation in one group with reported cost preferred over estimates', async () => {
    const scope = { rootRunId: 'lead-id', userId: 'owner', createdAt: 1 };
    const report = { inputTokens: 10, outputTokens: 3, costMicroUnits: 0 };

    await db('subagent_usage_reservations').insert([
      { ...scope, runId: 'lead-id', actualUsage: JSON.stringify(report), estimatedCostMicroUnits: 42 },
      { ...scope, runId: 'child', actualUsage: JSON.stringify({ inputTokens: 40 }), estimatedCostMicroUnits: 12 },
      { ...scope, runId: 'retry' },
      { ...scope, runId: 'excluded', userId: 'other', actualUsage: JSON.stringify(report) },
      { ...scope, runId: 'excluded', rootRunId: 'another-team', actualUsage: JSON.stringify(report) },
    ]);

    await observeTeamUsage(db, metrics, scope.userId, scope.rootRunId, new Set(['retry']));

    const values = (metric: string) => increment.withArgs('gaia.agent_teams.' + metric).args.map(row => row.slice(1));
    assert.deepEqual(values('cost_microunits'), [
      [0, { role: 'lead', source: 'reported' }],
      [12, { role: 'worker', source: 'estimated' }],
    ]);
    assert.equal(values('requests').length, 3);
    sinon.assert.calledWith(increment, 'gaia.agent_teams.unpriced', 1, { role: 'revision' });
    sinon.assert.calledWith(increment, 'gaia.agent_teams.missing_tokens', 1, { role: 'worker' });
    sinon.assert.calledWith(increment, 'gaia.agent_teams.tokens', 40, { role: 'worker', direction: 'input' });
  });

  it('omits an oversized snapshot rather than reporting a truncated cost', async () => {
    const row = { rootRunId: 'root', userId: 'owner', runId: 'worker', estimatedCostMicroUnits: 5 };
    await db.batchInsert('subagent_usage_reservations', Array.from({ length: 501 }, () => row), 100);

    await observeTeamUsage(db, metrics, 'owner', 'root', new Set());

    sinon.assert.calledOnceWithExactly(increment, 'gaia.agent_teams.usage_omitted', 1, { reason: 'limit' });
  });
});
