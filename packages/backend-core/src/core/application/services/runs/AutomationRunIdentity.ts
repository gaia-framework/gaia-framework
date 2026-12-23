import { v5 as uuidv5 } from 'uuid';
import type { ContextScope } from '../../../domain/models/projects/ContextScope.js';
import type { Run } from '../../../domain/models/runs/Run.js';

export interface WatcherRunIdentity {
  contextScope?: ContextScope;
  watcherId: string;
  checkId: string;
  phase: 'evaluate' | 'deliver';
}

export interface WorkflowRunIdentity {
  teamId?: string;
  teamRevision?: number;
  contextScope: ContextScope;
  workflowRunId: string;
  stepId: string;
  operationId: string;
}

export type AutomationRunIdentity = WatcherRunIdentity | WorkflowRunIdentity;

export function automationChildRunId(ownerId: string, identity: AutomationRunIdentity): string {
  if ('operationId' in identity) {
    return uuidv5(
      JSON.stringify([ownerId, identity.workflowRunId, identity.stepId, identity.operationId]),
      '878be1e8-4862-4d88-81e8-4acbeb20c86f',
    );
  }
  return uuidv5(
    JSON.stringify([ownerId, identity.watcherId, identity.checkId, identity.phase]),
    'f7fa135b-01ba-4587-a56c-36787648c781',
  );
}

export function automationRunOrigin(identity: AutomationRunIdentity): Partial<Run> {
  if ('operationId' in identity) {
    return {
      origin: 'workflow',
      workflowRunId: identity.workflowRunId,
      workflowStepId: identity.stepId,
      workflowOperationId: identity.operationId,
    };
  }
  return { origin: 'watcher', watcherId: identity.watcherId, watcherCheckId: identity.checkId };
}

export function isMatchingAutomationRun(run: Run, identity: AutomationRunIdentity): boolean {
  if ('operationId' in identity) {
    return (
      run.origin === 'workflow' &&
      run.workflowRunId === identity.workflowRunId &&
      run.workflowStepId === identity.stepId &&
      run.workflowOperationId === identity.operationId
    );
  }
  return run.watcherId === identity.watcherId && run.watcherCheckId === identity.checkId;
}
