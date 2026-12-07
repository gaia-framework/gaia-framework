import type { Settlement } from '../../domain/WorkflowRepository.js';
import type { ExecutionRow, StepRow } from './WorkflowRows.js';

export interface SettlementUpdate {
  execution: Partial<ExecutionRow>;
  step: Partial<StepRow> & { outcome?: string };
  event: string;
  payload: Record<string, unknown>;
  next?: string;
}
function completed(
  run: ExecutionRow,
  result: Extract<Settlement, { kind: 'complete' | 'advance' }>,
  now: string,
): SettlementUpdate {
  const output = JSON.stringify(result.output ?? null);
  const step = {
    status: 'completed' as const,
    effectPhase: 'settled' as const,
    output,
    outcome: result.kind === 'advance' ? result.outcome : 'success',
  };
  if (run.cancelRequested)
    return {
      step,
      execution: { status: 'cancelled', currentNodeId: null, readyAt: null },
      event: 'execution.cancelled',
      payload: {},
    };
  if (result.kind === 'complete')
    return {
      step,
      execution: { status: 'completed', currentNodeId: null, readyAt: null, output },
      event: 'execution.completed',
      payload: {},
    };
  return {
    step,
    execution: { status: 'running', currentNodeId: result.next, readyAt: now },
    event: 'step.advance',
    payload: { outcome: result.outcome },
    next: result.next,
  };
}
export function settlementUpdate(run: ExecutionRow, step: StepRow, result: Settlement, now: string): SettlementUpdate {
  switch (result.kind) {
    case 'retry':
      return {
        execution: {
          status: run.cancelRequested ? 'cancelling' : 'running',
          readyAt: run.cancelRequested ? now : result.readyAt,
        },
        step: { status: 'ready', effectPhase: 'unstarted', dueAt: result.readyAt },
        event: 'step.retry_scheduled',
        payload: { reason: result.reason },
      };
    case 'wait':
      return {
        execution: { status: run.cancelRequested ? 'cancelling' : 'waiting', readyAt: result.readyAt },
        step: { status: 'waiting', dueAt: result.dueAt ?? step.dueAt, reference: result.reference ?? step.reference },
        event: 'step.wait',
        payload: {},
      };
    case 'needs_attention':
      return {
        execution: { status: 'needs_attention', readyAt: null, reason: result.reason },
        step: { status: 'needs_attention' },
        event: 'step.needs_attention',
        payload: { reason: result.reason },
      };
    case 'failed':
      return {
        execution: { status: 'failed', currentNodeId: null, readyAt: null, reason: result.reason },
        step: { status: 'failed' },
        event: 'execution.failed',
        payload: { reason: result.reason },
      };
    case 'cancelled':
      return {
        execution: { status: 'cancelled', currentNodeId: null, readyAt: null },
        step: { status: 'cancelled' },
        event: 'execution.cancelled',
        payload: {},
      };
    case 'complete':
    case 'advance':
      return completed(run, result, now);
  }
}
export function shouldPublish(step: StepRow, result: Settlement) {
  return (
    result.kind !== 'wait' ||
    step.status !== 'waiting' ||
    (result.reference !== undefined && result.reference !== step.reference)
  );
}
