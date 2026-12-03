export interface WorkspaceCommandResponse {
  id: string;
  action: string;
  success: boolean;
  payload?: unknown;
  error?: string;
}

export interface CompletedWorkspaceShellResponse extends WorkspaceCommandResponse {
  action: 'exec';
  payload: {
    stdout: string; stderr: string; exitCode: number | null; signal: string | null;
    timedOut: boolean; cancelled: boolean; stdoutTruncated: boolean; stderrTruncated: boolean;
  };
}

export function isCompletedWorkspaceShellResponse(value: unknown): value is CompletedWorkspaceShellResponse {
  if (!isObject(value) || typeof value.id !== 'string' || value.action !== 'exec'
    || typeof value.success !== 'boolean' || !isObject(value.payload)) return false;
  const result = value.payload;
  return typeof result.stdout === 'string' && typeof result.stderr === 'string'
    && (Number.isInteger(result.exitCode) || result.exitCode === null)
    && (typeof result.signal === 'string' || result.signal === null)
    && typeof result.timedOut === 'boolean' && typeof result.cancelled === 'boolean'
    && typeof result.stdoutTruncated === 'boolean' && typeof result.stderrTruncated === 'boolean';
}

/** JSON data survives both local and distributed routing without error sanitization. */
export interface WorkspaceShellCommandResult {
  kind: 'workspace_shell_result';
  response: CompletedWorkspaceShellResponse;
}

export function isWorkspaceShellCommandResult(value: unknown): value is WorkspaceShellCommandResult {
  return isObject(value) && value.kind === 'workspace_shell_result'
    && isCompletedWorkspaceShellResponse(value.response);
}

export function workspaceCommandOutput(requestPayload: unknown, response: WorkspaceCommandResponse): unknown {
  return response.action === 'exec' && isObject(requestPayload) && requestPayload.async === true
    ? { commandId: response.id, status: 'completed', response }
    : response.payload;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
