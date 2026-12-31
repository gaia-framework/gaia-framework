import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { CodeError, requireCode, type Grant } from '../../../modules/code/domain/Session.js';
import { command } from '../../../modules/code/infrastructure/repository/RepositoryCommand.js';

export const maxBranches = 500;
export type StartingBranches = { branches: string[]; defaultBranch: string; truncated: boolean };
export function discoversBranches(grant: Grant) {
  return grant.interactive === true && grant.baseBranches?.includes('*') === true;
}

export function branchChoices(grant: Grant, refs: string[], truncated: boolean): StartingBranches {
  const allowed = grant.baseBranches ?? [];
  const names = new Set(refs.filter(name => validTaskBranch(name, grant.branch) &&
    (discoversBranches(grant) || allowed.includes(name))));
  const branches = [grant.branch, ...names];
  return { branches: branches.slice(0, maxBranches), defaultBranch: grant.branch,
    truncated: truncated || branches.length > maxBranches };
}

export async function managedBranches(grant: Grant) {
  requireCode(grant.source && isAbsolute(grant.source) && !grant.local, 'Repository unavailable', 403);
  try {
    const root = await realpath(grant.source);
    const refs = discoversBranches(grant) ? ['refs/heads/'] :
      [grant.branch, ...(grant.baseBranches ?? []).filter(name => validTaskBranch(name, grant.branch))]
        .slice(0, maxBranches + 1).map(name => 'refs/heads/' + name);
    const output = await command('git', ['--no-optional-locks', '-c', 'core.hooksPath=/dev/null',
      'for-each-ref', '--sort=refname', '--count=' + (maxBranches + 1), '--format=%(refname:strip=2)', '--', ...refs],
      root, undefined, AbortSignal.timeout(12000));
    const names = output.toString().split(/\r?\n/).filter(Boolean);
    return branchChoices(grant, names, names.length > maxBranches || (grant.baseBranches?.length ?? 0) > maxBranches);
  } catch {
    throw new CodeError(503, 'Unable to list starting branches. Check the repository on the host.');
  }
}
