import assert from 'node:assert/strict';
import createKnex, { type Knex } from 'knex';
import { readWorkspaceChecks } from './PreparationWorkspace.js';

const workspaceId = '922cf518-3f58-4090-9809-20a3991d5249';
const label = 'workspace ' + workspaceId;
const call = {
  toolName: 'workspace_exec',
  toolArguments: { runId: workspaceId, command: 'yarn test' },
  approvalStatus: 'not_required',
  executionStatus: 'succeeded',
  output: { exitCode: 0, stdout: 'untrusted transcript', signal: null, cancelled: false, timedOut: false },
};

describe('Read-only workspace test evidence', () => {
  let db: Knex;

  beforeEach(async () => {
    db = createKnex({
      client: 'better-sqlite3',
      connection: { filename: ':memory:' },
      useNullAsDefault: true,
    });
    await db.raw('CREATE TABLE workspace_runs (id, userId, parentRunId, conversationId, status)');
    await db.raw('CREATE TABLE runs (id, userId, status, conversationId)');
    await db.raw('CREATE TABLE conversations (id, userId, projectId, assistantId, purpose, fresh)');
    await db.raw('CREATE TABLE run_approval_checkpoints (runId, status, durableExecution, toolCalls)');
    await db('workspace_runs').insert({
      id: workspaceId,
      userId: 'owner',
      parentRunId: 'run',
      conversationId: 'chat',
      status: 'completed',
    });
    await db('runs').insert({ id: 'run', userId: 'owner', status: 'completed', conversationId: 'chat' });
    await db('conversations').insert({ id: 'chat', userId: 'owner', purpose: 'chat', fresh: false });
    await db('run_approval_checkpoints').insert({
      runId: 'run',
      status: 'consumed',
      durableExecution: true,
      toolCalls: JSON.stringify([call]),
    });
  });

  afterEach(async () => {
    await db.destroy();
  });

  it('reads only owner-selected, same-destination non-Fresh evidence and never returns stdout', async () => {
    const receipt = (await readWorkspaceChecks(db, 'owner', {}, [label])).get(label);
    assert.ok(receipt?.done);
    assert.match(receipt.detail, /exited with code 0/);
    assert.doesNotMatch(receipt.detail, /transcript/);
    assert.ok(!(await readWorkspaceChecks(db, 'someone', {}, [label])).get(label)?.done);
    assert.ok(!(await readWorkspaceChecks(db, 'owner', { projectId: 'other' }, [label])).get(label)?.done);
    await db('conversations').update({ fresh: true });
    assert.ok(!(await readWorkspaceChecks(db, 'owner', {}, [label])).get(label)?.done);
  });

  it('never counts a tool invocation alone, ambiguous shell expression or failing process as a pass', async () => {
    for (const attempt of [
      { ...call, output: { ...call.output, exitCode: 1 } },
      { ...call, output: { ...call.output, timedOut: true } },
      { ...call, output: null },
      { ...call, executionStatus: 'failed' },
      { ...call, toolArguments: { ...call.toolArguments, command: 'yarn test || true' } },
      { ...call, toolArguments: { ...call.toolArguments, async: true } },
    ]) {
      await db('run_approval_checkpoints').update({ toolCalls: JSON.stringify([attempt]) });
      assert.ok(!(await readWorkspaceChecks(db, 'owner', {}, [label])).get(label)?.done);
    }
    await db('run_approval_checkpoints').update({
      toolCalls: JSON.stringify([call, { ...call, output: { exitCode: 1 } }]),
    });
    assert.ok(!(await readWorkspaceChecks(db, 'owner', {}, [label])).get(label)?.done);
  });
});
