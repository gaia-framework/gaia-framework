import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { RunApprovalJsonValue } from '../../../src/core/domain/models/runs/RunApproval.js';

export type FullRunFaultScenario = 'workspace-fault-before' | 'workspace-fault-active' | 'workspace-fault-completed';

export function isWorkspaceFault(scenario: string): scenario is FullRunFaultScenario {
  return scenario.startsWith('workspace-fault-');
}

export async function waitAtFaultBoundary(state: { scenario: string; next: number }, runId: string, signal?: AbortSignal | null) {
  const boundary = state.scenario === 'workspace-fault-before' ? 1 : 2;
  if (!isWorkspaceFault(state.scenario) || state.next !== boundary) return;
  assert.equal(process.env.GAIA_RUN_FULL_RUN_FAULT_ACCEPTANCE, 'true');
  process.send?.({ kind: 'boundary', runId });
  await delay(120_000, undefined, { signal: signal ?? undefined });
  throw new Error('Fault scenario must be cancelled at its controlled boundary');
}

export function workspaceFaultCall(state: { next: number; scenario: string; workspaceId?: string }): { name: string; arguments: RunApprovalJsonValue } {
  if (state.next === 0) return { name: 'workspace_run_start', arguments: {} };
  assert(state.workspaceId);
  const command = state.scenario === 'workspace-fault-active'
    ? 'echo effect >> fault-effect.txt; while [ ! -f fault-release ]; do sleep 0.1; done; echo finished >> fault-finished.txt'
    : 'echo effect >> fault-effect.txt; echo finished >> fault-finished.txt';
  return { name: 'workspace_exec', arguments: { runId: state.workspaceId,
    command: state.next === 1 ? command : 'echo unexpected >> fault-unexpected.txt' } };
}
