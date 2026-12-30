import { pausedSource, scriptAllowed, position } from '../src/components/debugger/debugger.ts';
import { verification, verificationDetail, failuresFirst } from '../src/components/review/verification.ts';
import { lineGutter, unifiedLine } from '../src/components/review/lineGutter.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidates, available, plan, runLinked, pendingChecks, runCheckBatch } from '../src/components/linked/linked.ts';

const caps = {
  enabled: true,
  canReview: true,
  canCreate: true,
  actions: ['rerun'],
  targets: [{ id: 'p' }, { id: 'q' }],
  models: ['m', 'n'],
  turnModels: true,
};
const row = { id: 'a', targetId: 'p', state: 'review', review: { revision: 'abc' }, version: 5, model: 'm' };
const peer = { ...row, id: 'b', targetId: 'q' };
test('filter by project, hide archived sessions until activity resumes', () => {
  const org = {
    items: [
      { sessionId: 'a', projectId: 'one', archivedVersion: 5 },
      { sessionId: 'b', projectId: 'two' },
    ],
  };
  assert.deepEqual(candidates([row, peer], org, ''), [peer]);
  assert.deepEqual(candidates([row, peer], org, 'one'), []);
  assert.equal(candidates([{ ...row, version: 6 }, peer], org, 'one')[0].id, 'a');
});
test('reject stale grants, absent reviews, busy writers, queued work and unsupported actions', () => {
  for (const changes of [
    { state: 'running' },
    { queuedPrompt: 'work' },
    { review: undefined },
    { targetId: 'unknown' },
  ]) {
    assert.throws(() => plan({ ...row, ...changes }, caps));
  }
  for (const changes of [{ canReview: false }, { actions: [] }, { enabled: false }])
    assert.throws(() => plan(row, { ...caps, ...changes }));
  assert.equal(available({ ...row, routine: { id: 'read' } }, caps).handoff, false);
});
test('partial failure keeps the exact uncertain operation with its original receipt key', async () => {
  const sent = [];
  const api = {
    action: async (id, body) => {
      sent.push([id, body]);
      if (id === 'b' && sent.length === 2) throw { status: 503 };
      return id === 'b' ? peer : row;
    },
  };
  const ops = [plan(row, caps), plan(peer, caps)];
  assert.notEqual(ops[0].requestId, ops[1].requestId);
  const [first, second] = await runLinked(api, ops);
  assert.equal(first.state, 'accepted');
  assert.equal(second.state, 'uncertain');
  assert.equal(second.retry, ops[1]);
  assert.ok(Object.isFrozen(second.retry));
  assert.equal((await runLinked(api, [second.retry]))[0].state, 'accepted');
  assert.deepEqual(sent[1], sent[2]);
  assert.deepEqual(
    sent.map(([id]) => id),
    ['a', 'b', 'b'],
  );
});
test('permission and version changes never yield a retry or sensitive evidence', async () => {
  for (const [status, state] of [
    [401, 'denied'],
    [403, 'denied'],
    [404, 'denied'],
    [409, 'outdated'],
    [400, 'rejected'],
  ]) {
    assert.deepEqual(
      await runLinked(
        {
          action: async () => {
            throw { status };
          },
        },
        [plan(row, caps)],
      ),
      [{ state }],
    );
  }
  assert.deepEqual(await runLinked({ action: async () => ({ ...row, targetId: 'q' }) }, [plan(row, caps)]), [
    { state: 'denied' },
  ]);
});
test('handoff sends only reviewed text and model to a single task', async () => {
  const op = plan({ ...peer, message: 'private', history: [{ prompt: 'other text' }] }, caps, {
    prompt: 'Review the interface',
    model: 'n',
  });
  const api = {
    turn: async (id, body) => {
      assert.equal(id, 'b');
      assert.deepEqual(body, {
        version: 5,
        requestId: op.requestId,
        prompt: 'Review the interface',
        model: 'n',
      });
      return peer;
    },
  };
  assert.equal((await runLinked(api, [op]))[0].state, 'accepted');
  assert.throws(() => runLinked(api, [plan(row, caps), op]));
  assert.throws(() => runLinked(api, [op, op]));
  for (const changes of [{ turnModels: false }, { canCreate: false }, { models: ['m'] }]) {
    assert.throws(() => plan(peer, { ...caps, ...changes }, { prompt: 'review', model: 'n' }));
  }
  assert.throws(() => plan(peer, caps, { prompt: ' ', model: 'm' }));
});

test('unverified revisions stay distinct from explicit failures', () => {
  assert.equal(verification([]).kind, 'missing');
  const checks = [{ status: 'passed' }, { status: 'unknown' }, { status: 'failed' }] as const;
  assert.equal(verification(checks.slice(0, 1)).kind, 'passed');
  assert.equal(verification(checks.slice(0, 2)).kind, 'incomplete');
  assert.equal(verification(checks).kind, 'failed');
  assert.equal(failuresFirst(checks)[0].status, 'failed');
  assert.equal(checks[0].status, 'passed');
});

