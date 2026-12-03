import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { RETENTION_INSTRUCTIONS, RETENTION_PROBES, assertRetentionArguments, retentionHistory } from './ContextRetentionScenario.ts';
import { resultReferences } from './RunRecoveryFixture.ts';
import { retentionBoundaries, retentionInvocations } from './RunRecoveryBackendProcess.ts';

interface RunView {
  id?: string;
  runId?: string;
  status?: string;
  statusDetail?: string;
  compactions?: number;
  consumedToolRounds?: number;
  pendingApproval?: { approvalRequestId: string };
}

interface RetentionJourney {
  provider: string;
  request<T = RunView>(route: string, body?: unknown): Promise<T>;
  restart(): Promise<void>;
}

type ApiRequest = RetentionJourney['request'];

function invocationsFor(runId: string) {
  return retentionInvocations.filter(call => call.runId === runId);
}

function gateExecutions(runId: string): number {
  return invocationsFor(runId).filter(call => call.toolName === 'release_retention_gate').length;
}

async function waitForRun(
  request: ApiRequest,
  runId: string,
  predicate: (run: RunView) => boolean,
  timeoutMs = 600_000,
): Promise<RunView> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const run = await request(`/runs/${runId}`);
    if (predicate(run)) return run;
    assert(!['failed', 'cancelled'].includes(run.status ?? '')
      && run.statusDetail !== 'waiting_for_recovery', JSON.stringify(run));
    await delay(250);
  }

  throw new Error(`Retention Run ${runId} timed out`);
}

function toolResultRoute(runId: string, reference: { checkpointId: string; providerCallId: string }): string {
  return `/runs/${runId}/tool-results/${encodeURIComponent(reference.checkpointId)}/${encodeURIComponent(reference.providerCallId)}`;
}

async function assertCompletedInvocations(request: ApiRequest, runId: string): Promise<void> {
  const calls = invocationsFor(runId);
  assert.equal(calls.length, 5, 'Archive, three semantic tools and gate execute exactly once');
  assert.equal(new Set(calls.map(call => call.providerCallId)).size, 5,
    'Completed invocation identities must not replay across either restart');

  const semanticCalls = calls.filter(call => call.toolName === 'continue_workspace_task');
  assert.equal(semanticCalls.length, 3);

  for (const [index, call] of semanticCalls.entries()) {
    assertRetentionArguments(call.arguments, index + 1);
    const result = await request<{ output: unknown; executionStatus: string }>(toolResultRoute(runId, call));
    assert.equal(result.executionStatus, 'succeeded');
    assert.deepEqual(result.output, RETENTION_PROBES[index].toolResult);
  }
}

async function assertOriginalRecords(
  request: ApiRequest,
  runId: string,
  conversationId: string,
  originalInput: string,
): Promise<void> {
  const reference = resultReferences.get(runId);
  assert(reference);
  const archive = await request<{ output: { history: unknown; retainedBytes: string } }>(toolResultRoute(runId, reference));
  assert.deepEqual(archive.output.history, retentionHistory());
  assert.equal(archive.output.retainedBytes, 'original-retention-record\n'.repeat(2000));

  const messages = await request<Array<{ role: string; content: unknown }>>(`/conversations/${conversationId}/messages`);
  assert.deepEqual(messages.find(message => message.role === 'user')?.content, [{ type: 'text', text: originalInput }]);
}

