import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DelegationTool } from './DelegationTool.js';
import { isMemoryToolReference } from '../../../../core/domain/services/memory/FreshChatPolicy.js';
import type { ToolExecutionContext } from '../../../../core/domain/models/tools/ToolExecutionContext.js';

function fixture() {
  const row = {
    id: randomUUID(),
    revision: 2,
    permission: 'track',
    status: 'paused',
    steps: [{ kind: 'patch', status: 'verified', detail: 'Replayed', patch: 'private diff' }],
    actions: ['resume', 'stop'],
    projectId: randomUUID(),
    goalId: randomUUID(),
    detail: 'Paused',
    updatedAt: new Date().toISOString(),
  };
  const state = { approval: 0, proposed: 0, fresh: false, projectId: row.projectId };
  const deps = [
    {
      capabilities: { enabled: true },
      recent: async (_owner: string, accepts: (a: typeof row) => boolean) =>
        accepts(row) ? [{ id: row.id }] : [],
      read: async () => row,
      get: async () => row,
      change: async (_u: string, id: string, request: { revision: number; command: string }) => ({
        id,
        revision: request.revision + 1,
        status: request.command === 'pause' ? 'paused' : 'monitoring',
        detail: 'OK',
      }),
      propose: async (_owner: string, plan: unknown) => {
        state.proposed++;
        return plan;
      },
    },
    { privateChat: async () => true },
    { getConversationById: async () => ({ userId: 'owner', fresh: state.fresh }) },
    { resolve: async () => ({ projectId: state.projectId }) },
  ] as unknown as ConstructorParameters<typeof DelegationTool>;
  const tools = new DelegationTool(...deps).getFunctions();
  const ctx = {
    userId: 'owner',
    conversation: { id: 'chat' },
    runId: randomUUID(),
    authorizeDispatch: async () => {
      state.approval++;
    },
  } as unknown as ToolExecutionContext;
  const call = async (name: string, request: unknown, context: ToolExecutionContext | undefined = ctx) => {
    const tool = tools.find((t) => 'schema' in t && t.schema?.name === name);
    assert(tool && 'handler' in tool);
    return tool.handler(request, 'owner', 'chat', context);
  };
  return { row, state, ctx, call };
}

describe('Conversation and voice delegation tools', () => {
  it('limits conversational activity to the requested destination and excludes Fresh chats', async () => {
    const { row, state, call } = fixture();
    assert.deepEqual(await call('list_activity', {}), [{ id: row.id }]);
    state.projectId = randomUUID();
    assert.deepEqual(await call('list_activity', {}), []);
    state.fresh = true;
    await assert.rejects(call('list_activity', {}));
  });

  it('binds tracking changes to the exact read-only assignment and confirmed destination', async () => {
    const { row, state, call, ctx } = fixture();
    assert(isMemoryToolReference('control_tracking'));
    const request = { id: row.id, revision: 2, command: 'resume' };
    assert.deepEqual(await call('control_tracking', request), {
      id: row.id,
      revision: 3,
      status: 'monitoring',
      detail: 'OK',
    });
    assert.equal(state.approval, 1);
    for (const change of [
      { revision: 1 },
      { command: 'approve' },
      { command: 'authorize' },
      { id: undefined },
    ])
      await assert.rejects(call('control_tracking', { ...request, ...change }));
    state.fresh = true;
    await assert.rejects(call('control_tracking', request));
    state.fresh = false;
    row.permission = 'release';
    await assert.rejects(call('control_tracking', request));
    row.permission = 'track';
    await assert.rejects(
      call('control_tracking', request, {
        ...ctx,
        authorizeDispatch: async () => {
          state.projectId = randomUUID();
        },
      }),
    );
    assert.equal(state.approval, 1);
  });
  it('never exposes a private diff or reads across Fresh and destination boundaries', async () => {
    const { row, state, call } = fixture();
    for (const name of ['get_delegation', 'explain_outcome']) {
      assert(isMemoryToolReference(name));
      const result = await call(name, { id: row.id });
      assert.deepEqual(await call(name, { id: row.id, format: 'uuid' }), result);
      await assert.rejects(call(name, { id: row.id, command: 'pause' }));
      await assert.rejects(call(name, { id: row.id, format: 'other' }));
      assert(!JSON.stringify(result).includes('private diff'));
      assert(JSON.stringify(result).includes('Replayed'));
      state.fresh = true;
      await assert.rejects(call(name, { id: row.id }));
      state.fresh = false;
      state.projectId = randomUUID();
      await assert.rejects(call(name, { id: row.id }));
      state.projectId = row.projectId;
    }
  });
  it('requires exact paused revision and mandatory dispatch authorization for a replacement draft', async () => {
    const { row, state, ctx, call } = fixture();
    const name = 'request_delegation_change';
    assert(isMemoryToolReference(name));
    const request = {
      objective: 'Revise the checks',
      permission: 'prepare',
      replaces: { id: row.id, revision: 2 },
    };
    await assert.rejects(call(name, { ...request, replaces: { id: row.id, revision: 1 } }));
    await assert.rejects(call(name, request, { ...ctx, authorizeDispatch: undefined }));
    assert.equal(state.proposed, 0);
    const result = await call(name, request);
    assert.equal(state.approval, 1);
    assert.equal(state.proposed, 1);
    assert.equal(result.goalId, row.goalId);
    assert.equal(result.projectId, row.projectId);
    assert.equal(row.status, 'paused');
  });
});
