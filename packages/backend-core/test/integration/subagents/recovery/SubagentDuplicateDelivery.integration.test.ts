import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import sinon from 'sinon';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { ConfigService } from '@gaia-framework/config';
import { startRunWorker } from '../../../../src/core/infrastructure/workers/runs/startRunWorker.js';
import { InMemoryRunProcessingLeaseService } from '../../../../src/core/infrastructure/orchestration/leases/InMemoryRunProcessingLeaseService.js';
import { WinstonLoggerService } from '../../../../src/core/infrastructure/services/logging/WinstonLoggerService.js';
import { TelemetryMetricsService } from '../../../../src/core/infrastructure/services/telemetry/TelemetryMetricsService.js';
import type { RunEngine, StartRunInput } from '../../../../src/core/domain/services/runs/RunEngine.js';
import { startSubagentDistributedResources } from '../support/backend/SubagentDistributedResources.ts';

(process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED === 'true' ? describe : describe.skip)('Concurrent duplicate queue delivery on one complete Run worker', function () {
  this.timeout(120_000);

  it('keeps one execution and its canonical lease when duplicate jobs reach the same process', async () => {
    const resources = await startSubagentDistributedResources();
    const cleanup: Array<() => Promise<unknown>> = [resources.close];
    const cleanupErrors: unknown[] = [];
    let finish: (() => void) | undefined;

    try {
      const sandbox = sinon.createSandbox();

      cleanup.unshift(async () => { sandbox.restore(); });
      const redis = new Redis(resources.environment.REDIS_URL, { maxRetriesPerRequest: null });

      cleanup.unshift(() => redis.quit());
      const queueName = `duplicate-${randomUUID()}`;
      const queue = new Queue(queueName, { connection: redis });

      cleanup.unshift(() => queue.close());
      const configuration = sandbox.createStubInstance(ConfigService);

      configuration.getOptionalNumber.returns(60_000);
      const logger = sandbox.createStubInstance(WinstonLoggerService);
      const metrics = sandbox.createStubInstance(TelemetryMetricsService);
      const leases = new InMemoryRunProcessingLeaseService(configuration, logger);
      const acquire = sandbox.spy(leases, 'tryAcquire');
      const held = new Promise<void>(resolve => { finish = resolve; });
      const start = sandbox.stub().callsFake(async () => { await held; });
      const engine: RunEngine = { startRun: start, cancelRun: sandbox.stub().resolves({ runId: 'unused', status: 'cancelled' }) };
      const workerId = 'stable-observed-worker';
      const worker = startRunWorker(engine, leases, redis, logger, metrics, workerId, 'interactive', queueName, 'bull', 3, () => true);

      cleanup.unshift(() => worker.close());
      const payload: StartRunInput = { runId: randomUUID(), userId: randomUUID(), conversationId: randomUUID(),
        triggerMessageId: randomUUID(), model: 'subagent-fixture/child', instructions: '', trimmedMessageHistory: [] };

      await worker.waitUntilReady();
      await queue.add('run', { payload }, { jobId: 'canonical' });
      await until(async () => start.callCount === 1);
      const canonicalOwner = acquire.firstCall.args[1];

      await queue.add('run', { payload }, { jobId: 'duplicate-one' });
      await queue.add('run', { payload }, { jobId: 'duplicate-two' });
      await until(async () => start.callCount > 1 || (await queue.getJobCounts('completed')).completed === 2);

      assert.equal(start.callCount, 1, 'Duplicate delivery must never enter the engine concurrently on the same process');
      assert.equal(await leases.tryAcquire(payload.runId, 'other-process'), false,
        'Skipping duplicates must not release the still-active canonical execution lease');
      assert.equal(acquire.firstCall.args[1], canonicalOwner);
      sinon.assert.calledWith(metrics.setGauge, 'run_worker_processes', 1, sinon.match({ worker_id: workerId }));
      finish?.();
      await until(async () => (await queue.getJobCounts('completed')).completed === 3);

      assert.equal(await leases.tryAcquire(payload.runId, 'after-completion'), true);
    } finally {
      finish?.();
      for (const close of cleanup) {
        try { await close(); } catch (error) { cleanupErrors.push(error); }
      }
    }

    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'Owned duplicate-delivery regression cleanup failed');
  });
});

async function until(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 10_000;

  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(25);
  }

  assert.fail('Duplicate delivery observation deadline exceeded');
}
