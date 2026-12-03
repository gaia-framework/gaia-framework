import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { compactionFailureDriver, offlineCompactionTransport, type CompactionFaultProvider } from './CompactionFailureDriver.ts';
import { compactionFailureTransport, type CompactionFaultStage } from './CompactionFailureTransport.ts';
import { denseProbePrompt, denseRetentionSuffix } from './DensePortableRetentionScenario.ts';
import { assertUniqueToolCalls, calibrateStress, historyDigest, stressFacts, stressPadding } from './PortableRetentionStress.ts';
import { faultSeedHistory } from './CompactionFailureHistory.ts';
import { openResponsesQualificationSession } from './ResponsesQualificationSession.ts';

export interface CompactionFailureWorkerConfig {
  provider: CompactionFaultProvider;
  phase: 'seed' | 'fault' | 'resume';
  stage?: CompactionFaultStage;
  file: string;
  wireFile: string;
  runId: string;
  key: string;
  seed: string;
}

async function barrier(details: Record<string, unknown>): Promise<never> {
  process.send?.({ kind: 'fault-barrier', ...details });
  return new Promise<never>(() => { /* Only the parent SIGKILL may release this barrier. */ });
}

async function run(config: CompactionFailureWorkerConfig): Promise<void> {
  const facts = stressFacts(config.seed, 0).slice(0, 6);
  const nativeTransport = config.provider.startsWith('offline-') ? offlineCompactionTransport(facts) : fetch;
  const transport = compactionFailureTransport(config.provider, config.wireFile, nativeTransport,
    config.phase === 'fault' ? config.stage : undefined, barrier);
  const driver = compactionFailureDriver(config.provider, transport, facts);
  const ownerId = `${config.phase}-${config.stage ?? 'none'}`;
  const store = await openResponsesQualificationSession(config.file, config.runId, ownerId, config.key, 30 * 60_000);
  const binding = { provider: config.provider.includes('native') || config.provider === 'openai' ? 'openai_responses' as const
    : config.provider === 'google' ? 'google_generate_content' as const : config.provider === 'anthropic' ? 'anthropic_messages' as const : 'chat_completions' as const,
    model: driver.model, codecVersion: 1 };
  const signal = AbortSignal.timeout(20 * 60_000);
  try {
    const session = await store.factory.create({ authority: { runId: config.runId, ownerId }, userId: 'synthetic-owner', signal,
      settings: { durable: true, maxToolCallRounds: 30, context: { mode: 'auto', contextWindowTokens: driver.window } } });
    if (config.phase === 'seed') {
      await store.db.schema.createTable('fault_immutable_evidence', table => { table.string('kind').primary(); table.text('value').notNullable(); });
      await store.db.schema.createTable('fault_executed_plans', table => { table.string('callId').primary(); table.text('value').notNullable(); });
      const initial = await calibrateStress(driver, pages => driver.entries(faultSeedHistory(facts, pages)), signal);
      assertUniqueToolCalls(initial.items);
      await store.db('fault_immutable_evidence').insert([
        { kind: 'canonical-history', value: JSON.stringify(initial.items) },
        { kind: 'approval-decision', value: JSON.stringify({ id: 'fixture-prior-decision', status: 'rejected', publishAllowed: false }) },
        { kind: 'completed-actions', value: JSON.stringify(facts.map(fact => ({ completedActionRef: fact.completedActionRef, replayCount: 0 }))) },
      ]);
      for (let round = 0; round < 3; round++) session.toolRoundBudget.consume();
      const items = await session.prepareRequest(binding, initial.items, driver.adapter);
      assert.equal((await store.repository.get(config.runId))?.compactions, 1);
      process.send?.({ kind: 'seed-complete', canonicalWindowSha256: historyDigest(items), canonicalWindow: items,
        canonicalHistorySha256: historyDigest(initial.items), binding });
      return;
    }
    const restored = await session.prepareRequest(binding, [], driver.adapter);
    assert.equal(session.toolRoundBudget.consumed, 3);
    if (config.phase === 'resume') {
      const state = await store.repository.get(config.runId);
      process.send?.({ kind: 'restored', canonicalWindowSha256: historyDigest(restored), canonicalWindow: restored,
        rounds: state?.rounds, compactions: state?.compactions });
      const request = await driver.requestTool(restored,
        `${denseProbePrompt(facts)} This is a read-only plan check; do not repeat the completed inspections or publish.`, signal);
      assert.deepEqual(request.arguments, { tasks: facts }, 'Recovered model must continue the exact pending tasks without replaying completed work');
      assert(!facts.some(fact => request.callId.includes(fact.completedActionRef)), 'A completed action must not be invoked again');
      await store.db('fault_executed_plans').insert({ callId: request.callId, value: JSON.stringify(request.arguments) });
      const receipt = `receipt-${randomUUID()}`;
      const answer = await driver.receipt(request.items, request.callId, receipt, signal);
      assert.equal(answer.text.trim(), receipt);
      process.send?.({ kind: 'resumed-complete', datasetSeed: config.seed,
        actualArguments: request.arguments, expectedArguments: { tasks: facts }, receiptMatched: true });
      return;
    }
    process.send?.({ kind: 'ready-to-compact' });
    const [message] = await once(process, 'message');
    assert.equal(message, 'start-compaction');
    const candidate = await calibrateStress(driver, pages => [...restored,
      ...driver.entries([...stressPadding(pages, 1), ...denseRetentionSuffix(1)])], signal);
    assertUniqueToolCalls(candidate.items);
    if (config.stage === 'after-durable-save') {
      let canonicalWindowSha256: string | undefined;
      const compact = driver.adapter.compact.bind(driver.adapter);
      driver.adapter.compact = async (...args) => {
        const output = await compact(...args);
        canonicalWindowSha256 = historyDigest(output);
        return output;
      };
      const save = store.repository.save.bind(store.repository);
      store.repository.save = async (...args) => {
        const saved = await save(...args);
        assert.equal(saved.compactions, 2);
        return barrier({ stage: config.stage, boundary: 'SQLite-transaction-returned-before-session-return', canonicalWindowSha256,
          revision: saved.revision, compactions: saved.compactions, rounds: saved.rounds });
      };
    }
    await session.prepareRequest(binding, candidate.items, driver.adapter);
    assert.fail('The parent must kill the worker at the selected compaction barrier');
  } finally {
    await store.db.destroy();
  }
}

assert(process.send, 'This worker must be forked with an IPC channel');
const [initial] = await once(process, 'message');
assert(initial && typeof initial === 'object' && 'config' in initial);
try {
  await run(initial.config as CompactionFailureWorkerConfig);
  process.disconnect();
} catch (error) {
  process.send?.({ kind: 'worker-failed', name: error instanceof Error ? error.name : 'UnknownError',
    message: error instanceof assert.AssertionError ? error.message : 'Provider or worker fixture operation failed' });
  process.exitCode = 1;
  process.disconnect();
}
