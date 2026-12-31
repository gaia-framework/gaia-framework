import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InterruptedDraft, hasSteeringReceipt, prepareSteering, prepareTask, submitTask } from '../src/state/drafts.ts';
import { appendTurn, promptLimit } from '../src/components/conversation/turnDraft.ts';

test('only an unchanged instruction on the same turn reuses a steering receipt', () => {
  const draft = { id: 'session', attempt: 'first', prompt: 'List the tests.' };
  const sent = prepareSteering(undefined, draft, () => 'one');
  assert.equal(prepareSteering(sent, draft, () => 'two'), sent);
  for (const change of [{ id: 'elsewhere' }, { attempt: 'next' }, { prompt: 'Run the tests.' }]) {
    assert.equal(prepareSteering(sent, { ...draft, ...change }, () => 'two').requestId, 'two');
  }
});

test('a delayed receipt belongs to its original turn even when a queued turn has started', () => {
  const sent = { id: 'session', attempt: 'first', prompt: 'List the tests.', requestId: 'one' };
  const at = '2026-01-01T10:00:00Z';
  const steering = [{ id: 'one', prompt: sent.prompt, status: 'applied' as const, at }];
  const session = { id: 'session', attempt: 'first', steering };
  assert.ok(hasSteeringReceipt(session, sent));
  assert.ok(hasSteeringReceipt(session, { ...sent, prompt: '  List the tests.  ' }));
  assert.ok(!hasSteeringReceipt(session, { ...sent, prompt: 'A different instruction' }));
  assert.ok(!hasSteeringReceipt(session, { ...sent, requestId: 'two' }));
  assert.ok(!hasSteeringReceipt(session, { ...sent, id: 'elsewhere' }));
  const next = { ...session, attempt: 'second' };
  assert.ok(!hasSteeringReceipt(next, sent));
  const activity = { id: 'first', startedAt: at, status: 'completed' as const, entries: [] };
  const history = [{ activity, steering, prompt: 'Inspect the project.' }];
  assert.ok(hasSteeringReceipt({ ...next, history }, sent));
});

test('reuse preserves both the draft and indentation in the original prompt', () => {
  const prompt = 'Review this:\n  example()';
  assert.equal(appendTurn('Follow up', 'reuse', prompt), 'Follow up\n\n' + prompt);
  assert.equal(appendTurn('  ', 'reuse', prompt), prompt);
  assert.equal(appendTurn('Keep me', 'reuse', '\n'), undefined);
});

test('quote preserves paragraph breaks and leaves room to type below the last line', () => {
  const message = 'Summary\r\n\r\n  code()\r> nested';
  const quote = '> Summary\n> \n>   code()\n> > nested\n\n';
  assert.equal(appendTurn('', 'quote', message), quote);
  assert.equal(appendTurn('Draft', 'quote', message), 'Draft\n\n' + quote);
});

test('rejects an oversized edit as a whole, counting separators, quote marks and UTF-16 pairs', () => {
  const text = 'x'.repeat(promptLimit - 6);
  assert.equal(appendTurn(text, 'reuse', '😀😀')?.length, promptLimit);
  assert.equal(appendTurn(text, 'reuse', '😀😀!'), undefined);
  assert.equal(appendTurn('', 'quote', text + '😀')?.length, promptLimit);
  assert.equal(appendTurn('', 'quote', text + '😀!'), undefined);
  assert.equal(appendTurn(text, 'quote', 'x'), undefined);
});

const draft = {
  scope: 'granted',
  target: 'web',
  model: 'test',
  sessionId: 'one',
  prompt: 'follow up',
  files: [
    { file: { path: 'a.ts', content: 'base', revision: 'old' }, value: 'edit' },
    { file: { path: 'b.ts', content: 'static', revision: 'old' }, value: 'static' },
    { file: { path: 'c.ts', content: '', revision: 'new' }, value: '' },
  ],
};
const signal = new AbortController().signal;
const read = async (id: string) => {
  assert.equal(id, draft.sessionId);
  return { targetId: draft.target };
};
const unexpected = async () => {
  throw Error('should not read a session');
};

test('a recovered prompt keeps both explicit effort and Auto scoped to the draft', async () => {
  const held = new InterruptedDraft();
  for (const reasoningEffort of ['high', null]) {
    held.keep({ ...draft, reasoningEffort });
    const restored = await held.recover('granted', [draft.target], read, signal);
    assert.equal(restored?.reasoningEffort, reasoningEffort);
    assert.equal(held.pending, false);
  }
});

