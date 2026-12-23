import { context, isSpanContextValid, logs, SeverityNumber, trace } from '@opentelemetry/api';
import type { RunTraceIdentity } from '../../../domain/ports/services/runs/RunTraceContext.js';

export function activeTeamTrace(): RunTraceIdentity | undefined {
  const current = trace.getSpanContext(context.active());
  if (!current || !isSpanContextValid(current)) return;

  const { traceId, spanId, traceFlags } = current;
  return { traceId, spanId, traceFlags };
}

interface Transition {
  rootRunId: string;
  kind: string;
  actor: string;
  revision: number;
  attempt?: number;
  childRunId?: string;
  handoffs: number;
  ready: number;
  recovered: boolean;
  plan?: RunTraceIdentity;
  admission?: RunTraceIdentity;
}

/** A transition is observed after commit. A linked span never spans a durable wait. */
export function traceTeamTransition(event: Transition) {
  const anchors = [event.plan, event.admission].filter((id): id is RunTraceIdentity =>
    !!id && isSpanContextValid(id));
  const attributes = {
    'gaia.run.id': event.rootRunId,
    'gaia.team.transition': event.kind,
    'gaia.team.actor': event.actor,
    'gaia.team.revision': event.revision,
    'gaia.team.attempt': event.attempt,
    'gaia.team.child_run_id': event.childRunId,
    'gaia.team.handoffs': event.handoffs,
    'gaia.team.dependencies_released': event.ready,
    'gaia.team.recovered': event.recovered,
  };

  trace.getTracer('gaia.teams').startActiveSpan('gaia.team.' + event.kind, {
    links: anchors.map(anchor => ({ context: anchor })), attributes,
  }, span => {
    try {
      if (event.ready) span.addEvent('gaia.team.dependencies_satisfied', { count: event.ready });
      if (event.handoffs) span.addEvent('gaia.team.handoff', { count: event.handoffs });
      if (event.recovered) span.addEvent('gaia.team.recovery');
      if (event.kind === 'assigned' && (event.attempt ?? 0) > 1) span.addEvent('gaia.team.retry');
      if (event.actor === 'system' && event.childRunId) span.addEvent('gaia.team.worker_finished');

      logs.getLogger('gaia.teams').emit({
        eventName: 'gaia.team.transition', body: 'GAIA team transition committed',
        severityNumber: SeverityNumber.INFO, attributes,
      });
    } finally {
      span.end();
    }
  });
}
