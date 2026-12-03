import 'reflect-metadata';
import assert from 'node:assert/strict';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { LoggerService } from '../../../../src/core/domain/ports/services/LoggerService.js';
import type { RunExecutionControl } from '../../../../src/core/domain/services/runs/RunEngine.js';
import { KnexRunProcessingLeaseDao } from '../../../../src/core/infrastructure/persistence/dao/knex/KnexRunProcessingLeaseDao.js';
import { RunProcessingLeaseRepositoryImpl } from '../../../../src/core/infrastructure/persistence/repositories/runs/RunProcessingLeaseRepositoryImpl.js';
import { PersistentRunProcessingLeaseService } from '../../../../src/core/infrastructure/orchestration/leases/PersistentRunProcessingLeaseService.js';
import { executeWithRunProcessingLease } from '../../../../src/core/infrastructure/orchestration/leases/executeWithRunProcessingLease.js';

describe('Controlled missed Run heartbeat fencing', () => {
  let database: Knex;
  let sandbox: sinon.SinonSandbox;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    database = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await database.schema.createTable('run_processing_leases', table => {
      table.string('runId').primary();
      table.string('ownerId');

      for (const name of ['acquiredAt', 'lastRenewedAt', 'expiresAt', 'createdAt', 'updatedAt'])
        table.timestamp(name);
    });
  });

  afterEach(async () => {
    sandbox.restore();
    await database.destroy();
  });

  for (const leaseDurationMs of [3000, 60_000]) {
    it(`fences a delayed ${leaseDurationMs} ms owner after takeover and preserves the replacement on stale release`, async () => {
      const clock = sandbox.useFakeTimers({
        now: Date.parse('2026-10-21T20:00:00.000Z'),
        toFake: ['Date', 'setInterval', 'clearInterval']
      });
      const config = sandbox.createStubInstance(ConfigService);

      config.getOptionalNumber.withArgs('queues.registry.runs.leaseDurationMs').returns(leaseDurationMs);
      const logger: LoggerService = { info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(), debug: sandbox.stub() };
      const dao = new KnexRunProcessingLeaseDao(logger, database);
      const leases = new PersistentRunProcessingLeaseService(config, new RunProcessingLeaseRepositoryImpl(dao), logger);
      let executionControl: RunExecutionControl | undefined;
      let finish!: () => void;
      let started!: () => void;
      const entered = new Promise<void>(resolve => {
        started = resolve;
      });
      const held = new Promise<void>(resolve => {
        finish = resolve;
      });
      const execution = executeWithRunProcessingLease({
        runId: 'owned-run',
        ownerId: 'original-attempt',
        loggerService: logger,
        runProcessingLeaseService: leases,
        source: 'controlled-test',
        work: async control => {
          executionControl = control;
          started();
          await held;
        }
      });

      try {
        await entered;
        const acquiredOwner = (await database('run_processing_leases').first()).ownerId;

        assert.match(acquiredOwner, /^original-attempt:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.equal(executionControl?.ownerId, acquiredOwner);
        assert.equal(await leases.tryAcquire('owned-run', 'replacement-attempt'), false);
        // Advance the wall clock without delivering interval callbacks: a deliberate missed heartbeat.
        clock.setSystemTime(Date.now() + leaseDurationMs + 1);
        assert.equal(await leases.tryAcquire('owned-run', 'replacement-attempt'), true);
        await clock.tickAsync(Math.max(Math.floor(leaseDurationMs / 3), 1000));
        // Let the actual asynchronous database renewal finish after the timer fires.
        for (let attempt = 0; attempt < 100 && executionControl?.shouldContinue(); attempt++)
          await new Promise<void>(resolve => setImmediate(resolve));

        assert.equal(executionControl?.shouldContinue(), false);
        assert.equal(executionControl?.getStopReason(), 'lease_lost');
        finish();
        assert.equal(await execution, true);
        assert.equal((await database('run_processing_leases').first()).ownerId, 'replacement-attempt');
        assert.equal(await leases.renew('owned-run', 'replacement-attempt'), true);
      } finally {
        finish();
        await execution;
      }
    });
  }
});
