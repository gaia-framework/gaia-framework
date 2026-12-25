import { randomUUID } from 'node:crypto';
import { field, requireCode } from './Session.js';
import type { ApprovedRoutine } from './Routine.js';

interface Step {
  id: string;
  revision: string;
  after: string[];
  operation: string;
  state: 'waiting' | 'running' | 'passed' | 'failed' | 'blocked';
  taskId?: string;
  passedVersion?: number;
}

export interface Workflow {
  id: string;
  owner: string;
  grant: string;
  expires: number;
  state: 'running' | 'complete' | 'cancelled' | 'blocked';
  steps: Step[];
}

// Earlier dependencies only. This rules out cycles without changing the order the user approved.
export function planWorkflow(input: unknown, catalog: ApprovedRoutine[]) {
  requireCode(Array.isArray(input) && input.length >= 2 && input.length <= 8, 'Choose two to eight routines');
  const seen = new Set<string>();
  return input.map((item): Step => {
    const id = field(item?.id, 80);
    const routine = catalog.find((entry) => entry.id === id);
    requireCode(routine && routine.revision === item.revision, 'Review the current routine definitions', 409);
    requireCode(!seen.has(id), 'Choose distinct routines');
    const gates = item.after === undefined ? [] : item.after;
    requireCode(Array.isArray(gates) && gates.length < 8);
    const after: string[] = gates.map((key) => field(key, 80));
    if (routine.requiresPassing && !after.includes(routine.requiresPassing))
      after.push(routine.requiresPassing);
    requireCode(
      after.length === new Set(after).size && after.every((key) => seen.has(key)),
      'Select each prerequisite before its dependents',
    );
    seen.add(id);
    return { id, revision: routine.revision, after, state: 'waiting', operation: randomUUID() };
  });
}

export function workflowView(plan: Workflow) {
  return {
    id: plan.id,
    state: plan.state,
    steps: plan.steps.map(({ id, revision, after, state, taskId }) => ({
      id,
      revision,
      after,
      state,
      taskId,
    })),
  };
}

export function stopWorkflow(plan: Workflow, state: 'cancelled' | 'blocked') {
  plan.state = state;
  for (const step of plan.steps) {
    if (step.state === 'waiting') step.state = 'blocked';
  }
}
