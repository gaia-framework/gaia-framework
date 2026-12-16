import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Assignment, Step } from '../../domain/Assignment.js';
import { resolvedLabel } from '../../domain/ReleaseBindings.js';
import { operation, type ReleaseOperation } from '../../domain/ReleaseOperation.js';
import { sha } from '../release/GitHub.js';
import { changed, number, user, type Remote } from './Remote.js';
import { tag, publish } from './Publication.js';
import { revision } from '../release/Revision.js';
import { workflow, startRun, runState } from './Workflow.js';

type Sequence = Extract<ReleaseOperation, { tag: string }>;
type Target = { head: string; tag: string; repo: string };
const created = z.object({ ref: z.string(), object: z.object({ type: z.literal('commit'), sha }) });
const release = z.object({
  id: number,
  author: user,
  tag_name: z.string(),
  name: z.string(),
  body: z.string(),
  draft: z.boolean(),
  prerelease: z.literal(false),
  published_at: z.iso.datetime().nullable(),
  assets: z.array(z.unknown()).length(0),
});

export function linked(t: ReleaseOperation): t is Sequence & { head: `@${string}` } {
  return 'tag' in t && t.head.startsWith('@');
}

export async function previewSequence(remote: Remote, t: Sequence, label: string) {
  const target = t.tag + ' on the verified merge from step ' + t.head.slice(1);
  let detail: string;
  switch (t.kind) {
    case 'tag':
      await remote.requireAbsent('/git/ref/tags/' + t.tag);
      detail = 'Create a new tag ' + target + '. This can trigger release workflows.';
      break;
    case 'draft-release':
      await remote.requireAbsent('/releases/tags/' + t.tag);
      detail =
        'Create a private release draft for ' +
        target +
        '. Its title is the tag and its notes identify the exact merge. No assets.';
      break;
    case 'dispatch': {
      await remote.requireAbsent('/git/ref/heads/' + t.tag);
      const wf = await workflow(remote, t.id);
      detail =
        'Run ' +
        wf.path +
        ' (' +
        t.id +
        ') at ' +
        target +
        ' using default inputs. This may use secrets, spend Actions minutes or deploy.';
      break;
    }
    case 'publish':
      detail =
        'Publish only the unchanged draft created by step ' +
        label.split(' ')[2].slice(1) +
        ' for ' +
        target +
        '. This can notify subscribers and start workflows. The first release may appear as Latest.';
  }
  return { detail: remote.identity + detail };
}

function resolve(a: Assignment, s: Step, target: Sequence): Sequence {
  const fields = resolvedLabel(a.steps, s).split(' ');
  if (target.kind === 'tag' || target.kind === 'draft-release')
    return { ...target, head: sha.parse(fields[3]) };
  const exact = operation(fields.join(' '));
  if (!exact || !('tag' in exact) || exact.kind !== target.kind || !sha.safeParse(exact.head).success)
    throw changed();
  return exact;
}

function notes(a: Assignment, t: Target) {
  const marker = createHash('sha256')
    .update(JSON.stringify([a.id, t.repo, t.tag, t.head]))
    .digest('hex');
  return 'Release ' + t.tag + ' from verified merge ' + t.head + '.\n\n<!-- GAIA release ' + marker + ' -->';
}

async function verifyDraft(remote: Remote, a: Assignment, t: Target, id: number, draft: boolean) {
  await tag(remote, t);
  const data = await remote.read('/releases/' + id, release);
  if (
    data.id !== id ||
    data.tag_name !== t.tag ||
    data.name !== t.tag ||
    data.body !== notes(a, t) ||
    String(data.author.id) !== remote.account.authorId ||
    data.draft !== draft ||
    !!data.published_at === draft
  )
    throw changed();
}

