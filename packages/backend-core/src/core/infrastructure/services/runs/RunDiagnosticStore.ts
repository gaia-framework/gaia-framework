import type { DeliveryObservation, RunDiagnosticSink } from '../../../domain/ports/services/runs/RunDiagnosticSink.js';
import { context, ROOT_CONTEXT } from '@opentelemetry/api';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { OperationBatch } from '../../../../shared/utils/diagnostics/RunOperations.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { recordTelemetry } from '../../../domain/ports/metrics/recordTelemetry.js';
import CoreTypes from '../../di/types.js';

/** One asynchronous write per attempt. A stalled database cannot grow a second unbounded work queue. */
@injectable()
export class RunDiagnosticStore implements RunDiagnosticSink {
  readonly enabled: boolean;
  private readonly queue: Array<{ runId: string; batch: OperationBatch; createdAt: Date }> = [];
  private writing = false;

  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
    @inject(CoreTypes.ConfigService) config: ConfigService,
  ) {
    this.enabled = config.getOptionalBoolean('observability.runDiagnostics.enabled') ?? true;
  }

  voice(runId: string, status: DeliveryObservation, since?: Date) {
    recordTelemetry(() => {
      const at = new Date();
      const durationMs = since ? Math.max(0, at.getTime() - new Date(since).getTime()) : undefined;
      const name = since && status === 'submitted' ? 'result_to_submission' : 'result_delivery';
      this.submit(runId, {
        operations: [{ kind: 'voice', name, status, at: (since ?? at).toISOString(), durationMs }],
        context: {}, warnings: [], truncated: false,
      });
      this.metrics.incrementCounter('voice_result_delivery_total', 1, { status });
      if (durationMs !== undefined && status === 'submitted') {
        this.metrics.recordHistogram('voice_result_submission_ms', durationMs, {});
      }
    });
  }

  submit(runId: string, batch: OperationBatch) {
    if (!this.enabled) return;
    recordTelemetry(() => this.report(batch));
    if (this.queue.length >= 256) return this.dropped('capacity');

    this.queue.push({ runId, batch, createdAt: new Date() });
    if (this.writing) return;

    this.writing = true;
    // Never attribute another Run's database write to the first caller's span.
    context.with(ROOT_CONTEXT, () => setImmediate(() => void this.drain()));
  }

  private report(batch: OperationBatch) {
    for (const reason of batch.warnings) {
      this.metrics.incrementCounter('run_diagnostic_warnings_total', 1, { reason });
    }

    const counts = batch.context;
    for (const reason of ['outsideRecentSelection', 'excludedFromBaseline']) {
      if (counts[reason]) this.metrics.incrementCounter('run_context_exclusions_total', counts[reason], { reason });
    }
    if (counts.usableInputTokens && counts.beforePreparationTokens != null) {
      this.metrics.recordHistogram('run_context_utilization_percent',
        100 * counts.beforePreparationTokens / counts.usableInputTokens, {});
    }

    for (const op of batch.operations) {
      if (op.kind !== 'retry' || op.waitMs === undefined) continue;
      this.metrics.recordHistogram('run_sdk_backoff_ms', op.waitMs, {});
      if (op.retries) this.metrics.incrementCounter('run_sdk_retries_total', op.retries, {});
    }
  }

  private async drain() {
    let item;
    while ((item = this.queue.shift())) {
      const { batch, runId, createdAt } = item;
      try {
        await this.db('run_operation_batches').insert({
          id: randomUUID(), runId, createdAt, diagnostics: JSON.stringify(batch),
        });
      } catch {
        this.dropped('storage');
      }
    }

    this.writing = false;
  }

  private dropped(reason: string) {
    recordTelemetry(() => this.metrics.incrementCounter('run_diagnostics_dropped_total', 1, { reason }));
  }
}
