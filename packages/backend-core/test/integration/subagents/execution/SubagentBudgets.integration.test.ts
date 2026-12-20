import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture, type SubagentBackendFixtureOptions } from '../support/backend/SubagentBackendFixture.ts';

describe('Subagent aggregate budget admission through actual HTTP Runs', function() {
  this.timeout(240_000);

  it('shares the input reservation across parent continuations and children without a restart reset', async () => {
    await usingPolicy({ maxReservedInputTokens: 8192 }, async fixture => {
      const id = await start(fixture);
      const run = await paused(fixture, id);

      assert.equal(run.errorCode, 'subagent_budget_exhausted', JSON.stringify(run));
      const workers = (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.equal(workers.length, 2);
      const originalTools = await assertAcceptedSpawnProjection(fixture, id, workers.length);
      const captured = await budget(fixture, id);

      assert.equal(captured.reservedInputTokens, 20, 'Known controlled usage releases the unused 8192-token admission allowance');
      assert.equal(captured.modelRequestCount, 1);
      await fixture.restart();
      assert.equal((await fixture.request(`/runs/${id}`)).value.errorCode, 'subagent_budget_exhausted');
      const recovered = (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.deepEqual(recovered.map(worker => worker.id), workers.map(worker => worker.id));
      assert.deepEqual(await assertAcceptedSpawnProjection(fixture, id, workers.length), originalTools);
      assert.equal((await budget(fixture, id)).modelRequestCount, captured.modelRequestCount);
      await extendAndComplete(fixture, id, { maxReservedInputTokens: 32768 }, workers, originalTools);
      const settled = await budget(fixture, id);

      assert.equal(settled.reservedInputTokens, Number(settled.modelRequestCount) * 20);
      assert.equal(settled.reservedOutputTokens, Number(settled.modelRequestCount) * 5);
    });
  });

  it('rejects missing pricing before exposing any delegated work', async () => {
    await usingPolicy({ maxReservedCostMicroUnits: 1000000 }, async fixture => {
      const id = await start(fixture);

      assert.equal((await paused(fixture, id)).errorCode, 'subagent_budget_pricing_unknown');
      assert.deepEqual((await fixture.request(`/runs/${id}/subagents`)).value.subagents, []);
      assert.equal((await budget(fixture, id)).modelRequestCount, 0);
      await extendAndComplete(fixture, id, { maxReservedCostMicroUnits: null });
    });
  });

  it('applies the same configured cost reservation to child and resumed model requests', async () => {
    await usingPolicy({
      // Admit one request. The 8K fixture reserves a quarter of its window for output,
      // priced at two micro-units per token, plus one per reserved input token.
      maxReservedCostMicroUnits: 8_192 + 2 * 2_048,
      modelReservations: {
        'subagent-fixture/parent': {
          tokenPricingCoversAllUsage: true,
          inputMicroUnitsPerMillion: 1000000,
          outputMicroUnitsPerMillion: 2000000
        },
      }
    }, async fixture => {
      const id = await start(fixture);

      assert.equal((await paused(fixture, id)).errorCode, 'subagent_budget_exhausted');
      const workers = (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Row[];

      assert.equal(workers.length, 2);
      const captured = await budget(fixture, id);

      assert.equal(captured.reservedCostMicroUnits, 30, 'Actual total tokens use the captured qualified rates, not the full allowance forever');
      assert.equal(captured.estimatedCostMicroUnits, 30);
      assert.equal(captured.unknownCostRequests, 0, 'Qualified rates provide a conservative admission bound');
      assert.equal(captured.unresolvedCostRequests, 1, 'A token estimate is not a provider-billed cost receipt');
      await extendAndComplete(fixture, id, { maxReservedCostMicroUnits: 200000 }, workers);
      const settled = await budget(fixture, id);

      assert.equal(settled.estimatedCostMicroUnits, Number(settled.modelRequestCount) * 30);
      assert.equal(settled.unresolvedCostRequests, settled.modelRequestCount);
    });
  });

  it('retains the root deadline while children await human approval and prevents approved work after expiry', async () => {
    await usingPolicy({ maxTaskDurationMs: 15000 }, async fixture => {
      const created = Date.now();
      const id = await start(fixture, true);
      const workers = await waitForWorkers(fixture, id);
      const execution = (await fixture.request(`/runs/${id}/execution`)).value;
      const deadlineAt = String((execution.settings as Row).deadlineAt);

      assert(Date.parse(deadlineAt) >= created + 15000 && Date.parse(deadlineAt) <= Date.now() + 15000);
      assert.equal((execution.settings as Row).maxDurationMs, 15000, 'The default YAML null cannot discard a configured legacy duration');
      const decisions = await Promise.all(workers.map(async worker => {
        const childId = String(worker.latestRunId);

        await until(async () => (await fixture.request(`/runs/${childId}`)).value.statusDetail === 'waiting_for_approval');
        assert.equal((((await fixture.request(`/runs/${childId}/execution`)).value.settings) as Row).deadlineAt, deadlineAt,
          'Children inherit the original absolute deadline, not another fifteen seconds');
        const recovery = await fixture.request(`/runs/${childId}/recovery`);

        return {
          childId,
          approvalId: (recovery.value.pendingApproval as Record<string, unknown>).approvalRequestId
        };
      }));

      await delay(Math.max(1, Date.parse(deadlineAt) + 100 - Date.now()));

      for (const decision of decisions) {
        const response = await fixture.request(`/runs/${decision.childId}/approvals/${decision.approvalId}/approve`, {});

        assert.equal(response.status, 202);
        assert.equal((await paused(fixture, decision.childId)).errorCode, 'execution_deadline_exceeded');
        const recovery = (await fixture.request(`/runs/${decision.childId}/recovery`)).value;
        const tools = ((recovery.partialMessage as Row)?.contentItems ?? []) as Row[];
        const calculators = tools.filter(tool => tool.functionName === 'approval_required_calculator');

        assert.equal(calculators.length, 1, 'The exact approved tool remains visible in recovery');
        assert(calculators.every(tool => tool.status !== 'completed'),
          'An approved tool must not execute after the captured deadline');
        assert.equal((await fixture.request(`/runs/${decision.childId}/resume`, {})).status, 409);
      }

      assert.equal((await paused(fixture, id)).errorCode, 'execution_deadline_exceeded');
      const extendedDeadline = new Date(Date.now() + 60000).toISOString();

      for (const runId of [id, ...decisions.map(decision => decision.childId)]) {
        const current = (await fixture.request(`/runs/${runId}/execution`)).value;

        assert.equal((await fixture.request(`/runs/${runId}/execution/extend`, {
          expectedRevision: current.policyRevision,
          idempotencyKey: `deadline-${runId}`,
          limits: { deadlineAt: extendedDeadline },
        })).status, 200);
      }

      for (const runId of [...decisions.map(decision => decision.childId), id])
        assert.equal((await fixture.request(`/runs/${runId}/resume`, {})).status, 202);

      await finishWithApprovals(fixture, id);

      for (const decision of decisions)
        assert.equal((await fixture.request(`/runs/${decision.childId}`)).value.status, 'completed');
    });
  });
});

type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
type Row = Record<string, unknown>;

async function assertAcceptedSpawnProjection(fixture: Fixture, id: string, count: number) {
  const run = (await fixture.request(`/runs/${id}`)).value;
  const recovery = await fixture.request(`/runs/${id}/recovery`);
  const recovered = recovery.value.partialMessage as { contentItems: Row[] };
  const tools = recovered.contentItems.filter(item => item.type === 'tool_invocation' && item.functionName === 'subagent_spawn');

  assert.equal(tools.length, count);
  assert(tools.every(item => item.status === 'completed' && item.displayResult), JSON.stringify(tools));

  const history = await fixture.request(`/conversations/${run.conversationId}/messages?includeIntermediate=true`);

  assert.equal(history.status, 200);
  assert(Array.isArray(history.value));
  const events = await fixture.readEventSnapshot(id);

  assert(events.includes('event: run.waiting_for_budget'), 'A durable budget wait is observable without a terminal failure');
  assert(!events.includes('event: run.failed'));

  for (const tool of tools)
    assert(events.includes(String(tool.toolInvocationId)), 'Canonical tool events survive the budget pause');

  return tools;
}

async function usingPolicy(policy: SubagentBackendFixtureOptions['subagentPolicy'], action: (fixture: Fixture) => Promise<void>) {
  const fixture = await startSubagentBackendFixture({ subagentPolicy: policy, preserveFailureArtifacts: true });

  try {
    await action(fixture);
  } finally {
    await fixture.close({ preserveDirectory: true });
    console.info('Budget qualification evidence retained:', fixture.diagnosticsDirectory);
  }
}

async function start(fixture: Fixture, approval = false): Promise<string> {
  const model = approval ? 'subagent-fixture/approval' : 'subagent-fixture/parent';
  const conversation = await fixture.request('/conversations', { title: 'Aggregate budget qualification', model, delegation: { enabled: true } });
  assert.equal(conversation.status, 200);
  const run = await fixture.request('/runs', { conversationId: conversation.value.id, model,
    tools: approval ? [{ name: 'approval_required_calculator' }, { name: 'approval_safe_context_lookup' }] : [],
    content: [{ type: 'text', text: 'Complete the deterministic bounded fixture tasks.' }], providerStreamingEnabled: false });
  assert.equal(run.status, 202, JSON.stringify(run.value));
  return String(run.value.runId);
}

async function paused(fixture: Fixture, id: string): Promise<Record<string, unknown>> {
  let run: Record<string, unknown> = {};

  await until(async () => {
    run = (await fixture.request(`/runs/${id}`)).value;
    assert(!['completed', 'failed', 'cancelled'].includes(String(run.status)), JSON.stringify(run));

    return run.statusDetail === 'waiting_for_budget';
  });
  assert.equal(run.status, 'running', `${JSON.stringify(run)}\n${fixture.diagnostics()}`);

  return run;
}

async function budget(fixture: Fixture, id: string): Promise<Row> {
  return (await fixture.request(`/runs/${id}/execution`)).value.sharedBudget as Row;
}

async function extendAndComplete(fixture: Fixture, id: string, limits: Row, initialWorkers?: Row[], originalTools?: Row[]) {
  const before = (await fixture.request(`/runs/${id}`)).value;
  const shared = await budget(fixture, id);
  const extension = { expectedRevision: shared.revision, idempotencyKey: `budget-${id}`, limits };
  const changed = await fixture.request(`/runs/${id}/budget/extend`, extension);

  assert.equal(changed.status, 200, JSON.stringify(changed.value));
  assert.equal((await fixture.request(`/runs/${id}/budget/extend`, extension)).value.revision, changed.value.revision);
  const workers = initialWorkers ?? (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Row[];

  for (const worker of workers) {
    const child = (await fixture.request(`/runs/${worker.latestRunId}`)).value;

    if (child.statusDetail === 'waiting_for_budget') assert.equal((await fixture.request(`/runs/${child.id}/resume`, {})).status, 202);
  }

  assert.equal((await fixture.request(`/runs/${id}/resume`, {})).status, 202);
  await until(async () => {
    const run = (await fixture.request(`/runs/${id}`)).value;

    assert.notEqual(run.status, 'failed', JSON.stringify(run));
    assert.notEqual(run.statusDetail, 'waiting_for_recovery', JSON.stringify(run));

    return run.status === 'completed';
  });
  const after = (await fixture.request(`/runs/${id}`)).value;

  assert.equal(after.id, before.id);
  assert.equal(after.triggerMessageId, before.triggerMessageId);
  const finalWorkers = (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Row[];

  assert.equal(finalWorkers.length, 2, 'Extension must not replay already accepted spawns');

  if (initialWorkers) assert.deepEqual(finalWorkers.map(worker => worker.id).sort(), initialWorkers.map(worker => worker.id).sort());

  const result = (await fixture.request(`/runs/${id}/result`)).value;
  const message = result.message as { id: string; content: Row[] };

  assert.equal(message.content.filter(item => item.functionName === 'subagent_spawn').length, 2);

  if (originalTools) assert.deepEqual(message.content.filter(item => item.functionName === 'subagent_spawn').map(item => item.toolInvocationId),
    originalTools.map(item => item.toolInvocationId), 'Final canonical history keeps the same accepted tool identities');

  const history = (await fixture.request(`/conversations/${after.conversationId}/messages?includeIntermediate=true`)).value as unknown as Array<{ id: string; content: unknown }>;

  assert.deepEqual(history.find(item => item.id === message.id)?.content, message.content, 'Canonical history preserves the same completed tool outcomes after resume');
}

async function finishWithApprovals(fixture: Fixture, id: string) {
  const approved = new Set<unknown>();

  await until(async () => {
    const run = (await fixture.request(`/runs/${id}`)).value;

    assert.notEqual(run.status, 'failed', JSON.stringify(run));

    if (run.status === 'completed') return true;

    const workers = (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Row[];

    for (const worker of workers) {
      const recovery = (await fixture.request(`/runs/${worker.latestRunId}/recovery`)).value;
      const pending = recovery.pendingApproval as Row | undefined;

      if (pending && !approved.has(pending.approvalRequestId)) {
        approved.add(pending.approvalRequestId);
        assert.equal((await fixture.request(`/runs/${worker.latestRunId}/approvals/${pending.approvalRequestId}/approve`, {})).status, 202);
      }
    }

    return false;
  });
}

async function waitForWorkers(fixture: Fixture, id: string): Promise<Array<Record<string, unknown>>> {
  let workers: Array<Record<string, unknown>> = [];

  await until(async () => {
    workers = (await fixture.request(`/runs/${id}/subagents`)).value.subagents as Array<Record<string, unknown>>;

    return workers.length === 2;
  });

  return workers;
}

async function until(predicate: () => Promise<boolean>) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(100);
  }
  assert.fail('The canonical Run did not reach the expected budget state');
}
