import { validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { requireCode, type Task, type Grant } from '../../../modules/code/domain/Session.js';
import { groupTargets } from './RelatedRepositories.js';

export function workspaceOptions(grant: Grant, grants: Grant[], paired: boolean) {
  const accessModes = ['read', 'workspace'];
  if (paired && grant.interactive && grant.allowFullAccess === true) accessModes.push('full');
  const branches = grant.local ? [] : (grant.baseBranches ?? []).filter(name =>
    typeof name === 'string' && validTaskBranch(name, grant.branch));
  return {
    accessModes, baseBranches: [...new Set([grant.branch, ...branches])],
    relatedTargetIds: groupTargets(grant, grants).map(target => target.id),
  };
}

export function taskOptions(input: Record<string, unknown>, grant: Grant, grants: Grant[], paired: boolean, discovered?: readonly string[]) {
  const { accessMode, baseBranch, additionalTargetIds } = input;
  const options = workspaceOptions(grant, grants, paired);
  requireCode(accessMode === undefined || (typeof accessMode === 'string' && options.accessModes.includes(accessMode)),
    'Access mode unavailable for this computer.', 403);
  requireCode(baseBranch === undefined || (typeof baseBranch === 'string' && (discovered ?? options.baseBranches).includes(baseBranch)),
    'Starting branch unavailable.', 422);
  requireCode(additionalTargetIds === undefined || (Array.isArray(additionalTargetIds) &&
    additionalTargetIds.length <= 15 && new Set(additionalTargetIds).size === additionalTargetIds.length &&
    additionalTargetIds.every(id => typeof id === 'string' && options.relatedTargetIds.includes(id))),
    'Choose up to 15 other approved repositories.', 403);
  return { accessMode: accessMode as Task['accessMode'], baseBranch: baseBranch ?? grant.branch,
    additionalTargetIds: additionalTargetIds as string[] | undefined };
}

export function allowedTargets(task: Task, primary: Grant, grants: Grant[]) {
  return groupTargets(primary, grants).filter(target => task.additionalTargetIds?.includes(target.id) ?? true);
}

export function checkMode(task: Task, kind: string, input: Record<string, unknown>) {
  if (task.accessMode === 'read') {
    requireCode(!input.agentEdits && !input.delegation && !input.allowDebug && !input.permissions &&
      ['create', 'turns', 'queue', 'steer', 'stop', 'actions'].includes(kind) && (kind !== 'actions' || input.action === 'comment'),
      'This session is read-only.', 403);
  }
}

export const readActions = new Set(['list', 'read', 'diff', 'ask', 'askGroup', 'progress', 'pollAnswer', 'report',
  'github_list', 'repository_list', 'repository_start', 'repository_status', 'repository_followup', 'github_status', 'github_review']);
