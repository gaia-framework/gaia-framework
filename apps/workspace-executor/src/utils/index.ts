import { execFile, type ExecFileException } from 'node:child_process';
import path from 'node:path';
import { copyWorkspaceGitCommitPolicy, MAX_COMMIT_POLICY_BYTES } from './WorkspaceGitCommitPolicy.js';

export type GitExecFile = (
  executable: string,
  args: readonly string[],
  options: { cwd: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal },
  callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
) => void;

export const executeGitFile: GitExecFile = (executable, args, options, callback) => {
  execFile(executable, [...args], { ...options, encoding: 'utf8' }, callback);
};

export function gitHubAuthExtraHeader(token: string) {
  const base64 = Buffer.from(`x-access-token:${token}`).toString('base64');
  return `AUTHORIZATION: basic ${base64}`;
}

export async function mintGithubToken(
  backendHttpUrl: string,
  runToken: string,
  runId: string,
  purpose: "clone" | "push",
  repoUrl: string
) {
  const res = await fetch(`${trimTrailingSlashes(backendHttpUrl)}/workspaces/github/token`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${runToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ purpose, repoUrl, runId })
  });
  if (!res.ok) {
    throw new Error(`GitHub credential request failed with status ${res.status}`);
  }
  const result = await res.json() as { token?: unknown; expiresAt?: unknown };
  if (typeof result.token !== 'string' || result.token.length === 0) {
    throw new Error('GitHub credential response was invalid');
  }
  return {
    token: result.token,
    expiresAt: typeof result.expiresAt === 'string' ? result.expiresAt : undefined,
  };
}

export interface WorkspaceGitCommitPolicy {
  author: { name: string; email: string };
  committer: { name: string; email: string };
  coAuthor: { name: string; email: string };
  provenance: { runId: string; runUrl?: string };
}

export async function resolveGithubCommitPolicy(
  backendHttpUrl: string,
  runToken: string,
  runId: string,
  repoUrl: string,
  signal?: AbortSignal,
): Promise<WorkspaceGitCommitPolicy> {
  const res = await fetch(`${trimTrailingSlashes(backendHttpUrl)}/workspaces/github/commit-policy`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${runToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ repoUrl, runId }),
    signal,
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`GitHub commit policy request failed with status ${res.status}`);
  if (!res.body) throw new Error('GitHub commit policy response was invalid');
  const reader = res.body.getReader(), rows: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_COMMIT_POLICY_BYTES) throw new Error('GitHub commit policy response was invalid');
      rows.push(part.value);
    }
    signal?.throwIfAborted();
    return copyWorkspaceGitCommitPolicy(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(rows))));
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

export function maskGitToken(cmd: string): string {
  return cmd.replace(
    /(http\.extraheader="?AUTHORIZATION: basic )([A-Za-z0-9+/=]+)("?)/g,
    '$1[REDACTED]$3'
  )
    .replace(
      /(AUTHORIZATION:\s*basic\s+)([A-Za-z0-9+/=]+)/gi,
      '$1[REDACTED]'
    )
    .replace(/(https:\/\/)([^:]+):([^@]+)@/g, '$1$2:[REDACTED]@');
}


export function safeWorkspacePath(userPath: string, workspaceDir: string): string {
  // Remove leading slash to force relative path
  const relPath = userPath.replace(/^\/+/, '');
  const absPath = path.resolve(workspaceDir, relPath);
  if (!absPath.startsWith(workspaceDir)) {
    throw new Error("Path escapes workspace directory");
  }
  return absPath;
}

export function trimTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}