test('restores the selected task after re-pairing without inventing an unsaved draft', async () => {
  const held = new InterruptedDraft();
  held.keep({ ...draft, prompt: '', files: [draft.files[1]] });
  assert.ok(held.pending);
  assert.equal(held.hasEdits, false);
  const result = await held.recover('granted', ['web'], read, signal);
  assert.equal(result?.sessionId, 'one');
  assert.deepEqual(result?.files, []);
  assert.equal(held.pending, false);
});

test('only brings back unsaved buffers after fresh access and keeps the original edit preconditions', async () => {
  const held = new InterruptedDraft();
  held.keep(draft);
  const result = await held.recover('granted', ['web'], read, signal);
  assert.deepEqual(result, { ...draft, files: [draft.files[0], draft.files[2]] });
  assert.equal(await held.recover('granted', ['web'], unexpected, signal), undefined);
});
test('never restores on account change, missing scope, revoked target, denied task or moved task', async () => {
  const held = new InterruptedDraft();
  for (const scope of ['other', undefined]) {
    held.keep(draft);
    assert.equal(await held.recover(scope, ['web'], unexpected, signal), undefined);
    assert.equal(held.pending, false);
  }
  held.keep(draft);
  assert.equal(await held.recover('granted', [], unexpected, signal), undefined);
  for (const result of [undefined, { targetId: 'different' }]) {
    held.keep(draft);
    assert.equal(await held.recover('granted', ['web'], async () => result, signal), undefined);
    assert.equal(held.pending, false);
  }
  held.keep({ ...draft, scope: undefined });
  assert.equal(held.pending, false);
});
test('network interruption permits another read, manual discard invalidates in-flight recovery', async () => {
  const held = new InterruptedDraft();
  held.keep(draft);
  await assert.rejects(
    held.recover(
      'granted',
      ['web'],
      async () => {
        throw Error('offline');
      },
      signal,
    ),
    /offline/,
  );
  const controller = new AbortController();
  const attempt = held.recover('granted', ['web'], read, controller.signal);
  controller.abort();
  assert.equal(await attempt, undefined);
  assert.equal(held.pending, true);
  const pending = held.recover('granted', ['web'], read, signal);
  held.clear();
  assert.equal(await pending, undefined);
});
test('an unsent new task restores the prompt without loading a previous task or its files', async () => {
  const held = new InterruptedDraft();
  held.keep({ ...draft, sessionId: '' });
  assert.deepEqual(await held.recover('granted', ['web'], unexpected, signal), {
    ...draft,
    sessionId: '',
    files: [],
  });
});

test('lost queue response reuses the same submission across re-pair and run completion', async () => {
  const held = new InterruptedDraft();
  const input = {
    id: draft.sessionId,
    prompt: draft.prompt,
    target: draft.target,
    model: draft.model,
    version: 1,
    attempt: 'run1',
  };
  const taskRequest = prepareTask(undefined, input, () => 'original');
  const received = new Set<string>();
  const api = {
    create: unexpected,
    turn: unexpected,
    queue: async (id: string, body: object) => {
      received.add(JSON.stringify([id, body]));
      throw Error('response lost');
    },
  };
  await assert.rejects(submitTask(api, taskRequest), /response lost/);
  held.keep({ ...draft, taskRequest });
  const restored = await held.recover(draft.scope, [draft.target], read, signal);
  const retry = prepareTask(
    restored?.taskRequest,
    { ...input, version: 7, attempt: undefined, override: draft.model },
    () => 'duplicate',
  );
  await assert.rejects(submitTask(api, retry), /response lost/);
  assert.equal(received.size, 1);
  assert.equal(retry.requestId, 'original');
});

test('keep the reviewed local base on retry and allocate a fresh id for changed intent', () => {
  const input = { id: '', prompt: 'work', target: 'api', model: 'a', version: 0, expectedBase: 'before' };
  const prior = prepareTask(undefined, input, () => 'first');
  assert.equal(
    prepareTask(prior, { ...input, expectedBase: 'after' }, () => 'second').expectedBase,
    'before',
  );
  for (const change of [{ id: 'another' }, { model: 'b' }, { target: 'web' }, { prompt: 'revised' }]) {
    assert.equal(prepareTask(prior, { ...input, ...change }, () => 'another').requestId, 'another');
  }
});