test('the checks row describes saved evidence without endorsing an out-of-date revision', () => {
  const review = { revision: '526a0be4102', checks: [{ status: 'passed' }] } as const;
  const result = verification(review.checks);
  assert.equal(verificationDetail(review, true, result), 'Revision 526a0be41 · 1 check');
  assert.match(verificationDetail({ ...review, truncated: true }, true, result), /Review all changes/);
  const failed = { ...review, checks: [...review.checks, { status: 'failed' }] } as const;
  assert.match(verificationDetail(failed, true, verification(failed.checks)), /1 of 2 failed/);
  assert.equal(verificationDetail(failed, false, verification(failed.checks)), 'Revision 526a0be41 · 2 checks');
  assert.match(verificationDetail({ ...review, checks: [] }, true, verification([])), /Run checks/);
  assert.match(verification([{ status: 'unknown' }]).hint, /1 of 1 unknown/);
});

test('unified diffs preserve code and anchors while displaying a single line number', () => {
  const context = { kind: 'context', text: '    render()', old: 91, next: 99 } as const;
  const deletion = { kind: 'del', text: '  before()', old: 1000000 } as const;
  const addition = { kind: 'add', text: '\tafter()', next: 100 } as const;
  assert.equal(unifiedLine(context), 99);
  assert.equal(unifiedLine({ ...context, next: undefined }), 91);
  assert.equal(unifiedLine({ ...deletion, next: 1 }), 1000000);
  assert.equal(unifiedLine(addition), 100);
  assert.equal(unifiedLine({ kind: 'hunk', text: '@@ -10,2 +15,1 @@' }), undefined);
  assert.equal(lineGutter([addition]), '4ch');
  assert.equal(lineGutter([context, addition, deletion]), '8ch');
  assert.deepEqual(context, { kind: 'context', text: '    render()', old: 91, next: 99 });
});

test('debug position comes only from the paused frame for this file', () => {
  const debug = { path: 'app.py', state: 'running', output: '(Pdb) ', line: 4, frames: [{ path: 'app.py' }] };
  assert.equal(position(debug), undefined);
  assert.equal(position({ ...debug, state: 'paused' }), 4);
  assert.equal(position({ ...debug, state: 'paused', path: 'other.py' }), undefined);
  const selection = {
    ...debug,
    state: 'paused',
    frameId: 42,
    frames: [
      { id: 1, path: 'app.py', line: 4 },
      { id: 42, path: 'lib.py', line: 8 },
    ],
  };
  assert.equal(position(selection, 'lib.py'), 8);
  assert.equal(position(selection, 'app.py'), undefined);
  assert.equal(scriptAllowed(['.rs'], 'src/example.rs'), true);
  assert.equal(scriptAllowed(['.py'], 'src/example.rs'), false);
  assert.equal(scriptAllowed(['.mjs'], 'src/test.mjs'), true);
  assert.equal(scriptAllowed(['.py'], '../test.py'), false);
});

test('project stops restore the selected source, never a host or runtime path', () => {
  const debug = {
    state: 'paused',
    path: 'index.html',
    frameId: 2,
    frames: [
      { id: 1, path: 'src/main.tsx' },
      { id: 2, path: 'src/App.tsx' },
    ],
  };
  assert.equal(pausedSource(debug), 'src/App.tsx');
  assert.equal(pausedSource({ ...debug, frameId: 99 }), 'src/main.tsx');
  assert.equal(pausedSource({ ...debug, state: 'running' }), undefined);
  for (const path of ['/host/source.cs', '../src/App.tsx', 'node:internal', 'lib.dll', '.git/config']) {
    assert.equal(pausedSource({ ...debug, frames: [{ path }] }), undefined);
  }
});

test('recover unchanged work across repositories and keep the original request identifiers', async () => {
  const sessions = Array.from({ length: 6 }, (_, i) => ({ ...row, id: String(i) }));
  const batch = sessions.map(({ id }) => ({
    sessionId: id,
    revision: 'abc',
    version: 5,
    requestId: 'original-' + id,
  }));
  const grants = { ...caps, checkBatches: true };
  sessions[0].version++;
  sessions[2].review = { revision: 'new' };
  const ops = pendingChecks(batch, sessions, grants);
  assert.deepEqual(
    ops.map((item) => item.id),
    ['1', '3', '4', '5'],
  );
  let active = 0,
    peak = 0;
  const result = await runCheckBatch(
    {
      action: async (id, args) => {
        assert.equal(args.requestId, 'original-' + id);
        peak = Math.max(peak, ++active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active--;
        if (id === '3') throw { status: 503 };
        return sessions[Number(id)];
      },
    },
    ops,
  );
  assert.equal(peak, 2);
  assert.equal(result[1].retry.requestId, 'original-3');
  assert.deepEqual(
    result.map((item) => item.state),
    ['accepted', 'uncertain', 'accepted', 'accepted'],
  );
  assert.deepEqual(pendingChecks(batch, sessions, caps), []);
  assert.deepEqual(pendingChecks([...batch, batch[1]], sessions, grants), []);
  const denied = await runCheckBatch(
    {
      action: async () => {
        throw { status: 403 };
      },
    },
    ops,
  );
  assert.equal(denied.length, 2);
  await assert.rejects(runCheckBatch({}, [ops[0], ops[0]]));
  await assert.rejects(runCheckBatch({}, [{ ...ops[0], kind: 'handoff' }]));
});
