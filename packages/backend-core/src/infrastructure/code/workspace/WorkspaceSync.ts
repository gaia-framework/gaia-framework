import { field, requireCode, type Grant } from '../../../modules/code/domain/Session.js';
import { GithubSyncError } from '../../../modules/code/infrastructure/repository/GithubSync.js';
import type { GithubRepositoryReader } from '../../../modules/code/infrastructure/repository/GithubPublication.js';
import type { Repository } from '../../../modules/code/infrastructure/repository/Repository.js';
import type { LocalRepository } from './LocalRepository.js';

type SyncRequest = Record<string, unknown> & {
  operation: 'fetch' | 'pull' | 'rebase' | 'merge';
  source?: 'github' | 'host';
  apply?: boolean;
  checkGithub?: boolean;
};

export function syncRequest(content: string): SyncRequest {
  const request = JSON.parse(field(content, 20000));
  requireCode(request && ['fetch', 'pull', 'merge', 'rebase'].includes(request.operation));
  requireCode(request.source === undefined || request.source === 'host' || request.source === 'github');
  requireCode(request.apply === undefined || typeof request.apply === 'boolean');
  requireCode(request.checkGithub === undefined || typeof request.checkGithub === 'boolean');
  requireCode(!request.checkGithub || (request.operation === 'fetch' && !request.apply && request.source !== 'github'),
    'Compare GitHub with a host fetch preview only.', 409);
  if (request.source === 'github') {
    requireCode(Object.keys(request).every(key =>
      ['operation', 'source', 'apply', 'expectedBase', 'resolutions', 'choices', 'checkGithub'].includes(key)));
    requireCode(request.operation !== 'merge' && !(request.operation === 'fetch' && request.apply));
    requireCode(!request.apply || typeof request.expectedBase === 'string', 'Preview GitHub before applying.', 409);
  }
  return request;
}

type Context = {
  repo: Repository | LocalRepository;
  grant: Grant;
  verify: () => Promise<void>;
  reader: () => GithubRepositoryReader;
  signal: AbortSignal;
};

async function directSync(request: SyncRequest, context: Context) {
  const { repo, grant, signal, verify } = context;
  const reader = context.reader();
  const head = await reader.startingCommit();
  await verify();
  const info = { sourceKind: 'github', sourceBranch: grant.branch, githubChecked: true, githubHead: head };
  const changed = { sourceKind: 'github', sourceBranch: grant.branch, status: 'source-changed', ready: false,
    next: 'The GitHub branch changed. Preview again and review any new conflicts before applying.' };
  if (request.expectedBase !== undefined && request.expectedBase !== head) return changed;
  const confirm = async () => {
    await verify();
    if (request.apply) {
      if (await reader.startingCommit() !== head) throw new GithubSyncError('source-changed');
      await verify();
    }
  };
  try {
    const result = await repo.sync(request.operation, request, confirm, { head, reader, signal });
    if (!request.apply) await verify();
    return { ...result, ...info };
  } catch (error) {
    if (!(error instanceof GithubSyncError)) throw error;
    await verify();
    if (error.kind === 'source-changed') return changed;
    return { ...info, status: error.kind, ready: false, next: error.message };
  }
}

export async function syncFromSource(request: SyncRequest, context: Context) {
  const { grant, repo, verify } = context;
  if ((request.source === 'github' || request.checkGithub) && !grant.github?.paired) {
    return { status: 'denied', ready: false, githubChecked: false,
      next: 'This checkout does not permit GitHub reads from the paired session. Do not substitute the local branch.' };
  }
  if (request.source === 'github') return directSync(request, context);
  const hostedSource = grant.managedRepositoryId ? 'managed-import' : 'server-branch';
  const source = { sourceKind: grant.local ? 'local-branch' : hostedSource, sourceBranch: grant.branch };
  const result = await repo.sync(request.operation, request, verify);
  if (!request.checkGithub) return { ...result, ...source, githubChecked: false };
  await verify();
  const githubHead = await context.reader().startingCommit();
  await verify();
  const comparison = { ...result, ...source, githubChecked: true, githubHead, matchesGithub: result.source === githubHead };
  if (!comparison.matchesGithub) return { ...comparison, ready: false, status: 'source-mismatch' };
  return comparison;
}
