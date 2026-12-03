import type { WorkspaceGitCommitPolicy } from './index.js';

export const MAX_COMMIT_POLICY_BYTES = 16 * 1024;

/** Only bounded public commit metadata may cross into the untrusted workload. */
export function copyWorkspaceGitCommitPolicy(input: unknown): WorkspaceGitCommitPolicy {
  const policy = object(input, ['author', 'committer', 'coAuthor', 'provenance']);
  const provenance = object(policy.provenance, ['runId', 'runUrl']);
  const runId = text(provenance.runId, 255);
  if (!/^[A-Za-z0-9._:-]+$/.test(runId)) invalid();
  let runUrl: string | undefined;
  if (provenance.runUrl !== undefined) {
    runUrl = text(provenance.runUrl, 2048);
    const url = new URL(runUrl);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) invalid();
  }

  return { author: identity(policy.author), committer: identity(policy.committer), coAuthor: identity(policy.coAuthor),
    provenance: { runId, ...(runUrl === undefined ? {} : { runUrl }) } };
}

function identity(input: unknown): { name: string; email: string } {
  const value = object(input, ['name', 'email']), name = text(value.name, 256), email = text(value.email, 320);
  if (/[<>]/.test(name) || !/^[^\s<>@]+@[^\s<>@]+$/.test(email)) invalid();
  return { name, email };
}

function text(value: unknown, maximum: number): string {
  if (typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > maximum || /[\x00-\x1f\x7f]/.test(value)) invalid();
  return value;
}

function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid();
  return value as Record<string, unknown>;
}

function invalid(): never { throw new Error('GitHub commit policy response was invalid'); }
