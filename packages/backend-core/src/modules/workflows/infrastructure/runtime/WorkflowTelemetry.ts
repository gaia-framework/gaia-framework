import { context, trace, isSpanContextValid, SpanStatusCode } from '@opentelemetry/api';
import type { MetricsService } from '../../../../core/domain/ports/metrics/MetricsService.js';
import type { WorkflowExecutionTelemetry } from '../../application/WorkflowEffects.js';
import type { Settlement, WorkflowClaim } from '../../domain/WorkflowRepository.js';
import type { WorkflowExecution } from '../../domain/Workflow.js';

export function traceParent(span = trace.getSpanContext(context.active())) {
  if (!span || !isSpanContextValid(span)) return null;
  return [span.traceId, span.spanId, span.traceFlags.toString(16).padStart(2, '0')].join('-');
}

function origin(parent?: string | null) {
  if (!parent) return [];
  const [traceId, spanId, flags] = parent.split('-');
  const span = { traceId, spanId, traceFlags: Number.parseInt(flags, 16), isRemote: true };
  return isSpanContextValid(span) ? [{ context: span }] : [];
}

export class WorkflowTelemetry implements WorkflowExecutionTelemetry {
  private readonly tracer = trace.getTracer('gaia.workflows');
  constructor(private readonly metrics?: MetricsService) {}

  admission<T>(run: WorkflowExecution, insert: (identity: string | null) => Promise<T>) {
    return this.tracer.startActiveSpan(
      'gaia.workflow.admit',
      {
        attributes: {
          'gaia.workflow.execution.id': run.id,
          'gaia.workflow.version': run.version,
          'gaia.workflow.profile': run.runtimeProfile,
          ...(run.binding ? { 'gaia.workflow.binding.id': run.binding.id } : {}),
          ...(run.parentExecutionId ? { 'gaia.workflow.parent.id': run.parentExecutionId } : {}),
        },
      },
      async (span) => {
        try {
          return await insert(traceParent(span.spanContext()));
        } catch (e) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw e;
        } finally {
          span.end();
        }
      },
    );
  }

  duplicate(profile: string) {
    this.metrics?.incrementCounter('workflow_duplicate_admissions', 1, { profile });
  }

  step<T>(claim: WorkflowClaim, execute: () => Promise<T>): Promise<T> {
    const { execution, step } = claim;
    if (execution.status === 'pending')
      this.metrics?.recordHistogram(
        'workflow_admission_to_start_ms',
        Math.max(0, Date.now() - Date.parse(execution.createdAt)),
        { profile: execution.runtimeProfile },
      );
    return this.tracer.startActiveSpan(
      'gaia.workflow.step',
      {
        links: origin(claim.traceParent),
        attributes: {
          'gaia.workflow.execution.id': execution.id,
          'gaia.workflow.step.id': step.id,
          'gaia.workflow.node.kind': step.kind,
          'gaia.workflow.operation.id': step.operationId,
          'gaia.workflow.profile': execution.runtimeProfile,
          ...(step.reference ? { 'gaia.workflow.reference.id': step.reference } : {}),
        },
      },
      async (span) => {
        try {
          return await execute();
        } catch (e) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw e;
        } finally {
          span.end();
        }
      },
    );
  }

  settled(claim: WorkflowClaim, result: Settlement, accepted: boolean) {
    const labels = { profile: claim.execution.runtimeProfile };
    if (!accepted) {
      this.metrics?.incrementCounter('workflow_stale_settlements', 1, labels);
      return;
    }
    const age = Math.max(0, Date.now() - Date.parse(claim.execution.createdAt));
    if (['complete', 'cancelled', 'failed'].includes(result.kind))
      this.metrics?.recordHistogram('workflow_completion_ms', age, { ...labels, outcome: result.kind });
    if (result.kind === 'needs_attention') this.metrics?.incrementCounter('workflow_ambiguous_outcomes', 1, labels);
  }
}
