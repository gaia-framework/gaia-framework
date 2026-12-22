import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import knex, { type Knex } from 'knex';
import sinon from 'sinon';
import type { Octokit } from '@octokit/core';
import { GithubPinnedReview } from '../../../../core/infrastructure/ai/tools/implementations/github/GithubPinnedReview.js';
import { GithubTool } from '../../../../core/infrastructure/ai/tools/implementations/github/GithubTool.js';
import type { GithubService } from '../../../../core/infrastructure/ai/tools/implementations/github/GithubService.js';
import { structuredResult } from './WorkflowAgentRuns.js';
import { PERSONAL_CONTEXT_SCOPE } from '../../../../core/domain/models/projects/ContextScope.js';
import { FunctionToolExecutor } from '../../../../core/infrastructure/ai/tools/executors/FunctionToolExecutor.js';
import { ToolExecutionFailure } from '../../../../core/infrastructure/ai/tools/executors/ToolExecutionFailure.js';
import { ToolRegistry } from '../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js';
import { SpecTool } from '../../../../core/infrastructure/ai/tools/base/SpecTool.js';
import type { Tool } from '../../../../core/infrastructure/ai/tools/base/Tool.js';
import type { WorkflowEffectCommand } from '../../application/WorkflowEffects.js';
import { up } from '../persistence/db/knex/migrations/workflows/20261206000400_workflow_effect_journal.js';
import { GaiaWorkflowEffects } from './GaiaWorkflowEffects.js';
import { WorkflowOperationJournal, compactWorkflowOperationPayloads } from './WorkflowOperationJournal.js';
import { WorkflowAgentRuns } from './WorkflowAgentRuns.js';
import { WorkflowCapabilityAccess } from './WorkflowCapabilityAccess.js';

