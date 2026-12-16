import { z } from 'zod';
import type { ReleaseGate } from '../../domain/ReleaseGate.js';
import { type Read, type Result, sha, unsupported, unverified, verified } from './GitHub.js';

type Target = Exclude<ReleaseGate, { kind: 'ready' | 'dependency' | 'provenance' }>;
const revisionRef = z.object({ sha });
const branch = z.object({ name: z.string(), commit: revisionRef });
const comparison = z.object({
  status: z.string(),
  ahead_by: z.int().nonnegative(),
  behind_by: z.int().nonnegative(),
  base_commit: revisionRef,
  merge_base_commit: revisionRef,
});

async function contains(read: Read, name: string, commit: string) {
  const current = async () => {
    const value = await read('/branches/' + encodeURIComponent(name), branch);
    if (value.name !== name) throw unsupported();
    return value.commit.sha;
  };
  const tip = await current();
  if (tip === commit) return true;
  // Compare immutable OIDs. A moving branch is never evidence for an earlier read.
  const summary = await read('/compare/' + commit + '...' + tip + '?per_page=1', comparison);
  if (
    summary.status !== 'ahead' ||
    summary.base_commit.sha !== commit ||
    summary.merge_base_commit.sha !== commit
  )
    return false;
  return summary.behind_by === 0 && summary.ahead_by > 0 && (await current()) === tip;
}

const pull = z.object({
  number: z.int().positive(),
  state: z.string(),
  merged: z.boolean(),
  merged_at: z.iso.datetime().nullable(),
  merge_commit_sha: sha.nullable(),
  head: revisionRef,
  base: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }) }),
});
const mergeCommit = z.object({ sha, parents: z.array(revisionRef) });

async function merged(target: Extract<Target, { kind: 'merged' }>, read: Read) {
  const { number, repo, head, commit, branch: base } = target;
  const pr = await read('/pulls/' + number, pull);
  if (pr.number !== number || pr.base.repo.full_name.toLowerCase() !== repo.toLowerCase())
    throw unsupported();
  if (pr.head.sha !== head || pr.base.ref !== base)
    return unverified('Head or target branch changed. Review the pull request revision and destination.');
  if (!pr.merged || pr.state !== 'closed' || !pr.merged_at)
    return unverified('Merge this exact revision in GitHub after approvals. GAIA will recheck the merge.');
  if (pr.merge_commit_sha !== commit)
    return unverified('The reported merge commit differs from the requested revision. Review the plan.');
  const result = await read('/git/commits/' + commit, mergeCommit);
  if (result.sha !== commit || result.parents.length !== 2 || result.parents[1]?.sha !== head)
    return unverified(
      'A two-parent merge commit with this exact PR head is required. Check the merge method.',
    );
  if (!(await contains(read, base, commit)))
    return unverified('The target branch no longer proves this merge. Check its history on GitHub.');
  return verified('PR head ' + head + ' merged as ' + commit + ' and verified on the target branch.');
}

const job = z.object({
  id: z.int().positive(),
  name: z.string(),
  head_sha: sha,
  app: z.object({ slug: z.string() }).nullable(),
  status: z.string(),
  conclusion: z.string().nullable(),
  completed_at: z.iso.datetime().nullable(),
});
const jobs = z.object({ total_count: z.int().nonnegative(), check_runs: z.array(job).max(100) });

async function build(target: Extract<Target, { kind: 'build' }>, read: Read) {
  const path =
    '/commits/' +
    target.commit +
    '/check-runs?filter=latest&per_page=100&check_name=' +
    encodeURIComponent(target.check);
  const latest = async () => {
    const page = await read(path, jobs);
    if (page.total_count !== page.check_runs.length) throw unsupported();
    const runs = page.check_runs.filter((run) => run.name === target.check);
    if (runs.length !== 1) return;
    const [run] = runs;
    if (run.head_sha !== target.commit || run.app?.slug !== 'github-actions') return;
    if (run.status === 'completed' && run.conclusion === 'success' && run.completed_at) return run;
  };
  const run = await latest();
  if (!run)
    return unverified(
      'Run the named GitHub Actions job on the pinned commit. One successful result is required.',
    );
  const current = await latest();
  if (run.id !== current?.id || run.completed_at !== current.completed_at)
    return unverified('The build changed or restarted. Wait for the latest run.');
  return verified(
    'GitHub Actions check run ' + run.id + ' passed on ' + target.commit + ' at ' + run.completed_at + '.',
  );
}

const tagObject = z.object({ sha, type: z.string() });
const tagRef = z.object({ ref: z.string(), object: tagObject });
const annotated = z.object({ sha, tag: z.string(), object: tagObject });
const release = z.object({
  id: z.int().positive(),
  tag_name: z.string(),
  draft: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  html_url: z.string(),
});

async function published(target: Extract<Target, { kind: 'published' }>, read: Read) {
  const { repo, tag, commit } = target;
  const path = '/releases/tags/' + encodeURIComponent(tag);
  const ref = '/git/ref/tags/' + encodeURIComponent(tag);
  const expected = 'https://github.com/' + repo + '/releases/tag/' + tag;
  const result = await read(path, release);
  if (result.tag_name !== tag || result.html_url.toLowerCase() !== expected.toLowerCase())
    throw unsupported();
  if (result.draft || !result.published_at || Date.parse(result.published_at) > Date.now())
    return unverified(
      'Publish the release on GitHub. Drafts and unpublished tags cannot satisfy this check.',
    );
  const first = await read(ref, tagRef);
  if (first.ref !== 'refs/tags/' + tag) throw unsupported();
  let object = first.object;
  if (object.type === 'tag') {
    const data = await read('/git/tags/' + object.sha, annotated);
    if (data.tag !== tag || data.sha !== object.sha) throw unsupported();
    object = data.object;
  }
  if (object.type !== 'commit' || object.sha !== commit)
    return unverified('The release tag must resolve to the exact requested commit. Review tag history.');
  const current = await read(path, release);
  const last = await read(ref, tagRef);
  if (JSON.stringify(result) !== JSON.stringify(current) || JSON.stringify(first) !== JSON.stringify(last))
    return unverified('The release or tag changed during verification. Check again.');
  return verified(
    'GitHub release ' +
      result.id +
      ' was published at ' +
      result.published_at +
      ' with a tag pinned to ' +
      commit +
      '.',
  );
}

export async function revision(target: Target, read: Read): Promise<Result> {
  switch (target.kind) {
    case 'merged':
      return merged(target, read);
    case 'published':
      return published(target, read);
    case 'build':
      return build(target, read);
    case 'sync': {
      if (!(await contains(read, target.branch, target.commit)))
        return unverified('Sync the requested revision on GitHub and verify the target branch history.');
      return verified('The target branch contains commit ' + target.commit + '.');
    }
  }
}
