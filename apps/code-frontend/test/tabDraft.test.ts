import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clearTabEdits, hasTabEdit, readEdits, stashEdits, discardTabEdit } from '../src/tabDraft.ts';

const context = { scope: 'user', target: 'approved', id: 'task' };
const file = { path: 'web/app.ts', revision: 'abc', content: 'original' };
const edit = { file, value: 'private draft text' };

function tab() {
  const entries = new Map([['gaia-code', 'pairing-one']]);
  return {
    get length() {
      return entries.size;
    },
    key: (i: number) => Array.from(entries.keys())[i] ?? null,
    getItem: (k: string) => entries.get(k) ?? null,
    setItem: (k: string, v: string) => entries.set(k, v),
    removeItem: (k: string) => entries.delete(k),
    clear: () => entries.clear(),
  };
}

test('tab edits survive a reload without exposing source or persisting clean buffers', async () => {
  const store = tab();
  await stashEdits(store, context, [edit, { file: { ...file, path: 'other' }, value: file.content }]);
  assert.doesNotMatch(store.getItem(store.key(1)!)!, /original|private draft|app\.ts/);
  assert.deepEqual(await readEdits(store, context, async () => file), [edit]);
  await assert.rejects(stashEdits(store, context, [{ ...edit, file: { ...file, revision: 'new' } }]));
  assert.equal(hasTabEdit(store, context.id), true);
  discardTabEdit(store, context.id);
  assert.equal(hasTabEdit(store, context.id), false);
});

test('reject other grant, target, actor, revision, content or modified ciphertext', async () => {
  const store = tab();
  await stashEdits(store, context, [edit]);
  for (const change of [{ scope: 'other' }, { target: 'other' }, { id: 'other' }])
    await assert.rejects(readEdits(store, { ...context, ...change }, async () => file));
  for (const change of [{ content: 'other' }, { revision: 'other' }, { path: 'elsewhere' }])
    await assert.rejects(readEdits(store, context, async () => ({ ...file, ...change })));
  store.setItem('gaia-code', 'next');
  await assert.rejects(readEdits(store, context, async () => file));
  store.setItem('gaia-code', 'pairing-one');
  const slot = store.key(1)!;
  const encrypted = store.getItem(slot)!;
  store.setItem(slot, (encrypted[0] === 'A' ? 'B' : 'A') + encrypted.slice(1));
  await assert.rejects(readEdits(store, context, async () => file));
});

test('disconnect invalidates writes and in-flight reads and only forgets the Code drafts', async () => {
  const store = tab();
  await stashEdits(store, context, [edit]);
  await stashEdits(store, { ...context, id: 'second' }, [edit]);
  await assert.rejects(
    readEdits(store, context, async () => {
      clearTabEdits(store);
      return file;
    }),
  );
  assert.equal(store.length, 1);
  const pending = stashEdits(store, context, [edit]);
  store.removeItem('gaia-code');
  await assert.rejects(pending);
  assert.equal(store.length, 0);
});
