import { normalizeGitHubRepository, validateCommitMessage } from '../../actions/index.js';
import { copyWorkspaceGitCommitPolicy } from '../../utils/WorkspaceGitCommitPolicy.js';
import type { WorkspaceGitCommitPolicy } from '../../utils/index.js';

export const ISOLATED_GIT_COMMIT_ACTION = 'managed_git_commit';
export const ISOLATED_GIT_COMMIT_UNKNOWN = 'workspace_git_commit_outcome_unknown';
export interface LocalCommitRequest { repoUrl: string; message: string; cwd?: string }
export interface AuthorizedLocalCommit { version: 1; request: LocalCommitRequest; policy: WorkspaceGitCommitPolicy }

/** Caller intent contains no policy, identity, credentials or command options. */
export function copyLocalCommitRequest(input: unknown): LocalCommitRequest {
  const value = object(input, ['repoUrl', 'message', 'cwd']);
  if (typeof value.repoUrl !== 'string' || Buffer.byteLength(value.repoUrl) > 2048 || /[\x00-\x20\x7f]/.test(value.repoUrl)) invalid();
  const repoUrl = normalizeGitHubRepository(value.repoUrl), message = validateCommitMessage(value.message);
  if (value.cwd !== undefined && (typeof value.cwd !== 'string' || !value.cwd || value.cwd.length > 4096 || /[\x00-\x1f\x7f]/.test(value.cwd))) invalid();
  return { repoUrl, message, ...(value.cwd === undefined ? {} : { cwd: value.cwd as string }) };
}

export function copyAuthorizedLocalCommit(input: unknown): AuthorizedLocalCommit {
  const value = object(input, ['version', 'request', 'policy']);
  if (value.version !== 1) invalid();
  return { version: 1, request: copyLocalCommitRequest(value.request), policy: copyWorkspaceGitCommitPolicy(value.policy) };
}

function object(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) invalid();
  return input as Record<string, unknown>;
}

function invalid(): never { throw new Error('Isolated managed Git commit request is invalid'); }
