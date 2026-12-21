import { releaseLabel } from '../../../../shared/utils/diagnostics/release.js';
import { contextCounts, observeAttemptOutcome, recordOperation, startOperation, withinRun } from '../../../../shared/utils/diagnostics/RunOperations.js';
import type { RunDiagnosticSink } from '../../../domain/ports/services/runs/RunDiagnosticSink.js';
import { recordTelemetry } from '../../../domain/ports/metrics/recordTelemetry.js';
import { RunExecutionLeaseLostError } from '../../../domain/errors/RunExecutionLeaseLostError.js';
import { context, createContextKey, isSpanContextValid, logs, ROOT_CONTEXT, SeverityNumber, SpanStatusCode, trace } from '@opentelemetry/api';
import { inject, injectable } from 'inversify';
import type { RunApprovalObservation, RunStage, RunTraceContext, RunTraceIdentity } from '../../../domain/ports/services/runs/RunTraceContext.js';
import type { Run } from '../../../domain/models/runs/Run.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type { RunEngine, StartRunInput } from '../../../domain/services/runs/RunEngine.js';
import { NativeRunEngine } from '../../../domain/services/runs/NativeRunEngine.js';
import CoreTypes from '../../di/types.js';

const attemptKey = createContextKey('gaia.run.attempt');

interface Attempt {
  runId: string;
  outcome: string;
}

function correlation(runId: string, admission?: RunTraceIdentity) {
  return {
    'gaia.run.id': runId,
    ...(admission && isSpanContextValid(admission) && { 'gaia.run.admission_trace_id': admission.traceId }),
  };
}

function linksTo(identity?: RunTraceIdentity) {
  return identity && isSpanContextValid(identity) ? [{ context: identity }] : [];
}

@injectable()
export class OpenTelemetryRunTraceContext implements RunTraceContext {
  capture(): RunTraceIdentity | undefined {
    const current = trace.getSpanContext(context.active());

    if (!current || !isSpanContextValid(current)) return undefined;

    return { traceId: current.traceId, spanId: current.spanId, traceFlags: current.traceFlags };
  }

  stage<T>(stage: RunStage, work: () => Promise<T>, input?: { runId: string; traceContext?: RunTraceIdentity }): Promise<T> {
    const timing = startOperation();
    let status = 'completed';
    return trace.getTracer('gaia.runs').startActiveSpan('gaia.run.' + stage, {
      links: linksTo(input?.traceContext),
      attributes: input ? { 'gaia.run.id': input.runId } : {},
    }, async span => {
      try {
        return await work();
      } catch (error) {
        status = 'failed';
        recordTelemetry(() => span.setStatus({ code: SpanStatusCode.ERROR }));
        throw error;
      } finally {
        recordOperation({ kind: stage, status, ...timing() });
        recordTelemetry(() => span.end());
      }
    });
  }

  observeSkippedAttempt(runId: string, reason: 'already_terminal' | 'lease_lost'): void {
    const attempt = context.active().getValue(attemptKey) as Attempt | undefined;
    observeAttemptOutcome(runId, reason);
    if (attempt?.runId === runId) attempt.outcome = reason;
  }

  observeRun(run: Pick<Run, 'id' | 'status' | 'statusDetail'>): void {
    const attempt = context.active().getValue(attemptKey) as Attempt | undefined;
    observeAttemptOutcome(run.id, run.statusDetail ?? run.status);
    if (attempt?.runId !== run.id || attempt.outcome === 'lease_lost') return;

    const outcome = run.statusDetail ?? run.status;
    if (attempt.outcome === outcome) return;

    attempt.outcome = outcome;
    recordTelemetry(() => trace.getActiveSpan()?.addEvent('gaia.run.state', { 'gaia.run.state': outcome }));
  }

  observeApproval(input: RunApprovalObservation): void {
    const span = trace.getActiveSpan();
    if (!span || !isSpanContextValid(span.spanContext())) return;

    const attributes = {
      ...correlation(input.runId, input.traceContext),
      'gaia.approval.decision': input.decision,
      'gaia.approval.gated_calls': input.gatedCalls,
      ...(input.waitMs != null && { 'gaia.approval.wait_ms': input.waitMs }),
    };

    span.setAttributes(attributes);
    logs.getLogger('gaia.runs').emit({
      eventName: 'gaia.run.approval.decided',
      body: 'GAIA run approval decided',
      severityNumber: SeverityNumber.INFO,
      attributes,
    });
  }

