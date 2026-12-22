import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { ConfigService } from '@gaia-framework/config';
import type { Knex } from 'knex';
import sinon from 'sinon';
import { observeToolStart, recordOperation, withinRun, type OperationBatch } from '../../../../shared/utils/diagnostics/RunOperations.js';
import { TelemetryMetricsService } from '../telemetry/TelemetryMetricsService.js';
import { RunDiagnosticStore } from './RunDiagnosticStore.js';

describe('Run diagnostic writer', () => {
  const sandbox = sinon.createSandbox();
  const batch: OperationBatch = {
    context: { usableInputTokens: 500, beforePreparationTokens: 200 },
    operations: [{ kind: 'retry', waitMs: 35, retries: 1, at: '2026-12-21T10:12:00Z', status: 'success' }],
    warnings: ['repeated_tool'], truncated: false,
  };

  afterEach(() => sandbox.restore());

  function writer(enabled = true) {
    const insert = sandbox.stub().resolves();
    const db = sandbox.stub().returns({ insert });
    const metrics = sandbox.createStubInstance(TelemetryMetricsService);
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('observability.runDiagnostics.enabled').returns(enabled);

    return { store: new RunDiagnosticStore(db as unknown as Knex, metrics, config), insert, metrics };
  }

  it('defers and bounds writes, sheds excess batches, and accepts work after draining', async () => {
    const { store, insert, metrics } = writer();
    for (let n = 0; n < 257; n++) store.submit(String(n), batch);

    sinon.assert.notCalled(insert);
    sinon.assert.calledOnceWithExactly(metrics.incrementCounter.withArgs('run_diagnostics_dropped_total'),
      'run_diagnostics_dropped_total', 1, { reason: 'capacity' });

    await tick();
    assert.equal(insert.callCount, 256);
    store.submit('later', batch);
    await tick();
    assert.equal(insert.lastCall.args[0].runId, 'later');
  });

  it('preserves aggregate observations and the next write when one insert fails', async () => {
    const { store, insert, metrics } = writer();
    insert.onFirstCall().rejects(new Error('sensitive database details'));
    store.submit('failed-write', batch);
    store.submit('next', batch);
    await tick();

    sinon.assert.calledTwice(insert);
    sinon.assert.calledWithExactly(metrics.incrementCounter, 'run_diagnostics_dropped_total', 1, { reason: 'storage' });
    sinon.assert.calledTwice(metrics.incrementCounter.withArgs('run_diagnostic_warnings_total'));
    sinon.assert.calledTwice(metrics.recordHistogram.withArgs('run_context_utilization_percent', 40));
    sinon.assert.notCalled(metrics.recordHistogram.withArgs('run_sdk_backoff_ms'));
    assert(!JSON.stringify(metrics.incrementCounter.args).includes('sensitive'));
  });

  it('keeps retry and repetition metrics beyond the retained operation limit without double counting', async () => {
    const { store, metrics, insert } = writer();
    await withinRun(async () => {
      for (let i = 0; i < 101; i++) recordOperation(batch.operations[0]);
      for (let n = 0; n < 4; n++) observeToolStart('private-tool');
    }, data => store.submit('run', data), { observer: store });
    await tick();

    assert.equal(metrics.recordHistogram.withArgs('run_sdk_backoff_ms', 35).callCount, 101);
    assert.equal(metrics.incrementCounter.withArgs('run_sdk_retries_total', 1).callCount, 101);
    sinon.assert.calledOnce(metrics.incrementCounter.withArgs('run_diagnostic_warnings_total', 1, { reason: 'repeated_tool' }));
    const evidence = insert.firstCall.args[0].diagnostics;
    assert.equal(JSON.parse(evidence).truncated, true);
    assert(!evidence.includes('private-tool'));
  });

  it('does not write when disabled and does not let a broken meter block persistence', async () => {
    const disabled = writer(false);
    disabled.store.submit('ignored', batch);
    const active = writer();
    active.metrics.incrementCounter.throws();
    active.store.submit('kept', batch);
    await tick();

    sinon.assert.notCalled(disabled.insert);
    sinon.assert.calledOnce(active.insert);
  });
});
