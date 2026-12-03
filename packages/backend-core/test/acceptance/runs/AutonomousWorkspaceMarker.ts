import type { WorkspaceRun } from '../../../src/shared/domain/models/workspaces/WorkspaceRun.js';

interface WorkspaceMarkerAccess {
  getWorkspace(): Promise<WorkspaceRun>;
  readText(runnerId: string, path: string): Promise<string | undefined>;
}

interface WorkspaceMarker {
  readonly workspace: WorkspaceRun;
  readonly text?: string;
}

/** Observe only the current Run's active generation; lifecycle transitions are not marker failures. */
export async function readAutonomousWorkspaceMarker(
  runId: string,
  path: string,
  access: WorkspaceMarkerAccess,
): Promise<WorkspaceMarker> {
  const workspace = await access.getWorkspace();
  if (!isActiveForRun(workspace, runId)) return { workspace };

  let text: string | undefined;
  try {
    text = await access.readText(workspace.runnerId, path);
  } catch (error) {
    if (isDisappearedRunner(error, workspace.runnerId)) return { workspace };
    throw error;
  }

  const current = await access.getWorkspace();
  return isActiveForRun(current, runId) && current.runnerId === workspace.runnerId
    && current.generation === workspace.generation && current.id === workspace.id && current.userId === workspace.userId
    ? { workspace: current, text } : { workspace: current };
}

function isActiveForRun(workspace: WorkspaceRun, runId: string): workspace is WorkspaceRun & { runnerId: string } {
  return workspace.status === 'running' && workspace.parentRunId === runId && Boolean(workspace.runnerId);
}

function isDisappearedRunner(error: unknown, runnerId: string): boolean {
  if (!(error instanceof Error)) return false;

  return [`container ${runnerId} is not running`, `No such container: ${runnerId}`]
    .some(detail => error.message.trimEnd().endsWith(`Error response from daemon: ${detail}`));
}
