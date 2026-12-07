// Frozen first-release bundle for mixed-worker replay qualification.
import {
  CancellationScope,
  condition,
  continueAsNew,
  defineSignal,
  isCancellation,
  proxyActivities,
  setHandler,
  workflowInfo,
} from '@temporalio/workflow';
import type { TemporalProjectionActivities } from '../../../src/modules/workflows/application/TemporalProjectionActivities.js';

const activities = proxyActivities<Pick<TemporalProjectionActivities, 'loadPlan' | 'advance' | 'cancelExecution'>>({
  startToCloseTimeout: '2 minutes',
  retry: { initialInterval: '1 second', maximumInterval: '30 seconds' },
});
const wake = defineSignal('gaia.workflow.wake.v1');

export async function gaiaWorkflowV1(executionId: string, resumeAt?: string): Promise<void> {
  const plan = await activities.loadPlan(executionId);
  let current = resumeAt ?? plan.entry;
  let generation = 0;
  setHandler(wake, () => {
    generation++;
  });

  try {
    while (current) {
      const observed = generation;
      const step = await activities.advance(executionId, current);
      if (step.status === 'terminal') return;
      if (step.status === 'wait') {
        await condition(() => generation !== observed, step.afterMs);
      } else {
        const edge = plan.edges.find((candidate) => candidate.from === current && candidate.outcome === step.outcome);
        if (!edge) throw new Error('Published workflow has no edge for the recorded outcome');
        current = edge.to;
      }
      if (workflowInfo().continueAsNewSuggested) await continueAsNew<typeof gaiaWorkflowV1>(executionId, current);
    }
  } catch (error) {
    if (isCancellation(error)) await CancellationScope.nonCancellable(() => activities.cancelExecution(executionId));
    throw error;
  }
}
