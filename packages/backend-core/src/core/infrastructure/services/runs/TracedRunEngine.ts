import { context, isSpanContextValid, ROOT_CONTEXT, SpanStatusCode, trace } from '@opentelemetry/api';
import { inject, injectable } from 'inversify';
import type { RunTraceContext, RunTraceIdentity } from '../../../domain/ports/services/runs/RunTraceContext.js';
import type { RunRepository } from '../../../domain/ports/repositories/runs/RunRepository.js';
import type { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import type { RunEngine, StartRunInput } from '../../../domain/services/runs/RunEngine.js';
import { NativeRunEngine } from '../../../domain/services/runs/NativeRunEngine.js';
import CoreTypes from '../../di/types.js';

@injectable()
export class OpenTelemetryRunTraceContext implements RunTraceContext {
  capture(): RunTraceIdentity | undefined {
    const current = trace.getSpanContext(context.active());

    if (!current || !isSpanContextValid(current)) return undefined;

    return { traceId: current.traceId, spanId: current.spanId, traceFlags: current.traceFlags };
  }
}

/** One span per execution attempt, linked across durable dispatch and recovery. */
@injectable()
export class TracedRunEngine implements RunEngine {
  constructor(
    @inject(NativeRunEngine) private readonly engine: RunEngine,
    @inject(CoreTypes.RunRepository) private readonly runs: RunRepository,
    @inject(CoreTypes.MetricsService) private readonly metrics: MetricsService,
  ) {}

  async startRun(input: StartRunInput): Promise<void> {
    if (!input.subagentCoordination && !input.subagentBudget) return this.engine.startRun(input);

    const identity = input.traceContext;
    const links = identity && isSpanContextValid(identity) ? [{ context: identity }] : [];
    const role = input.subagentBudget ? 'child' : 'parent';
    const started = Date.now();

    return trace.getTracer('gaia.runs').startActiveSpan('gaia.run.execute', {
      links,
      attributes: { 'gaia.run.id': input.runId, 'gaia.run.role': role },
    }, ROOT_CONTEXT, async span => {
      try {
        await this.engine.startRun(input);
        const run = await this.runs.getById(input.runId);
        const outcome = run?.statusDetail === 'waiting_for_subagents' ? 'waiting' : run?.status ?? 'unknown';

        span.setAttribute('gaia.run.outcome', outcome);
        this.metrics.incrementCounter('gaia.subagents.execution_attempts', 1, { role, outcome });
        this.metrics.recordHistogram('gaia.subagents.execution_duration', (Date.now() - started) / 1000, { role, outcome });
      } catch (error) {
        // Provider exceptions can contain request data; retain only a bounded status.
        span.setStatus({ code: SpanStatusCode.ERROR });
        this.metrics.incrementCounter('gaia.subagents.execution_attempts', 1, { role, outcome: 'error' });
        throw error;
      } finally {
        span.end();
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