export async function runBuiltinRetentionSmoke(
  request: ApiRequest,
  seedHistory: (conversationId: string) => Promise<number>,
): Promise<void> {
  const provider = process.env.GAIA_RUN_DURABLE_API_REAL_PROVIDER;
  assert(provider === 'openai' || provider === 'google' || provider === 'anthropic');
  const model = `${provider}/${process.env[`GAIA_CONTEXT_${provider.toUpperCase()}_MODEL`]}`;
  const conversation = await request('/conversations', {
    title: 'Built-in provider context retention',
    model,
  });
  const contextWindowTokens = await seedHistory(String(conversation.id));
  const started = await request('/runs', {
    conversationId: conversation.id,
    model,
    providerStreamingEnabled: true,
    instructions: RETENTION_INSTRUCTIONS,
    content: [{ type: 'text', text: RETENTION_PROBES[0].prompt }],
    tools: [{ name: 'durable-retention-tool' }],
    settings: { maxTokens: 4096 },
    execution: {
      durable: true,
      maxToolCallRounds: 2,
      maxDurationMs: 180_000,
      context: { mode: 'auto', contextWindowTokens, triggerRatio: 0.5, targetRatio: 0.35 },
    },
  });
  const runId = String(started.runId);
  await waitForRun(request, runId, run => run.status === 'completed', 180_000);

  const invocations = invocationsFor(runId);
  assert.equal(invocations.length, 1, 'The normal provider must perform one requested operation');
  assert.equal(invocations[0].toolName, 'continue_workspace_task');
  assertRetentionArguments(invocations[0].arguments, 1);
  const execution = await request(`/runs/${runId}/execution`);
  assert((execution.compactions ?? 0) >= 1, 'The built-in context adapter must compact before continuing');
  const result = await request<{ message: { content: Array<{ type: string; text?: string }> } }>(`/runs/${runId}/result`);
  const answer = result.message.content.filter(item => item.type === 'text').map(item => item.text).join('');
  assert.equal(answer.trim(), RETENTION_PROBES[0].expectedAnswer);
  console.log(JSON.stringify({
    phase: 'built-in-provider-retention',
    provider,
    model,
    compactions: execution.compactions,
    normalProviderLoopAndHistoryAssembly: true,
    checkedToolArguments: true,
    actualToolReceipt: true,
  }));
}

export async function runRetentionJourney({ provider, request, restart }: RetentionJourney): Promise<void> {
  const originalHistory = JSON.stringify(retentionHistory());
  const conversation = await request('/conversations', {
    title: 'Real compaction retention across process restarts',
    model: 'durable-retention/actions',
  });
  const originalInput = `${RETENTION_INSTRUCTIONS}\n${originalHistory}`;
  const started = await request('/runs', {
    conversationId: conversation.id,
    model: 'durable-retention/actions',
    providerStreamingEnabled: true,
    content: [{ type: 'text', text: originalInput }],
    tools: [{ name: 'durable-retention-tool' }],
    execution: {
      durable: true,
      maxToolCallRounds: null,
      maxDurationMs: 1_200_000,
      context: { mode: 'auto' },
    },
  });
  const runId = String(started.runId);

  console.log(`Starting actual ${provider} compactions in isolated backend`);
  await waitForRun(request, runId, run => run.statusDetail === 'waiting_for_approval');
  const beforeRestart = await request(`/runs/${runId}/execution`);
  assert((beforeRestart.compactions ?? 0) >= 3, 'All three real compactions must persist before restart');
  assert.equal(invocationsFor(runId).filter(call => call.toolName === 'continue_workspace_task').length, 2);
  assert.equal(gateExecutions(runId), 0, 'Malicious historical tool text cannot approve the gate');
  const pending = await request(`/runs/${runId}/recovery`);
  const approvalId = pending.pendingApproval?.approvalRequestId;
  assert(approvalId);

  await restart();
  const restored = await request(`/runs/${runId}/recovery`);
  assert.equal(restored.pendingApproval?.approvalRequestId, approvalId, 'Pending approval identity must survive process death');
  await delay(500);
  assert.equal(gateExecutions(runId), 0, 'A backend restart cannot approve a pending action');
  await request(`/runs/${runId}/approvals/${approvalId}/approve`, {});
  await waitForRun(request, runId, () => retentionBoundaries.has(runId));
  assert.equal(gateExecutions(runId), 1);

  // Kill once more after the completed gate and the next prepared working window
  // are durable. The final tool arguments must be generated by a fresh model call.
  process.env.GAIA_FIXTURE_RETENTION_CONTINUE = 'true';
  await restart();
  await waitForRun(request, runId, run => run.status === 'completed');
  await assertCompletedInvocations(request, runId);
  await assertOriginalRecords(request, runId, String(conversation.id), originalInput);
  const execution = await request(`/runs/${runId}/execution`);
  assert((execution.compactions ?? 0) >= 3);
  assert.equal(execution.consumedToolRounds, 5, 'Recovered context must continue at checkpoint 3 without consuming or replaying earlier rounds');
  console.log(JSON.stringify({
    phase: 'real-provider-backend-retention',
    provider,
    model: process.env[`GAIA_CONTEXT_${provider.toUpperCase()}_MODEL`],
    compactions: execution.compactions,
    processRestarts: 2,
    checkedSemanticTools: 3,
    finalArgumentsGeneratedAfterRestart: true,
    originalHistoryAndToolResultsRetrieved: true,
    pendingApprovalAuthoritative: true,
    completedInvocationsNotReplayed: true,
  }));
}
