import type { WorkspaceRunAppService } from '../../../../../shared/application/services/workspaces/WorkspaceRunAppService.js';
import type { RunLifecycleLookup } from '../../../../../shared/application/services/runs/RunLifecycleLookup.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import { WorkspaceGuiControlError, type WorkspaceGuiBinding } from '../../../domain/models/WorkspaceGuiControl.js';

/** One owner/Run check for GUI control, original-journal reads and input delivery. */
export async function requireWorkspaceGuiRunAuthority(workspaces: Pick<WorkspaceRunAppService, 'requireActiveRun'>,
  runs: RunLifecycleLookup, binding: WorkspaceGuiBinding): Promise<WorkspaceRun> {
  const workspace = await workspaces.requireActiveRun(binding.workspaceId, binding.userId, binding.parentRunId);
  assertWorkspace(workspace, binding);
  await requireWorkspaceGuiParentAuthority(runs, workspace);
  return workspace;
}

/** Shared live parent authority for human GUI control and authenticated executor traffic. */
export async function requireWorkspaceGuiParentAuthority(runs: RunLifecycleLookup | undefined, workspace: WorkspaceRun): Promise<void> {
  if (!runs || !workspace.parentRunId || !workspace.conversationId) throw new WorkspaceGuiControlError('authority_unavailable');
  const run = await runs.getRunState(workspace.parentRunId, workspace.userId);
  if (run?.status !== 'running' || run.cancelRequestedAt || run.conversationId !== workspace.conversationId) {
    throw new WorkspaceGuiControlError('authority_unavailable');
  }
}

function assertWorkspace(workspace: WorkspaceRun, binding: WorkspaceGuiBinding): void {
  if (!workspace.durable || workspace.gui !== true || workspace.generation !== binding.generation
    || workspace.id !== binding.workspaceId || workspace.userId !== binding.userId
    || workspace.parentRunId !== binding.parentRunId || !workspace.conversationId) throw new WorkspaceGuiControlError('authority_unavailable');
}
