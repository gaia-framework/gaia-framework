import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { managedSession } from '../fixtures/ManagedSession.js';
import { chatTasks, readChatPolicy, type ChatCall } from '../../../../src/infrastructure/code/assistant/ChatTasks.js';
import { dispatchChat } from '../../../../src/infrastructure/code/assistant/ChatDispatch.js';

const noop = async () => undefined;
function call(name: string, args: Record<string, unknown> = {}): ChatCall {
  return { actor: 'alice', conversation: 'private', policy: 'confirm', runId: 'run', requestId: 'chat-' + 'a'.repeat(64), name, args };
}

describe('Personal chat Code tools', () => {
  it('requires explicit selection, exact approvals by policy and separate observation registration', () => {
    const spec = chatTasks('confirm', noop);
    assert(spec.requiresExplicitSelection);
    assert.equal(spec.functions.length, 7);
    assert.equal(chatTasks('automatic', noop, false).functions.length, 6);
    assert.deepEqual(spec.functions.filter(fn => fn.approval?.mandatory && fn.approval.preview === 'exact')
      .map(fn => fn.schema.name), ['start_code_task', 'continue_code_task', 'stop_code_task']);
    const automatic = chatTasks('automatic', noop).functions.map(fn => fn.schema.name);
    for (const name of ['start_code_task', 'continue_code_task', 'stop_code_task']) {
      assert(!automatic.includes(name));
      assert(automatic.includes(name + '_automatic'));
    }
    assert.equal(readChatPolicy(undefined), undefined);
    assert.throws(() => readChatPolicy(true));
    for (const fn of spec.functions) {
      const { parameters } = fn.schema;
      assert(parameters);
      assert.deepEqual(parameters.required, Object.keys(parameters.properties));
      assert.equal(parameters.additionalProperties, false);
    }
  });
  it('keys retries to a server invocation and rejects project and workflow contexts but allows the coordinating parent', async () => {
    const calls: ChatCall[] = [];
    const spec = chatTasks('automatic', async request => { calls.push(request); });
    const fn = spec.functions[1]!;
    const context = { userId: 'alice', runId: 'run', invocation: { providerToolCallId: 'one',
      toolInvocationId: 'stable', functionName: fn.schema.name } };
    const invoke = async (extra = {}) => fn.handler({}, 'alice', 'private', { ...context, ...extra });
    for (const bad of [{ runId: undefined }, { userId: 'bob' }, { contextScope: { projectId: 'project' } },
      { conversation: { id: 'unrelated' } },  { workflowOperationId: 'workflow' }]) {
      await assert.rejects(invoke(bad));
    }
    await invoke();
    await invoke({ subagentCoordination: true });
    assert.equal(calls[0]!.name, 'start_code_task');
    assert.equal(calls.length, 2);
    assert.match(calls[0]!.requestId, /^chat-[0-9a-f]{64}$/);
    assert.equal(calls[0]!.requestId, calls[1]!.requestId);
  });

});

describe('Personal chat Code dispatch', () => {
  let session: ReturnType<typeof managedSession>;
  beforeEach(() => { session = managedSession(); });
  afterEach(() => rmSync(session.dir, { recursive: true, force: true }));

  it('lists authorized hosts without credentials, paths or unrelated conversations', async () => {
    const host = session.conversationHost();
    try {
      const list = await dispatchChat(host, call('list_code_targets', { search: 'example' }), noop);
      assert('targets' in list);
      assert.equal(list.targets[0]?.host, 'Managed Docker');
      assert(!JSON.stringify(list).includes('source'));
      const scoped = await dispatchChat(host, call('list_code_tasks', { cursor: '' }), noop);
      assert('tasks' in scoped);
      assert.equal(scoped.tasks?.length, 1);
      const other = { ...call('list_code_tasks'), conversation: 'other' };
      const empty = await dispatchChat(host, other, noop);
      assert('tasks' in empty);
      assert.deepEqual(empty.tasks, []);
      for (const name of ['get_code_task_results', 'get_code_task_status', 'stop_code_task', 'continue_code_task']) {
        await assert.rejects(dispatchChat(host, { ...other, name, args: { sessionId: 'sample' } }, noop));
      }
    } finally { host.journal.close(); }
  });
  it('finds a repository and host together without combining grants or suggesting setup on a miss', async () => {
    const host = session.conversationHost();
    const original = host.grants('alice')[0];
    host.grants = () => [
      { ...original, name: 'Calendar Reports', local: {
        label: 'Studio PC', deviceId: 'device', handle: 'handle', revision: 'revision',
      } },
      { ...original, id: 'server', name: 'Calendar Reports' },
      { ...original, id: 'other', name: 'Calendar Kiosk' },
    ];
    async function lookup(search: string) {
      const page = await dispatchChat(host, call('list_code_targets', { search }), noop);
      assert('targets' in page);
      assert.equal(page.setup, undefined);
      return page.targets.map(row => row.targetId);
    }
    try {
      assert.deepEqual(await lookup('Calendar Reports on Local Agent · Studio PC'), ['demo']);
      assert.deepEqual(await lookup('Studio PC reports'), ['demo']);
      assert.deepEqual(await lookup('Calendar Reports Managed Docker'), ['server']);
      assert.deepEqual(await lookup('Calendar Kiosk Studio PC'), []);
      assert.deepEqual(await lookup('on'), []);
      assert.deepEqual(await lookup('Calendar Reports'), ['demo', 'server']);
      assert.deepEqual(await lookup(''), ['demo', 'server', 'other']);
      host.grants = () => [];
      const empty = await dispatchChat(host, call('list_code_targets'), noop);
      assert('targets' in empty && empty.setup);
    } finally { host.journal.close(); }
  });

  it('starts a single isolated task, cannot smuggle publication or broader access, and rechecks policy', async () => {
    const host = session.conversationHost();
    const args = { task: 'Look at the test', targetId: 'demo', access: 'read', permissions: { debug: true },
      additionalTargetIds: ['unwanted'], agentEdits: true, action: 'push', origin: 'forged', model: 'other' };
    let writes = 0;
    host.mutate = async (actor, id, operation, body, paired) => {
      writes++;
      assert.deepEqual([actor, id, operation, paired], ['alice', undefined, 'create', false]);
      assert.deepEqual(body, { targetId: 'demo', origin: 'private', accessMode: 'read', additionalTargetIds: [],
        requestId: call('').requestId, prompt: args.task });
      return host.read(actor, 'sample');
    };
    try {
      await assert.rejects(dispatchChat(host, call('start_code_task', { ...args, access: 'full' }), noop));
      let checks = 0;
      await assert.rejects(dispatchChat(host, call('start_code_task', args), async () => {
        if (++checks > 1) throw Error('revoked');
      }));
      await dispatchChat(host, call('start_code_task', args), noop);
      assert.equal(writes, 1);
    } finally { host.journal.close(); }
  });
  it('uses exact attempt and version for stop and continuation', async () => {
    const host = session.conversationHost();
    try {
      await assert.rejects(dispatchChat(host, call('stop_code_task', { sessionId: 'sample', attempt: 'stale' }), noop), /changed/);
      await assert.rejects(dispatchChat(host, call('continue_code_task', { sessionId: 'sample', task: 'test', version: 93 }), noop), /changed/);
      const result = await dispatchChat(host, call('get_code_task_results', { sessionId: 'sample' }), noop);
      assert('result' in result && result.state === 'review');
      assert(!('history' in result));
    } finally { host.journal.close(); }
  });
});