  observeContext(input: { compacted: boolean; inputTokens?: number; countingSkipped?: string }): void {
    contextCounts({ preparedInputTokens: input.inputTokens });
    trace.getActiveSpan()?.addEvent('gaia.context.prepared', {
      'gaia.context.compacted': input.compacted,
      'gaia.context.input_tokens': input.inputTokens,
      'gaia.context.counting_skipped': input.countingSkipped,
    });
  }
}

/** Attempts have finite lifetimes. Durable snapshots carry only the admission link across waits. */
@injectable()
export class TracedRunEngine implements RunEngine {
  constructor(
    @inject(NativeRunEngine) private readonly engine: RunEngine,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
    @inject(CoreTypes.RunDiagnosticSink) private readonly diagnostics?: RunDiagnosticSink,
  ) {}

  async startRun(input: StartRunInput): Promise<void> {
    const sink = this.diagnostics;
    if (!sink?.enabled) return this.execute(input);

    return withinRun(async () => {
      try {
        await this.execute(input);
      } catch (error) {
        if (error instanceof RunExecutionLeaseLostError) observeAttemptOutcome(input.runId, 'lease_lost');
        throw error;
      }
    }, batch => sink.submit(input.runId, batch), { runId: input.runId, observer: sink });
  }

  private async execute(input: StartRunInput): Promise<void> {
    if (this.metrics.isEnabled?.() === false) return this.engine.startRun(input);

    const role = input.subagentBudget ? 'child' : input.subagentCoordination ? 'parent' : 'ordinary';
    const started = performance.now();
    const attempt: Attempt = { runId: input.runId, outcome: 'unknown' };

    return trace.getTracer('gaia.runs').startActiveSpan('gaia.run.execute', {
      links: linksTo(input.traceContext),
      attributes: { ...correlation(input.runId, input.traceContext), 'gaia.run.role': role },
    }, ROOT_CONTEXT.setValue(attemptKey, attempt), async span => {
      try {
        await this.engine.startRun(input);
      } catch (error) {
        if (error instanceof RunExecutionLeaseLostError) attempt.outcome = 'lease_lost';
        else if (attempt.outcome !== 'failed') attempt.outcome = 'error';
        throw error;
      } finally {
        const { outcome } = attempt;
        const duration = performance.now() - started;
        const failed = outcome === 'failed' || outcome === 'error';

        recordTelemetry(() => {
          span.setAttribute('gaia.run.outcome', outcome);
          if (failed) span.setStatus({ code: SpanStatusCode.ERROR });
        });

        // The active span supplies trace_id and span_id. Keep IDs out of metric and Loki stream labels.
        recordTelemetry(() => logs.getLogger('gaia.runs').emit({
          eventName: 'gaia.run.attempt.finished',
          body: 'GAIA run attempt finished',
          severityNumber: failed ? SeverityNumber.ERROR : SeverityNumber.INFO,
          attributes: {
            ...correlation(input.runId, input.traceContext),
            'gaia.run.role': role,
            'gaia.run.outcome': outcome,
            'gaia.run.duration_ms': Math.round(duration),
          },
        }));

        recordTelemetry(() => span.end());

        recordTelemetry(() => {
          if (role !== 'ordinary') {
            const legacy = { role, outcome: outcome === 'waiting_for_subagents' ? 'waiting' : outcome };
            this.metrics.incrementCounter('gaia.subagents.execution_attempts', 1, legacy);
            this.metrics.recordHistogram('gaia.subagents.execution_duration', duration / 1000, legacy);
          }

          this.metrics.incrementCounter('run_attempts_total', 1, { role, outcome });
          this.metrics.recordHistogram('run_attempt_duration_ms', duration, { role, outcome });
          this.metrics.recordHistogram('run_release_attempt_ms', duration, {
            release: releaseLabel(), result: failed ? 'error' : 'other',
          });
        });
      }
    });
  }

  cancelRun(runId: string) {
    return this.engine.cancelRun(runId);
  }

  async failRunBeforeStart(runId: string, error: unknown): Promise<void> {
    if (!this.engine.failRunBeforeStart) throw error;
    await this.engine.failRunBeforeStart(runId, error);
  }
}
