import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { git, packReview } from '../code/Grant.js';

test('export only a linear task range, including tasks based on a merged branch', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'gaia-agent-publish-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  await git(folder, ['init', '--bare', '-q']);
  const tree = (await git(folder, ['mktree'])).trim();
  const commit = async (message: string, ...parents: string[]) =>
    (await git(folder, ['commit-tree', tree, '-m', message, ...parents.flatMap(parent => ['-p', parent])])).trim();
  const base = await commit('start');
  const left = await commit('left', base);
  const right = await commit('right', base);
  const merge = await commit('merge', left, right);
  const head = await commit('task', merge);
  await assert.rejects(packReview(folder, base, merge), /Code access denied/);
  await assert.rejects(packReview(folder, base, head), /Code access denied/);
  await assert.rejects(packReview(folder, left, right), /Code access denied/);
  await assert.rejects(packReview(folder, head, head), /Code access denied/);

  // A local replacement ref must not disguise the original parents.
  await git(folder, ['replace', merge, left]);
  await assert.rejects(packReview(folder, base, head), /Code access denied/);
  const pack = Buffer.from(await packReview(folder, merge, head), 'base64');
  assert.equal(pack.toString('ascii', 0, 4), 'PACK');
});
