import { createHash } from 'node:crypto';
import type { GitHubRepositoryChange } from '../../../../shared/integrations/github/GitHubRepositoryChange.js';

export interface GitHubPullRequestSource {
  installationId: string;
  repositoryId: string;
}
export interface GitHubPullRequestObservation extends GitHubPullRequestSource {
  digest: string;
  payload: {
    repository: string;
    action: string;
    number: number;
    pullRequestId: string;
    headSha?: string;
    title: string;
    state: string;
  };
}
export const githubStreamKey = (source: GitHubPullRequestSource) =>
  ['github', 'pull_request', source.installationId, source.repositoryId].join('/');
const object = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
function identifier(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : undefined;
  if (typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value)) return value;
}
function identity(body: Record<string, unknown>) {
  const installationId = identifier(object(body.installation).id);
  const repository = object(body.repository);
  const repositoryId = identifier(repository.id);
  const name = repository.full_name;
  if (!installationId || !repositoryId || typeof name !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(name)) return;
  return { installationId, repositoryId, name };
}
/** Extract only the installed repository from a signed delivery relevant to PR state. */
export function githubRepositoryChange(event: string, value: unknown): GitHubRepositoryChange | undefined {
  const body = object(value);
  const source = identity(body);
  if (!source || !/^[\w-]{1,100}\/[\w.-]{1,140}$/.test(source.name)) return;
  let revision: unknown;
  if (event === 'pull_request' || event === 'pull_request_review') {
    const pull = object(body.pull_request);
    if (identifier(object(object(pull.base).repo).id) !== source.repositoryId || !identifier(pull.number)) return;
    revision = object(pull.head).sha;
  } else if (event === 'check_run' || event === 'check_suite') {
    revision = object(body[event]).head_sha;
  } else if (event === 'status') {
    revision = body.sha;
  } else if (event === 'push') {
    revision = body.after;
  }
  if (typeof revision !== 'string' || !/^[a-f0-9]{40}$/i.test(revision)) return;
  return { installationId: source.installationId, repositoryId: source.repositoryId, repository: source.name };
}

/** Derive only from the verified signed body. Delivery headers do not authenticate GAIA users. */
export function githubObservation(event: string, value: unknown): GitHubPullRequestObservation | undefined {
  if (event !== 'pull_request') return;
  const body = object(value),
    source = identity(body);
  const pr = object(body.pull_request),
    pullRequestId = identifier(pr.id);
  if (!source || !pullRequestId || identifier(object(object(pr.base).repo).id) !== source.repositoryId) return;
  if (typeof pr.number !== 'number' || !Number.isSafeInteger(pr.number) || pr.number < 1 || pr.number !== body.number)
    return;
  if (typeof body.action !== 'string' || !/^[a-z_]{1,40}$/.test(body.action)) return;
  if (typeof pr.title !== 'string' || typeof pr.state !== 'string') return;
  const headSha = object(pr.head).sha;
  return {
    installationId: source.installationId,
    repositoryId: source.repositoryId,
    digest: createHash('sha256').update(JSON.stringify(value)).digest('hex'),
    payload: {
      repository: source.name,
      action: body.action,
      number: pr.number,
      pullRequestId,
      ...(typeof headSha === 'string' && /^[a-f0-9]{40}$/.test(headSha) ? { headSha } : {}),
      title: pr.title.slice(0, 512),
      state: pr.state.slice(0, 32),
    },
  };
}