async function createTag(remote: Remote, t: Target) {
  const path = '/git/ref/tags/' + t.tag;
  remote.beforeWrite = async () => {
    const commit = await remote.read('/git/commits/' + t.head, z.object({ sha }));
    if (commit.sha !== t.head) throw changed();
    await remote.requireAbsent(path);
  };
  const ref = 'refs/tags/' + t.tag;
  const value = await remote.write('/git/refs', 'POST', { ref, sha: t.head }, created);
  if (value.ref !== ref || value.object.sha !== t.head) throw changed();
  return t.head;
}

async function createDraft(remote: Remote, a: Assignment, t: Target) {
  remote.beforeWrite = async () => {
    await tag(remote, t);
    await remote.requireAbsent('/releases/tags/' + t.tag);
  };
  const row = await remote.write(
    '/releases',
    'POST',
    {
      tag_name: t.tag,
      target_commitish: t.head,
      name: t.tag,
      body: notes(a, t),
      draft: true,
      prerelease: false,
    },
    release,
  );
  if (
    !row.draft ||
    row.tag_name !== t.tag ||
    row.body !== notes(a, t) ||
    String(row.author.id) !== remote.account.authorId
  )
    throw changed();
  return String(row.id);
}

export async function runSequence(remote: Remote, a: Assignment, s: Step, template: Sequence) {
  if ((await previewSequence(remote, template, s.label)).detail !== s.detail) throw changed();
  const t = resolve(a, s, template);
  switch (t.kind) {
    case 'tag':
      return createTag(remote, t);
    case 'draft-release':
      return createDraft(remote, a, t);
    case 'dispatch':
      remote.beforeWrite = async () => {
        const wf = await workflow(remote, t.id);
        if (!s.detail.startsWith(remote.identity + 'Run ' + wf.path + ' (')) throw changed();
        await tag(remote, t);
        await remote.requireAbsent('/git/ref/heads/' + t.tag);
      };
      return startRun(remote, t);
    case 'publish':
      remote.beforeWrite = () => verifyDraft(remote, a, t, t.id, true);
      return publish(remote, t);
  }
}

// Recover a lost create response only from a unique owner-authored draft bearing
// this assignment's exact marker. The GitHub reader rejects truncated result sets.
export async function draftReceipt(remote: Remote, a: Assignment, s: Step, template: Sequence) {
  const target = resolve(a, s, template);
  if (target.kind !== 'draft-release') return;
  const candidates = await remote.read('/releases?per_page=100', z.array(z.unknown()).max(100));
  const matches = candidates.flatMap((value) => {
    const result = release.safeParse(value);
    if (!result.success) return [];
    const row = result.data;
    return row.draft &&
      row.tag_name === target.tag &&
      row.body === notes(a, target) &&
      String(row.author.id) === remote.account.authorId
      ? [row.id]
      : [];
  });
  if (matches.length !== 1) return;
  await verifyDraft(remote, a, target, matches[0], true);
  return String(matches[0]);
}

export async function inspectSequence(
  remote: Remote,
  a: Assignment,
  s: Step,
  id: string,
  template: Sequence,
) {
  const t = resolve(a, s, template);
  switch (t.kind) {
    case 'tag':
      if (id !== t.head) return 'unknown';
      await tag(remote, t);
      break;
    case 'dispatch':
      return runState(remote, t, id);
    case 'draft-release': {
      const index = a.steps.indexOf(s) + 1;
      const consumed = a.steps.some(
        (step) =>
          step.kind === 'publish' &&
          !!step.authorizedAt &&
          step.label.split(' ')[2] === '@' + index &&
          step.executionId === id,
      );
      await verifyDraft(remote, a, t, number.parse(Number(id)), !consumed);
      break;
    }
    case 'publish': {
      if (id !== String(t.id)) return 'unknown';
      await verifyDraft(remote, a, t, t.id, false);
      const proof = await revision(
        { kind: 'published', repo: t.repo, tag: t.tag, commit: t.head },
        remote.read,
      );
      if (!proof.done) return 'unknown';
    }
  }
  return 'completed';
}
