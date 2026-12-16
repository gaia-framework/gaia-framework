import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ReleaseOperation } from '../../domain/ReleaseOperation.js';
import { sha } from '../release/GitHub.js';
import { revision } from '../release/Revision.js';
import { changed, number, type Remote } from './Remote.js';

type Tagged = Extract<ReleaseOperation, { tag: string; id: number }>;
const object = z.object({ sha, type: z.string() });
const release = z.object({
  id: number,
  tag_name: z.string(),
  name: z.string().nullable(),
  body: z.string().nullable(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  assets: z
    .array(
      z.object({
        id: number,
        name: z.string(),
        state: z.literal('uploaded'),
        size: z.int().nonnegative(),
        digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      }),
    )
    .max(100),
});
export async function tag(remote: Remote, t: { tag: string; head: string }) {
  const result = await remote.read('/git/ref/tags/' + t.tag, z.object({ ref: z.string(), object }));
  if (result.ref !== 'refs/tags/' + t.tag) throw changed();
  let pointer = result.object;
  if (pointer.type === 'tag') {
    const data = await remote.read('/git/tags/' + pointer.sha, z.object({ sha, tag: z.string(), object }));
    if (data.sha !== pointer.sha || data.tag !== t.tag) throw changed();
    pointer = data.object;
  }
  if (pointer.type !== 'commit' || pointer.sha !== t.head) throw changed();
}

export async function publication(remote: Remote, t: Tagged, published = false) {
  const data = await remote.read('/releases/' + t.id, release);
  if (
    data.id !== t.id ||
    data.draft === published ||
    data.tag_name !== t.tag ||
    Boolean(data.published_at) !== published
  )
    throw changed();
  await tag(remote, t);
  const digest = createHash('sha256')
    .update(JSON.stringify([data.name, data.body, data.prerelease, data.assets]))
    .digest('hex');
  return (
    'Publish ' +
    (data.prerelease ? 'prerelease' : 'release') +
    ' draft ' +
    t.id +
    ' as ' +
    t.tag +
    ' at ' +
    t.head +
    ' with ' +
    (data.assets.length === 1 ? '1 asset' : data.assets.length + ' assets') +
    '. Ask GitHub to keep the current latest release. The first release may still appear as Latest. ' +
    'This can notify subscribers and start workflows. Review the draft in GitHub. Content SHA-256 ' +
    digest
  );
}
export async function publish(remote: Remote, t: Tagged) {
  const result = await remote.write(
    '/releases/' + t.id,
    'PATCH',
    // A draft update can lose its tag if the request omits it. Bind the approved revision too.
    { tag_name: t.tag, target_commitish: t.head, draft: false, make_latest: 'false' },
    release,
  );
  if (result.id !== t.id || result.tag_name !== t.tag || result.draft || !result.published_at)
    throw changed();
  return String(t.id);
}
export async function published(remote: Remote, t: Tagged, detail: string) {
  if (remote.identity + (await publication(remote, t, true)) !== detail) return;
  const proof = await revision({ kind: 'published', repo: t.repo, tag: t.tag, commit: t.head }, remote.read);
  if (proof.done) return String(t.id);
}