test('a chat sends text only and attaches a chosen checkout on the existing session', async () => {
  const input = { id: '', version: 1, target: '@chat', chatOnly: true, model: 'qa', prompt: 'plan' };
  const api = {
    turn: async (id, body) => ({ id, ...body }),
    queue: async () => assert.fail('unexpected queue'),
    create: async (body) => body,
  };
  const request = prepareTask(undefined, input, () => 'chat');
  assert.deepEqual(await submitTask(api, request), {
    chatOnly: true, requestId: 'chat', model: 'qa', prompt: 'plan', reasoningEffort: undefined,
  });
  const next = prepareTask(request, { ...input, id: 'thread', target: 'approved', baseBranch: 'develop',
    branchName: 'feature/test', additionalTargetIds: [], accessMode: 'read' }, () => 'attach');
  const bound = await submitTask(api, next);
  assert.equal(bound.id, 'thread');
  assert.equal(bound.targetId, 'approved');
  assert.equal(bound.accessMode, 'read');
  assert.equal(bound.baseBranch, 'develop');
  assert.deepEqual(bound.additionalTargetIds, []);
  assert.equal(bound.branchName, 'feature/test');
});

test('only the direct foreground turn carries the reviewed GitHub commit', async () => {
  const githubHead = 'a'.repeat(40);
  const input = { id: '123', version: 1, target: 'repo', model: 'qa', prompt: 'review', githubHead };
  const turn = prepareTask(undefined, input, () => 'one');
  const api = {
    turn: async (_id, body) => body,
    queue: async (_id, body) => body,
    create: async (body) => body,
  };
  assert.equal((await submitTask(api, turn)).githubHead, githubHead);
  assert.equal((await submitTask(api, { ...turn, attempt: 'queued' })).githubHead, undefined);
  assert.equal((await submitTask(api, { ...turn, id: '' })).githubHead, undefined);
  const changed = prepareTask(turn, { ...input, githubHead: 'b'.repeat(40) }, () => 'two');
  assert.equal(changed.requestId, 'two');
});

test('debug approval is scoped to the interactive submission and never sent on a queue', async () => {
  const input = { id: '123', version: 1, target: 'repo', model: 'qa', prompt: 'review' };
  const normal = prepareTask(undefined, input, () => 'one');
  const approved = prepareTask(normal, { ...input, allowDebug: true }, () => 'two');
  assert.equal(approved.requestId, 'two');
  const api = {
    turn: async (_id, body) => body,
    queue: async (_id, body) => body,
    create: async (body) => body,
  };
  assert.equal((await submitTask(api, approved)).allowDebug, true);
  assert.equal((await submitTask(api, { ...approved, id: '' })).allowDebug, true);
  assert.equal((await submitTask(api, { ...approved, attempt: 'already-running' })).allowDebug, undefined);
  assert.equal((await submitTask(api, normal)).allowDebug, undefined);
});
test('session access is explicit on interactive turns and cannot be granted by queuing', async () => {
  const input = { id: 'one', version: 1, target: 'repo', model: 'qa', prompt: 'review' };
  const permissions = { debug: true, autoApprove: true };
  const basic = prepareTask(undefined, input, () => 'a');
  const elevated = prepareTask(basic, { ...input, permissions }, () => 'b');
  assert.equal(elevated.requestId, 'b');
  assert.equal(prepareTask(elevated, input, () => 'c').requestId, 'c');
  const api = {
    turn: async (_id, body) => body,
    queue: async (_id, body) => body,
    create: async (body) => body,
  };
  assert.deepEqual((await submitTask(api, elevated)).permissions, permissions);
  assert.deepEqual((await submitTask(api, { ...elevated, id: '' })).permissions, permissions);
  assert.equal((await submitTask(api, { ...elevated, attempt: 'active' })).permissions, undefined);
});

test('turn, create and queue pin the reasoning choice to the request and retry identity', async () => {
  const input = { id: 'one', version: 2, target: 'repo', model: 'qa', prompt: 'Investigate' };
  const first = prepareTask(undefined, { ...input, reasoningEffort: 'xhigh' }, () => 'first');
  const retry = prepareTask(first, { ...input, reasoningEffort: 'xhigh', version: 3 }, () => 'retry');
  assert.equal(retry, first);
  const reset = prepareTask(retry, { ...input, reasoningEffort: null }, () => 'reset');
  assert.equal(reset.requestId, 'reset');
  const api = {
    turn: async (_id, body) => body,
    queue: async (_id, body) => body,
    create: async (body) => body,
  };
  assert.equal((await submitTask(api, { ...first, id: '' })).reasoningEffort, 'xhigh');
  assert.equal((await submitTask(api, { ...first, attempt: 'running' })).reasoningEffort, 'xhigh');
  assert.equal((await submitTask(api, reset)).reasoningEffort, null);
});
