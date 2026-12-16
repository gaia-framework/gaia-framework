import { z } from 'zod';
import type { ReleaseOperation } from '../../domain/ReleaseOperation.js';
import { sha } from '../release/GitHub.js';
import { tag } from './Publication.js';
import { changed, number, user, type Remote } from './Remote.js';

type Dispatch = Extract<ReleaseOperation, { kind: 'dispatch' }>;
type Retry = Extract<ReleaseOperation, { kind: 'rerun' }>;
const run = z.object({
  id: number,
  head_sha: sha,
  workflow_id: number,
  run_attempt: number,
  event: z.string(),
  head_branch: z.string().nullable(),
  repository: user,
  head_repository: user.nullable(),
  triggering_actor: user,
  status: z.string(),
  conclusion: z.string().nullable(),
});
async function snapshot(remote: Remote, id: number, head: string) {
  const data = await remote.read('/actions/runs/' + id, run);
  if (
    data.id !== id ||
    data.head_sha !== head ||
    data.repository.id !== remote.account.info.id ||
    data.head_repository?.id !== remote.account.info.id
  )
    throw changed();
  return data;
}

export async function workflow(remote: Remote, id: number) {
  const wf = await remote.read(
    '/actions/workflows/' + id,
    z.object({
      id: number,
      path: z.string().regex(/^\.github\/workflows\/[a-zA-Z0-9_. -]+\.ya?ml$/),
      state: z.literal('active'),
    }),
  );
  if (wf.id !== id) throw changed();
  return wf;
}

export async function describeDispatch(remote: Remote, t: Dispatch) {
  const wf = await workflow(remote, t.id);
  await tag(remote, t);
  // GitHub accepts a shorthand ref. Reject a tag with a same-named branch.
  await remote.requireAbsent('/git/ref/heads/' + t.tag);
  return (
    'Run ' +
    wf.path +
    ' (' +
    t.id +
    ') once at tag ' +
    t.tag +
    ' on ' +
    t.head +
    ' with its default inputs. This can use secrets, spend Actions minutes and publish or deploy.'
  );
}

export async function describeRetry(remote: Remote, t: Retry) {
  const row = await snapshot(remote, t.id, t.head);
  if (row.status !== 'completed' || row.conclusion !== 'failure' || row.run_attempt !== t.attempt)
    throw changed();
  return (
    'Rerun failed jobs and dependents in GitHub Actions run ' +
    t.id +
    ' (workflow ' +
    row.workflow_id +
    ', attempt ' +
    t.attempt +
    ') on ' +
    t.head +
    '. Prior failure retained. May repeat side effects and incur costs.'
  );
}

export async function startRun(remote: Remote, t: Dispatch | Retry) {
  if (t.kind === 'rerun') {
    await remote.write('/actions/runs/' + t.id + '/rerun-failed-jobs', 'POST', {}, z.unknown());
    return String(t.id);
  }
  const response = await remote.write(
    '/actions/workflows/' + t.id + '/dispatches',
    'POST',
    { ref: t.tag, inputs: {} },
    z.object({ workflow_run_id: number }),
  );
  return String(response.workflow_run_id);
}

export async function runState(remote: Remote, t: Dispatch | Retry, id: string) {
  if (!/^[1-9]\d{0,14}$/.test(id)) return 'unknown';
  const row = await snapshot(remote, Number(id), t.head);
  if (t.kind === 'rerun') {
    if (row.id !== t.id || row.run_attempt !== t.attempt + 1) return 'unknown';
  } else if (
    row.workflow_id !== t.id ||
    row.event !== 'workflow_dispatch' ||
    row.head_branch !== t.tag ||
    row.run_attempt !== 1
  )
    return 'unknown';
  if (String(row.triggering_actor.id) !== remote.account.authorId) return 'unknown';
  if (row.status !== 'completed') return 'running';
  return row.conclusion === 'success' ? 'completed' : 'failed';
}
