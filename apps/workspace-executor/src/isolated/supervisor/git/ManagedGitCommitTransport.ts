import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import type { WorkspaceActionTransport } from '../../../runtime/WorkspaceActionTransport.js';
import { resolveGithubCommitPolicy } from '../../../utils/index.js';
import { copyWorkspaceGitCommitPolicy } from '../../../utils/WorkspaceGitCommitPolicy.js';
import { copyLocalCommitRequest, ISOLATED_GIT_COMMIT_ACTION, ISOLATED_GIT_COMMIT_UNKNOWN } from '../../protocol/ManagedGitCommit.js';

/** Resolves authority in the supervisor. Only public policy and original caller intent leave it. */
export class ManagedGitCommitTransport implements WorkspaceActionTransport {
  constructor(private readonly workload: WorkspaceActionTransport,
    private readonly readPolicy: typeof resolveGithubCommitPolicy = resolveGithubCommitPolicy) { }

  async handleMessage(request: ActionRequest, context: { env: ActionEnvironment; sendResp: (response: ActionResponse) => void }): Promise<void> {
    if (request.action === ISOLATED_GIT_COMMIT_ACTION) {
      this.fail(request, context, 'Internal workload action is reserved');
      return;
    }
    if (request.action !== 'git_commit') return this.workload.handleMessage(request, context);
    let payload;
    try {
      context.env.abortSignal?.throwIfAborted();
      const intent = copyLocalCommitRequest(request.payload), { backendHttpUrl, runId, runToken } = context.env;
      if (!backendHttpUrl || !runId || !runToken) throw new Error('Current Run authority is unavailable');
      const policy = copyWorkspaceGitCommitPolicy(await this.readPolicy(backendHttpUrl, runToken, runId, intent.repoUrl, context.env.abortSignal));
      context.env.abortSignal?.throwIfAborted();
      payload = { version: 1 as const, request: intent, policy };
    } catch {
      this.fail(request, context, 'Workspace managed commit authorization was refused');
      return;
    }
    await this.workload.handleMessage({ id: request.id, action: ISOLATED_GIT_COMMIT_ACTION, payload }, {
      env: context.env,
      sendResp: response => {
        if (response.id !== request.id || response.action !== ISOLATED_GIT_COMMIT_ACTION) throw new Error('Managed commit response identity differs');
        if (response.error === ISOLATED_GIT_COMMIT_UNKNOWN) throw new Error('Isolated managed commit outcome is unknown');
        context.sendResp(copyCommitResult(response, request));
      }
    });
  }

  private fail(request: ActionRequest, context: { sendResp: (response: ActionResponse) => void }, error: string): void {
    context.sendResp({ id: request.id, action: request.action, success: false, error });
  }
}

/** A workload result is reported local command data, never policy, identity or credential authority. */
function copyCommitResult(response: ActionResponse, request: ActionRequest): ActionResponse {
  if (typeof response.success !== 'boolean' || Object.keys(response).some(key => !['id', 'action', 'success', 'payload', 'error'].includes(key))) unknown();
  if (!response.success) {
    if (response.payload !== undefined || typeof response.error !== 'string' || Buffer.byteLength(response.error) > 8192) unknown();
    return { id: request.id, action: request.action, success: false, error: response.error };
  }
  const payload = response.payload;
  if (response.error !== undefined || !payload || typeof payload !== 'object' || Array.isArray(payload)
    || Object.keys(payload).some(key => !['stdout', 'stderr', 'exitCode', 'success'].includes(key))) unknown();
  const result = payload as Record<string, unknown>;
  if (result.success !== true || result.exitCode !== 0 || typeof result.stdout !== 'string' || typeof result.stderr !== 'string'
    || Buffer.byteLength(result.stdout) > 1_048_576 || Buffer.byteLength(result.stderr) > 1_048_576) unknown();

  return {
    id: request.id, action: request.action, success: true,
    payload: { stdout: result.stdout, stderr: result.stderr, exitCode: 0, success: true }
  };
}

function unknown(): never { throw new Error('Isolated managed commit outcome is unknown'); }
