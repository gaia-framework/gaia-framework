import { WorkflowError, type WorkflowDefinition } from '../domain/Workflow.js';
import { childLimits, childTargets } from '../domain/WorkflowChildren.js';
import type { WorkflowRepository } from '../domain/WorkflowRepository.js';

export async function validateVersionReferences(
  repo: WorkflowRepository,
  owner: string,
  workflowId: string,
  projectId: string | null,
  definition: WorkflowDefinition,
): Promise<void> {
  let visited = 0;
  const pending = [{ definition, path: [workflowId] }];
  const cache = new Map<string, WorkflowDefinition>();
  while (pending.length) {
    if (++visited > childLimits.descendants)
      throw new WorkflowError(422, 'workflow_definition_limit', 'Nested workflow exceeds the definition budget');
    const current = pending.pop()!;
    for (const target of childTargets(current.definition)) {
      if (current.path.includes(target.workflowId))
        throw new WorkflowError(422, 'workflow_recursive_reference', 'Nested workflow references would form a cycle');
      if (current.path.length > childLimits.depth)
        throw new WorkflowError(422, 'workflow_depth_exceeded', 'Subworkflow nesting exceeds the deployment limit');
      const key = JSON.stringify([target.workflowId, target.version]);
      let child = cache.get(key);
      if (!child) {
        const workflow = await repo.get(owner, target.workflowId);
        if (!workflow || workflow.projectId !== projectId || workflow.status !== 'active')
          throw new WorkflowError(422, 'workflow_child_unavailable', 'Child workflow is unavailable in this scope');
        const version = await repo.version(owner, target.workflowId, target.version);
        if (!version)
          throw new WorkflowError(422, 'workflow_child_version_missing', 'Choose a published child workflow version');
        child = version.definition;
        cache.set(key, child);
      }
      pending.push({ definition: child, path: [...current.path, target.workflowId] });
      if (pending.length > childLimits.descendants)
        throw new WorkflowError(422, 'workflow_definition_limit', 'Nested workflow exceeds the definition budget');
    }
  }
}
