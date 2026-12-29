import assert from 'node:assert/strict';
import { test } from 'node:test';
import { legacyNote, reviewNoteLimit, validReviewNote, writeNote } from '../src/state/reviewNote.ts';
import { clearTabEdits, hasTabEdit, readEdits, stashEdits, discardTabEdit } from '../src/state/tabDraft.ts';

const context = { scope: 'user', target: 'approved', id: 'task' };
const file = { path: 'web/app.ts', revision: 'abc', content: 'original' };
const edit = { file, value: 'private draft text' };
const inUse = async () => false;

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
  assert.deepEqual(await readEdits(store, context, async () => file, inUse), {
    edits: [edit],
    conflicts: [],
    saved: 0,
    skipped: 0,
  });
  assert.equal(hasTabEdit(store, context.id), true);
  discardTabEdit(store, context.id);
  assert.equal(hasTabEdit(store, context.id), false);
});

test('reject other grant, target, actor, path or modified ciphertext', async () => {
  const store = tab();
  await stashEdits(store, context, [edit]);
  for (const change of [{ scope: 'other' }, { target: 'other' }, { id: 'other' }])
    await assert.rejects(readEdits(store, { ...context, ...change }, async () => file, inUse));
  await assert.rejects(readEdits(store, context, async () => ({ ...file, path: 'elsewhere' }), inUse));
  store.setItem('gaia-code', 'next');
  await assert.rejects(readEdits(store, context, async () => file, inUse));
  store.setItem('gaia-code', 'pairing-one');
  const slot = store.key(1)!;
  const encrypted = store.getItem(slot)!;
  store.setItem(slot, (encrypted[0] === 'A' ? 'B' : 'A') + encrypted.slice(1));
  await assert.rejects(readEdits(store, context, async () => file, inUse));
});

test('recover independent existing and new files after a save, remote edits and a deletion', async () => {
  const store = tab();
  const edits = Array.from({ length: 35 }, (_, i) => ({
    file: { ...file, path: `project-${i}/README.md` },
    value: `# Draft ${i}`,
  }));
  const fresh = { file: { path: 'new.md', revision: 'new', content: '' }, value: '' };
  const collision = { ...fresh, file: { ...fresh.file, path: 'collision.md' }, value: 'notes' };
  await stashEdits(store, context, [...edits, fresh, collision]);
  const result = await readEdits(
    store,
    context,
    async (path) => {
      if (path === edits[0].file.path) return { ...file, path, content: edits[0].value, revision: 'saved' };
      if (path === edits[1].file.path) return { ...file, path, revision: 'changed' };
      if (path === edits[2].file.path) return { ...file, path, content: 'other' };
      if (path === edits[3].file.path) throw Object.assign(Error('Deleted'), { status: 404 });
      if (path === edits[4].file.path) throw Object.assign(Error('Binary'), { status: 422 });
      return { ...file, path };
    },
    async (path) => path === fresh.file.path,
  );
  assert.deepEqual(result.edits, [...edits.slice(5), fresh]);
  assert.equal(result.saved, 1);
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.conflicts, [
    { path: edits[1].file.path, draft: edits[1].value, current: file.content },
    { path: edits[2].file.path, draft: edits[2].value, current: 'other' },
    { path: collision.file.path, draft: collision.value, current: file.content },
  ]);
  assert.equal(hasTabEdit(store, context.id), true);
});

test('access or network failure leaves the full copy available for a later verified recovery', async () => {
  const store = tab();
  const edits = [edit, { ...edit, file: { ...file, path: 'other' } }];
  await stashEdits(store, context, edits);
  for (const status of [401, 403, 409, 503]) {
    await assert.rejects(
      readEdits(
        store,
        context,
        async (path) => {
          if (path !== file.path) throw Object.assign(Error('Not available'), { status });
          return file;
        },
        inUse,
      ),
    );
  }
  const result = await readEdits(store, context, async (path) => ({ ...file, path }), inUse);
  assert.deepEqual(result.edits, edits);
});

test('disconnect invalidates writes and in-flight reads and only forgets the Code drafts', async () => {
  const store = tab();
  await stashEdits(store, context, [edit]);
  await stashEdits(store, { ...context, id: 'second' }, [edit]);
  await assert.rejects(
    readEdits(
      store,
      context,
      async () => {
        clearTabEdits(store);
        return file;
      },
      inUse,
    ),
  );
  assert.equal(store.length, 1);
  const pending = stashEdits(store, context, [edit]);
  store.removeItem('gaia-code');
  await assert.rejects(pending);
  assert.equal(store.length, 0);
});

test('local review notes preserve plain text and isolate legacy revisions', () => {
  const store = tab();
  const note = '<button>literal code 100% > & ≤ 🧪</button>\n"quoted"';
  store.setItem('code-review/id/abc', note);
  assert.equal(legacyNote(store, 'id', 'abc'), note);
  assert.equal(legacyNote(store, 'id', 'other'), '');

  store.setItem('code-review-v1/id/abc', JSON.stringify(encodeURIComponent(note)));
  assert.equal(legacyNote(store, 'id', 'abc'), note);
});

test('invalid note content is rejected before writing to the database', async () => {
  assert.equal(validReviewNote('🐙\n\tcode'), true);
  for (const text of ['a\0b', '\u001b[0m', '\ud800', 'x'.repeat(reviewNoteLimit + 1)]) {
    await assert.rejects(writeNote('id', 'abc', text), RangeError);
  }
});

test('malformed legacy review data never becomes a draft', () => {
  const store = tab();
  for (const value of ['{', '{}', 'null', '"%yy"', JSON.stringify('x'.repeat(reviewNoteLimit + 1))]) {
    store.setItem('code-review-v1/id/abc', value);
    assert.equal(legacyNote(store, 'id', 'abc'), '');
  }
});
