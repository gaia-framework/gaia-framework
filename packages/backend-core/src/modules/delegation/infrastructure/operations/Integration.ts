import { z } from 'zod';
import type { ReleaseOperation } from '../../domain/ReleaseOperation.js';
import { sha } from '../release/GitHub.js';
import { revision } from '../release/Revision.js';
import { readiness } from '../release/Readiness.js';
import { changed, number, user, type Remote } from './Remote.js';

type Merge = Extract<ReleaseOperation, { kind: 'merge' }>;
const pull = z.object({
  number,
  state: z.string(),
  merged: z.boolean(),
  draft: z.boolean(),
  head: z.object({ sha, repo: user }),
  base: z.object({ ref: z.string(), sha, repo: user }),
  merge_commit_sha: sha.nullable(),
  merged_by: user.nullable(),
});
async function current(remote: Remote, t: Merge) {
  const pr = await remote.read('/pulls/' + t.number, pull);
  if (
    pr.number !== t.number ||
    pr.head.sha !== t.head ||
    pr.base.ref !== t.branch ||
    pr.base.repo.id !== remote.account.info.id ||
    pr.head.repo.id !== remote.account.info.id
  )
    throw changed();
  return pr;
}
export async function describeMerge(remote: Remote, t: Merge) {
  const pr = await current(remote, t);
  if (pr.draft || pr.merged || pr.state !== 'open' || pr.base.sha !== t.base) throw changed();
  return (
    'Merge PR #' +
    t.number +
    ' at ' +
    t.head +
    ' into ' +
    t.branch +
    ' at ' +
    t.base +
    ' with a merge commit. Requires current approval, resolved threads and passing required checks. May trigger publication.'
  );
}
export async function mergeBarrier(remote: Remote, t: Merge) {
  const result = await readiness(
    { kind: 'ready', repo: t.repo, number: t.number, head: t.head, base: t.base },
    remote.read,
    remote.account.token,
    remote.signal,
  );
  if (!result.done) return result.detail;
  await describeMerge(remote, t);
}
export async function merge(remote: Remote, t: Merge) {
  remote.beforeWrite = async () => {
    if (await mergeBarrier(remote, t)) throw changed();
  };
  const response = await remote.write(
    '/pulls/' + t.number + '/merge',
    'PUT',
    { sha: t.head, merge_method: 'merge' },
    z.object({ sha, merged: z.literal(true) }),
  );
  return response.sha;
}
export async function merged(remote: Remote, t: Merge) {
  const pr = await current(remote, t);
  if (!pr.merged || !pr.merge_commit_sha || String(pr.merged_by?.id) !== remote.account.authorId) return;
  const commit = pr.merge_commit_sha;
  const parents = await remote.read(
    '/git/commits/' + commit,
    z.object({ sha, parents: z.array(z.object({ sha })).length(2) }),
  );
  if (parents.sha !== commit || parents.parents[0].sha !== t.base || parents.parents[1].sha !== t.head)
    return;
  const result = await revision(
    { kind: 'merged', repo: t.repo, number: t.number, branch: t.branch, head: t.head, commit },
    remote.read,
  );
  if (result.done) return commit;
}