describe('Workflow fixed effects with migrated SQLite', () => {
  let db: Knex;
  let command: WorkflowEffectCommand;
  let adapter: GaiaWorkflowEffects;
  let action: sinon.SinonStub;
  let registry: sinon.SinonStubbedInstance<ToolRegistry>;
  let createNotificationOnce: sinon.SinonStub;
  let access: sinon.SinonStubbedInstance<WorkflowCapabilityAccess>;
  const name = 'user_mcp_call_tool';
  const args = { id: 'connection', name: 'write_note', arguments: { body: 'one note' } };

  beforeEach(async () => {
    db = knex({ client: 'better-sqlite3', connection: { filename: ':memory:' }, useNullAsDefault: true });
    await db.schema.createTable('workflow_executions', (table) => {
      table.uuid('id').primary();
      table.string('userId');
      table.integer('sequence');
      table.string('status');
      table.text('contextScope');
      table.string('conversationId');
      table.string('deadline');
      table.boolean('cancelRequested');
    });
    await db.schema.createTable('workflow_steps', (table) => {
      table.uuid('id').primary();
      table.string('operationId');
      table.uuid('executionId');
      table.uuid('supersededByOccurrenceId');
    });
    await up(db);
    await db.schema.alterTable('workflow_effect_operations', (table) => {
      table.text('reviewTarget');
      table.string('decisionKey');
      table.string('decisionReceiptId');
    });
    command = {
      operationId: randomUUID(),
      workflowRunId: randomUUID(),
      ownerId: 'owner',
      stepId: 'note',
      kind: 'tool',
      input: { name, arguments: args },
      contextScope: PERSONAL_CONTEXT_SCOPE,
    };
    await db('workflow_executions').insert({
      id: command.workflowRunId,
      userId: command.ownerId,
      status: 'running',
      contextScope: JSON.stringify(PERSONAL_CONTEXT_SCOPE),
      deadline: new Date(Date.now() + 60000).toISOString(),
      cancelRequested: false,
      sequence: 1,
    });
    access = sinon.createStubInstance(WorkflowCapabilityAccess);
    access.scope.resolves(PERSONAL_CONTEXT_SCOPE);
    Object.defineProperty(access, 'services', { value: { scopes: { resolve: async () => PERSONAL_CONTEXT_SCOPE } } });
    access.prepare.resolves({
      name,
      args,
      preview: args,
      schema: { type: 'object', properties: {} },
      registration: 'mcp',
      reviewTarget: { registrationId: 'mcp', accountId: undefined, deviceId: undefined },
      approvalRequired: true,
    });
    registry = sinon.createStubInstance(ToolRegistry);
    action = sinon.stub().resolves({ ok: true });
    const tool: Pick<Tool, 'id' | 'handle'> = {
      id: 'mcp',
      handle: async (fn, data, owner, _conversation, context) => {
        assert.ok(context?.authorizeDispatch);
        await context.authorizeDispatch();
        return action(fn, data, owner);
      },
    };
    registry.findToolForFunction.returns(tool as Tool);
    registry.getApprovalPolicyForFunction.returns({ mandatory: true, mode: 'always' });
    const executor = new FunctionToolExecutor(registry, undefined, undefined, {
      assertApprovedTool: (...params) => adapter.assertApprovedTool(...params),
    });
    createNotificationOnce = sinon.stub().callsFake(async (id: string) => ({ id }));
    adapter = new GaiaWorkflowEffects(
      access,
      sinon.createStubInstance(WorkflowAgentRuns),
      new WorkflowOperationJournal(db),
      executor,
      { createNotificationOnce },
    );
  });

  afterEach(async () => {
    sinon.restore();
    await db.destroy();
  });

  it('excludes per-request functions from workflow actions and agent tools', async () => {
    const policy = new WorkflowCapabilityAccess({ ...access.services, registry });
    registry.resolveForUser.resolves([{ name: 'present_ui' }, { name }]);
    registry.findToolForFunction.withArgs('present_ui').returns(
      new SpecTool({ id: 'interactiveAnswers', description: 'Interactive answers', requiresExplicitSelection: true, functions: [] }),
    );

    await policy.assertFunctions('owner', PERSONAL_CONTEXT_SCOPE, [name]);
    await assert.rejects(policy.assertFunctions('owner', PERSONAL_CONTEXT_SCOPE, [name, 'present_ui']), {
      statusCode: 403,
      code: 'workflow_function_unavailable',
    });
  });

  async function approve() {
    await adapter.execute(command);
    const request = await adapter.getApproval('owner', command.operationId);
    await adapter.decideApproval('owner', command.operationId, 'approve', request.requestHash);
  }

  it('reuses the persisted GitHub review receipt after a reconciler restart', async () => {
    const name = 'create_pinned_pull_request_review_comment';
    const headSha = 'f'.repeat(40);
    const args = {
      installationId: '7',
      repositoryId: '19',
      repository: 'gaia/demo',
      number: 42,
      headSha,
      path: 'src/score.ts',
      side: 'RIGHT',
      line: 8,
      body: 'Check zero before division.',
    };
    const remote = sinon.stub();
    remote
      .withArgs('GET /repos/{owner}/{repo}/pulls/{pull_number}')
      .resolves({ data: { base: { repo: { id: 19 } }, number: 42, state: 'open', head: { sha: headSha } } });
    const providerReceipt = { id: 114, html_url: 'https://github.com/gaia/demo/pull/42#discussion_r114' };
    const post = remote
      .withArgs('POST /repos/{owner}/{repo}/pulls/{pull_number}/comments')
      .resolves({ data: providerReceipt });
    const credentials = { resolve: sinon.stub().resolves({ token: 'synthetic', grantIdentity: 'grant-1' }) };
    const pinnedReviews = new GithubPinnedReview(
      credentials,
      () => ({ request: remote }) as unknown as Pick<Octokit, 'request'>,
    );
    const github = new GithubTool({ pinnedReviews } as GithubService);
    registry.findToolForFunction.returns(github);
    access.prepare.resolves({
      name,
      args,
      registration: github.id,
      reviewTarget: { registrationId: github.id, accountId: undefined, deviceId: undefined },
      schema: github.getSchemas().find((s) => s.name === name)!.parameters!,
      preview: args,
      approvalRequired: true,
    });
    access.grantIdentity.callsFake((owner, fn, payload) =>
      github.workflowGrantIdentity(fn, owner, payload as Record<string, unknown>),
    );
    command = { ...command, input: { name, arguments: args } };
    await approve();
    const receipt = await adapter.reconcile(command);
    assert.deepEqual(receipt, {
      status: 'completed',
      output: { id: '114', url: providerReceipt.html_url, headSha, repositoryId: '19', number: 42 },
    });
    const restarted = new GaiaWorkflowEffects(
      access,
      sinon.createStubInstance(WorkflowAgentRuns),
      new WorkflowOperationJournal(db),
      sinon.createStubInstance(FunctionToolExecutor),
      { createNotificationOnce },
    );
    assert.deepEqual(await restarted.reconcile(command), receipt);
    sinon.assert.calledOnce(post);
  });

  it('exposes bounded JSON object results for typed step mappings and preserves plain agent output', () => {
    assert.deepEqual(structuredResult('{"hasFinding":true,"line":8}'), { data: { hasFinding: true, line: 8 } });
    for (const text of ['plain result', '{"__proto__":{}}', '[1,2]', '{invalid'])
      assert.deepEqual(structuredResult(text), {});
  });

  it('gives an in-app notification one delivery identity and links to the originating execution', async () => {
    const notification = {
      ...command,
      kind: 'notification' as const,
      input: { title: 'Ready', body: 'Your report is ready.' },
    };
    assert.deepEqual(await adapter.execute(notification), await adapter.reconcile(notification));
    assert.equal(createNotificationOnce.firstCall.args[0], createNotificationOnce.secondCall.args[0]);
    assert.equal(createNotificationOnce.firstCall.args[1].action.href, '/workflow-executions/' + command.workflowRunId);
  });

  it('binds approval to its owner and resolved arguments, consumes one dispatch, and recovers the receipt', async () => {
    assert.deepEqual(await adapter.execute(command), { status: 'waiting', reference: command.operationId });
    assert.equal(action.callCount, 0);
    await assert.rejects(adapter.getApproval('foreign', command.operationId), { statusCode: 404 });
    await assert.rejects(adapter.decideApproval('owner', command.operationId, 'approve', 'wrong'), { statusCode: 409 });
    await approve();
    await Promise.all([adapter.reconcile(command), adapter.reconcile(command)]);
    assert.deepEqual(await adapter.reconcile(command), { status: 'completed', output: { ok: true } });
    assert.equal(action.callCount, 1);
  });

  it('preserves an unknown external outcome without replaying the request', async () => {
    action.rejects(new Error('Transport disconnected'));
    await approve();
    assert.equal((await adapter.reconcile(command)).status, 'needs_attention');
    assert.equal((await adapter.reconcile(command)).status, 'needs_attention');
    assert.equal(action.callCount, 1);
  });

  it('retains the approval and reopens its claim only on proven non-dispatch', async () => {
    action.onFirstCall().rejects(new ToolExecutionFailure('device_busy', true, 'not_executed', 'Device is busy.'));
    await approve();
    assert.equal((await adapter.reconcile(command)).status, 'retryable');
    assert.equal((await adapter.getApproval('owner', command.operationId)).status, 'approved');
    assert.equal((await adapter.reconcile(command)).status, 'completed');
    assert.equal(action.callCount, 2);
  });

  it('does not transfer an approval when the endpoint grant is replaced', async () => {
    access.grantIdentity.resolves('grant-1');
    await approve();
    access.grantIdentity.resolves('grant-2');
    const result = await adapter.reconcile(command);
    assert.equal(result.status, 'needs_attention');
    sinon.assert.notCalled(action);
  });

  it('compacts retained data while preserving its approval identity and preventing effect replay', async () => {
    await approve();
    await adapter.execute(command);
    const before = await adapter.getApproval('owner', command.operationId);
    await db.transaction((trx) => compactWorkflowOperationPayloads(trx, command.workflowRunId));
    const after = await adapter.getApproval('owner', command.operationId);
    assert.equal(after.argumentsPreview, null);
    assert.equal(after.requestHash, before.requestHash);
    assert.equal(after.status, before.status);
    assert.equal((await adapter.reconcile(command)).status, 'needs_attention');
    assert.equal(action.callCount, 1);
  });

  it('denies a mandatory dispatch with no active matching approval and fences cancellation', async () => {
    await adapter.execute(command);
    await assert.rejects(adapter.assertApprovedTool(command.operationId, 'owner', name, args), {
      code: 'tool_approval_required',
    });
    await db('workflow_executions').update({ cancelRequested: true });
    const request = await adapter.getApproval('owner', command.operationId);
    await assert.rejects(adapter.decideApproval('owner', command.operationId, 'approve', request.requestHash), {
      statusCode: 409,
    });
    assert.equal(action.callCount, 0);
  });
});
