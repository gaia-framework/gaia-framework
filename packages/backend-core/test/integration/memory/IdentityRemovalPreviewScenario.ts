import assert from 'node:assert/strict';
import type { Knex } from 'knex';
import type { KnexIdentityRepository } from '../../../src/core/infrastructure/persistence/repositories/identity/KnexIdentityRepository.js';
import {
  PERSONAL_CONTEXT_SCOPE,
  type ContextScope,
} from '../../../src/core/domain/models/projects/ContextScope.js';

type Source = (
  text: string,
  assistantId: string | null,
  projectId: string | null,
) => Promise<{ messageId: string }>;

export async function verifyIdentityRemovalPreview(db: Knex, repo: KnexIdentityRepository, source: Source) {
  const atlas = { userId: 'owner', assistantId: 'atlas' };
  const gaia = { userId: 'owner', assistantId: null };
  const lesson = 'I leave more space between technical details.';
  const scopes: ContextScope[] = [PERSONAL_CONTEXT_SCOPE];
  for (const id of ['archive-a', 'archive-b']) {
    await db('projects').insert({ id, userId: 'owner', memoryMode: 'project-only' });
    scopes.push({ version: 1, mode: 'project-only', projectId: id });
  }
  const insert = async (
    n: number,
    assistantId: string | null,
    projectId: string | null,
    content = lesson,
  ) => {
    const id = '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const evidence = 'I tried a pause during rehearsal number ' + n + '.';
    const { messageId } = await source(evidence, assistantId, projectId);
    await db('adaptive_entries').insert({
      id,
      messageId,
      content,
      evidence,
      kind: 'lesson',
      author: 'identity',
      contentHash: id,
      revision: 1,
      pinned: true,
      retired: false,
      recordedAt: 1000 - n,
    });
    return id;
  };
  // Lexical ID order deliberately differs from the profile's representative order.
  const canonical = await insert(1, 'atlas', null);
  const duplicate = await insert(2, 'atlas', null);
  const first = await insert(3, 'atlas', 'archive-a');
  const second = await insert(4, 'atlas', 'archive-b');
  const firstCopy = await repo.share(atlas, first, 1);
  const secondCopy = await repo.share(atlas, second, 1);
  for (const copy of [firstCopy, secondCopy]) await repo.edit(gaia, copy.id, { revision: 1, pinned: true });
  await insert(5, null, 'archive-b', secondCopy.content);

  assert.deepEqual((await repo.impact(atlas, duplicate)).affectedTendencies, []);
  const memberships = async () =>
    Promise.all([atlas, gaia].flatMap((subject) => scopes.map((scope) => repo.profile(subject, scope))));
  const before = await memberships();
  const predicted = await repo.impact(atlas);
  await repo.reset(atlas);
  const after = await memberships();
  const lost = before.flatMap((rows, index) =>
    rows.filter(
      (row) => !after[index].some((current) => current.kind === row.kind && current.content === row.content),
    ),
  );
  const sortIds = (values: string[]) => values.sort((a, b) => a.localeCompare(b));
  const ids = (rows: { id: string }[]) => sortIds(rows.map((row) => row.id));
  assert.deepEqual(ids(lost), sortIds([canonical, first, second, firstCopy.id]));
  assert.deepEqual(ids(predicted.affectedTendencies), ids(lost));
  assert.equal(predicted.affectedTendenciesTruncated, false);
}
