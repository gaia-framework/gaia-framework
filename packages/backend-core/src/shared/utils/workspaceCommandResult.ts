export interface WorkspaceCommandResponse {
  id: string;
  action: string;
  success: boolean;
  payload?: unknown;
  error?: string;
}

/** Only call after matching the completed journal's command ID, action and request hash.
 * Never forward free-form runner errors or infer that a push is safe to replay. */
export function managedGitRefusalMessage(response: WorkspaceCommandResponse): string | undefined {
  if ((response.action !== 'git_fetch' && response.action !== 'git_push') || response.success !== false
    || Object.keys(response).length !== 4
    || !['id', 'action', 'success', 'error'].every(field => Object.hasOwn(response, field))) return undefined;
  if (response.error === 'Isolated remote Git refused before effects') {
    return 'Managed Git remote operation was refused before effects.';
  }
  const fetchRequired = 'Remote branch objects unavailable. Run workspace_git_fetch before retrying the push.';
  if (response.action === 'git_push' && response.error === fetchRequired) return fetchRequired;
  return undefined;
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
