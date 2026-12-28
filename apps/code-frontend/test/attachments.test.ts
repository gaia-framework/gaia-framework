import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addFiles, download, upload } from '../src/attachments/transfer.ts';
import { InterruptedDraft, prepareTask, submitTask } from '../src/state/drafts.ts';

const image = () => new File(['image'], 'preview.png', { type: 'image/png' });

test('a bad selection cannot replace the existing draft', () => {
  const original = addFiles([], [image()]);
  const empty = new File([], 'empty.png', { type: 'image/png' });

  assert.throws(() => addFiles(original, [image(), empty]), /non-empty/);
  assert.throws(() => addFiles(original, [new File(['html'], 'page.html', { type: 'text/html' })]));
  assert.equal(original.length, 1);
  assert.equal(
    addFiles([], [new File(['pcm'], 'speech.wav', { type: 'audio/x-wav' })])[0].info.mimeType,
    'audio/wav',
  );
});

test('upload preserves ordered bytes across chunk boundaries and stops on cancellation', async () => {
  const source = new Uint8Array(192 * 1024 + 1);
  source.set([0, 129, 255], source.length - 3);
  const files = addFiles([], [new File([source], 'one.mp4', { type: 'video/mp4' })]);
  const controller = new AbortController();
  const signal = controller.signal;
  const data = new Map<number, string>();
  const api = {
    async uploadPart(info, offset, value) {
      data.set(offset, value);
      const end = offset + atob(value).length;
      return { offset: end, attachment: end === info.size ? info : undefined };
    },
  };

  await assert.rejects(
    upload(api, files, signal, () => controller.abort()),
    { name: 'AbortError' },
  );
  assert.equal(data.size, 1);
  const retry = new AbortController();
  await upload(api, files, retry.signal, () => {});
  assert.equal(data.size, 2);

  const restored = await download(
    {
      async attachmentPart(session, id, offset) {
        assert.equal(session, 'original');
        assert.equal(id, files[0].info.id);
        const value = data.get(offset)!;
        const end = offset + atob(value).length;
        return { offset: end, data: value, done: end === source.length };
      },
    },
    'original',
    files[0].info,
    retry.signal,
  );
  assert.equal(restored.type, 'video/mp4');
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), source);
});

test('a wrong receipt and out-of-order download are rejected', async () => {
  const files = addFiles([], [image()]);
  const signal = new AbortController().signal;
  await assert.rejects(
    upload(
      {
        async uploadPart(info) {
          return { offset: info.size, attachment: { ...info, id: 'different' } };
        },
      },
      files,
      signal,
      () => {},
    ),
    /incomplete/,
  );
  await assert.rejects(
    download(
      {
        async attachmentPart() {
          return { offset: 4, data: btoa('bad'), done: false };
        },
      },
      'task',
      files[0].info,
      signal,
    ),
    /Incomplete/,
  );
});

test('re-auth retains in-memory attachments for the same owner and isolates a changed selection', async () => {
  const draft = new InterruptedDraft();
  const attachments = addFiles([], [image()]);
  const input = {
    scope: 'user',
    sessionId: '',
    target: 'repo',
    model: 'm',
    prompt: '',
    files: [],
    attachments,
    delegation: 'team' as const,
  };
  draft.keep(input);
  assert.equal(draft.hasEdits, true);
  const recover = (owner: string) =>
    draft.recover(owner, ['repo'], async () => undefined, new AbortController().signal);
  assert.deepEqual(await recover('user'), input);
  draft.keep(input);
  assert.equal(await recover('different'), undefined);
  assert.equal(draft.pending, false);
});

test('changing the team or file starts a new request and a queued retry keeps its file IDs', async () => {
  const initial = {
    id: 'a',
    target: 'repo',
    prompt: 'Compare',
    model: 'm',
    attempt: 'run',
    version: 3,
    attachmentIds: ['first'],
  };
  const first = prepareTask(undefined, initial, () => 'original');
  const shared = prepareTask(first, {
    ...initial, delegation: 'team', agentEdits: true, agentWorkspace: 'shared',
  }, () => 'shared');
  assert.equal(shared.requestId, 'shared');
  assert.equal(prepareTask(shared, { ...shared, agentWorkspace: 'isolated' }, () => 'split').requestId, 'split');
  const retry = prepareTask(first, { ...initial, version: 4 }, () => 'wrong');
  assert.equal(retry, first);
  assert.equal(prepareTask(first, { ...initial, attachmentIds: ['second'] }, () => 'next').requestId, 'next');
  assert.equal(prepareTask(first, { ...initial, delegation: 'team' }, () => 'new').requestId, 'new');
  await submitTask(
    {
      create: () => assert.fail(),
      turn: () => assert.fail(),
      async queue(id, task) {
        assert.equal(id, 'a');
        assert.deepEqual(task.attachmentIds, ['first']);
        assert.equal(task.version, 3);
      },
    },
    retry,
  );
});
