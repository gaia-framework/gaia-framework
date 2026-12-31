import { codeDelegation } from '../../../../src/infrastructure/code/assistant/CodeDelegation.js';
import { codeObservation } from '../../../../src/infrastructure/code/assistant/CodeObservation.js';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { managedSession } from '../fixtures/ManagedSession.js';

describe('Managed Code session — Code Handoff', function () {
  this.timeout(30000);

  let session: ReturnType<typeof managedSession>;
  let row: typeof session.row;

  beforeEach(() => {
    session = managedSession();
    ({ row } = session);
  });

  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('prepares only an editable chat draft and rechecks authorization', async () => {
    let enabled = true;
    const tool = codeDelegation({
      enabled: () => enabled,
      authority: async (owner, chat) => {
        if (owner !== 'alice' || !['chat', 'other'].includes(chat)) throw Error('unauthorized');
        return 'granted';
      },
    });
    assert.equal(tool.requiresExplicitSelection, true);
    const fn = tool.functions[0];
    const input = { task: '  Run tests  ' };
    const context = {
      invocation: {
        functionName: 'prepare_code_task',
        providerToolCallId: 'one',
        toolInvocationId: 'server',
      },
    };
    const run = (owner: string, chat?: string, scope = {}) =>
      Promise.resolve().then(() => fn.handler(input, owner, chat, { userId: owner, ...context, ...scope }));
    const draft = await run('alice', 'chat');
    assert.equal(draft.task, 'Run tests');
    assert.equal(draft.status, 'draft');
    assert.equal((await run('alice', 'chat')).id, draft.id);
    assert.notEqual((await run('alice', 'other')).id, draft.id);
    assert.deepEqual(fn.resultDisplay!(draft), { id: draft.id, status: 'draft', task: 'Run tests' });
    assert.match(fn.voiceAnswer!(draft)!, /No work has started/);
    assert.equal(fn.voiceAnswer!({}), undefined);
    await assert.rejects(run('alice'));
    await assert.rejects(run('other', 'chat'));
    await assert.rejects(run('alice', 'shared'));
    await assert.rejects(run('alice', 'chat', { userId: 'bob' }));
    await assert.rejects(run('alice', 'chat', { conversation: { id: 'other' } }));
    await assert.rejects(run('alice', 'chat', { workflowOperationId: 'workflow' }));
    await assert.rejects(run('alice', 'chat', { contextScope: { projectId: 'project' } }));
    enabled = false;
    await assert.rejects(run('alice', 'chat'));
  });
  it('limits watcher evidence to the authorized task and exact GitHub revision', async () => {
    let enabled = true;
    const sha = '1'.repeat(40);
    let reads = 0;
    const tool = codeObservation({
      enabled: () => enabled,
      authority: async (owner) => owner,
      read: (owner, id) => {
        assert.equal(owner, row.owner);
        assert.equal(id, row.id);
        return row;
      },
      ci: async () => {
        reads++;
        return { sha, state: 'passed' };
      },
    });
    const args = { sessionId: row.id, publishedSha: '' };
    const status = tool.functions[0].handler;
    const invoke = async (owner = 'alice', sha = '') => status({ ...args, publishedSha: sha }, owner);
    await assert.rejects(invoke('other'));
    await assert.rejects(async () =>
      status(args, 'alice', undefined, {
        userId: 'alice',
        contextScope: { version: 1, mode: 'project-only', projectId: 'p' },
      }),
    );
    assert.deepEqual(await invoke(), { version: 0, state: 'running', savedChecks: 'unknown' });
    row.github = true;
    row.pushed = sha;
    await assert.rejects(invoke('alice', '0'.repeat(40)));
    assert.equal(reads, 0);
    assert.deepEqual(await invoke('alice', sha), {
      version: 0,
      state: 'running',
      savedChecks: 'unknown',
      hostedChecks: 'passed',
    });
    enabled = false;
    await assert.rejects(invoke());
  });
});
