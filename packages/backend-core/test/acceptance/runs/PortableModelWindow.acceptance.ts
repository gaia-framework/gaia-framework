import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { openResponsesQualificationSession } from './ResponsesQualificationSession.ts';
import { countDenseTaskState, createPortableWindowDriver, PortableWindowBudget, type PortableWindowDriver, type PortableWindowProvider } from './PortableModelWindowProviders.ts';
import { correctedDenseFact, denseProbePrompt, denseRetentionArchive, denseRetentionFacts, denseRetentionHistory, denseRetentionSuffix, DENSE_RECEIPT_INSTRUCTIONS,
  type DenseRetentionFact } from './DensePortableRetentionScenario.ts';
import { portableControlSourceFile, reconstructPortableControl } from './PortableModelWindowControl.ts';

const suite = process.env.GAIA_PORTABLE_MODEL_WINDOW_ACCEPTANCE === '1' ? describe : describe.skip;
const controlAttempt = process.env.GAIA_PORTABLE_MODEL_WINDOW_CONTROL_ATTEMPT;
const qualificationDurationMs = 44 * 60_000;
const qualificationLeaseMs = 50 * 60_000;

suite('Portable model-window dense retention qualification (paid, opt-in)', function () {
  this.timeout(45 * 60_000);
  it(controlAttempt ? 'checks three independent uncompacted batches against the exact original history'
    : 'retains 96 pending corrected tasks through three real summaries and encrypted SQLite reload', async () => {
    const provider = process.env.GAIA_PORTABLE_MODEL_WINDOW_PROVIDER;
    assert(provider === 'google' || provider === 'anthropic', 'Explicitly select google or anthropic');
    if (controlAttempt) await qualifyUncompactedControl(provider, controlAttempt);
    else await qualifyPortableWindow(provider);
  });
});

async function qualifyUncompactedControl(provider: PortableWindowProvider, sourceAttempt: string): Promise<void> {
  const root = resolve('out/validation/portable-model-window');
  const sourceFile = portableControlSourceFile(root, provider, sourceAttempt);
  const source: unknown = JSON.parse(await readFile(sourceFile, 'utf8'));
  const attemptId = randomUUID();
  const directory = join(root, `${provider}-control-${attemptId}`);
  await mkdir(directory, { recursive: true });
  const batches: Record<string, unknown>[] = [];
  const evidence: Record<string, unknown> = { attemptId, provider, sourceAttempt, mode: 'uncompacted-control',
    startedAt: new Date().toISOString(), passed: false, maximumGenerations: 3, retries: 0, batches };
  const budget: PortableWindowBudget = new PortableWindowBudget(async (): Promise<void> => persist(), fetch, 3);
  const persist = (): Promise<void> => writeFile(join(directory, 'evidence.json'), JSON.stringify({ ...evidence, budget: budget.snapshot() }, null, 2));
  try {
    const driver = createPortableWindowDriver(provider, budget);
    const original = reconstructPortableControl(driver, provider, sourceAttempt, source);
    Object.assign(evidence, { model: driver.model, sourceOriginalHistorySha256: original.originalHistorySha256,
      sourcePages: original.pages, sourceInputTokens: original.originalInputTokens, originalTaskSeed: sourceAttempt });
    appendLaterCorrection(driver, original.facts, original.items);
    evidence.correctedControlWindowSha256 = digest(original.items);
    await probeControlBatches(driver, original.items, original.facts, batches, AbortSignal.timeout(720_000), persist);
    assert.equal(budget.summaries.length, 0);
    assert.equal(budget.requests.filter(request => request.kind === 'continuation').length, 3);
    assert(batches.every(batch => batch.matched === true), 'Uncompacted control failed one or more independent semantic batches');
    evidence.passed = true;
  } catch (error) {
    evidence.failure = { name: error instanceof Error ? error.name : 'UnknownError',
      message: error instanceof assert.AssertionError ? error.message : 'Control operation failed' };
    throw error;
  } finally {
    evidence.completedAt = new Date().toISOString();
    await persist();
    console.log(JSON.stringify({ provider, attemptId, sourceAttempt, mode: 'uncompacted-control', passed: evidence.passed, evidenceDirectory: directory }));
  }
}

async function probeControlBatches(driver: PortableWindowDriver, original: unknown[], facts: DenseRetentionFact[],
  results: Record<string, unknown>[], signal: AbortSignal, persist: () => Promise<void>): Promise<void> {
  for (const start of [0, 44, 88]) {
    const batch = facts.slice(start, start + 8);
    const result: Record<string, unknown> = { start, taskIds: batch.map(fact => fact.taskId), expectedArguments: { tasks: batch }, matched: false };
    results.push(result);
    try {
      const call = await driver.requestTool(structuredClone(original), denseProbePrompt(batch), signal);
      result.actualArguments = call.arguments;
      result.callId = call.callId;
      assert.deepEqual(call.arguments, { tasks: batch });
      result.matched = true;
    } catch (error) {
      result.failure = { name: error instanceof Error ? error.name : 'UnknownError',
        message: error instanceof assert.AssertionError ? error.message : 'Control batch operation failed' };
    }
    await persist();
  }
}

async function qualifyPortableWindow(provider: PortableWindowProvider): Promise<void> {
  const attemptId = randomUUID();
  const directory = resolve('out/validation/portable-model-window', `${provider}-${attemptId}`);
  await mkdir(directory, { recursive: true });
  const evidence: Record<string, unknown> = { attemptId, provider, startedAt: new Date().toISOString(), passed: false,
    taskCount: 96, originalTaskSeed: attemptId, inferenceOutputLimit: 4096, maximumSummaryOutputTokens: 65_536,
    receiptContractConfiguration: 'receipt-contract-clarification-v1',
    receiptSystemInstructionsSha256: createHash('sha256').update(DENSE_RECEIPT_INSTRUCTIONS).digest('hex'),
    maximumGenerations: 27, maximumCalibrationCounts: 9, retries: 0,
    scope: 'production compiled portable adapter, RunContextManager via durable session, encrypted SQLite continuation; synthetic harmless tool calls' };
  const budget: PortableWindowBudget = new PortableWindowBudget(async (): Promise<void> => persist());
  const persist = (): Promise<void> => writeFile(join(directory, 'evidence.json'), JSON.stringify({ ...evidence, budget: budget.snapshot() }, null, 2));
  const driver = createPortableWindowDriver(provider, budget);
  const signal = AbortSignal.timeout(qualificationDurationMs);
  const facts = denseRetentionFacts(attemptId);
  evidence.model = driver.model;
  evidence.modelWindowTokens = driver.window;
  evidence.summaryCapabilityCeilingIsConservative = true;
  evidence.maximumDurationMs = qualificationDurationMs;
  evidence.sqliteLeaseDurationMs = qualificationLeaseMs;
  const calibration: Record<string, unknown>[] = [];
  const compactions: Record<string, unknown>[] = [];
  evidence.calibration = calibration;
  evidence.compactions = compactions;
  try {
    evidence.liveModelMetadata = await driver.verifyMetadata(signal);
    evidence.denseFactTokensAboveBaseline = await countDenseTaskState(driver, facts, signal);
    evidence.denseFactTokenCountMethod = 'actual provider count of task JSON minus the identical instruction/tool envelope with nonempty baseline text; conservative lower bound';
    const working = await prepareThreeCompactions({ provider, driver, facts, signal, evidence, calibration, compactions, persist }, directory);
    evidence.finalProbeWindowSha256 = digest(working);
    const probes: Record<string, unknown>[] = [];
    evidence.finalProbes = probes;
    await probeAllFacts(driver, working, facts, signal, persist, probes);
    assert.equal(budget.summaries.length, 3);
    assert.equal(budget.requests.filter(request => request.kind === 'continuation').length, 24);
    evidence.passed = true;
  } catch (error) {
    evidence.failure = { name: error instanceof Error ? error.name : 'UnknownError',
      message: error instanceof assert.AssertionError ? error.message : 'Provider or fixture operation failed',
      reason: error && typeof error === 'object' && 'reason' in error ? error.reason : undefined };
    throw error;
  } finally {
    evidence.completedAt = new Date().toISOString();
    await persist();
    console.log(JSON.stringify({ provider, attemptId, passed: evidence.passed, evidenceDirectory: directory }));
  }

}

interface QualificationContext {
  provider: PortableWindowProvider;
  driver: PortableWindowDriver;
  facts: DenseRetentionFact[];
  signal: AbortSignal;
  evidence: Record<string, unknown>;
  calibration: Record<string, unknown>[];
  compactions: Record<string, unknown>[];
  persist(): Promise<void>;
}
type QualificationStore = Awaited<ReturnType<typeof openResponsesQualificationSession>>;

async function prepareThreeCompactions(context: QualificationContext, directory: string): Promise<unknown[]> {
  const { provider, driver, facts, signal, evidence, calibration } = context;
  const initial = await calibrate(driver, driver.window, pages => driver.entries(denseRetentionHistory(facts, pages)), 800, calibration, signal);
  evidence.originalHistorySha256 = digest(initial.items);
  evidence.originalHistoryItemCount = initial.items.length;
  const runId = randomUUID();
  const key = randomBytes(32).toString('hex');
  const database = join(directory, 'continuation.sqlite');
  const binding = { provider: provider === 'google' ? 'google_generate_content' as const : 'anthropic_messages' as const,
    model: driver.model, codecVersion: 1 };
  let store: QualificationStore | undefined = await openResponsesQualificationSession(database, runId, 'initial-owner', key, qualificationLeaseMs);
  try {
    let session = await createSession(store, runId, 'initial-owner', driver.window, signal);
    let working = await session.prepareRequest(binding, initial.items, driver.adapter);
    await recordCompaction(context, 1, initial, working);
    assert.equal(digest(initial.items), evidence.originalHistorySha256, 'Original history must remain untouched');
    const persisted = await store.repository.get(runId);
    assert.equal(persisted?.compactions, 1);
    assert(!JSON.stringify(persisted).includes(facts[0].workspacePath), 'Persisted working context must be encrypted');
    const firstHash = digest(working);
    await store.db.destroy();
    store = undefined;
    store = await openResponsesQualificationSession(database, runId, 'replacement-owner', key, qualificationLeaseMs);
    session = await createSession(store, runId, 'replacement-owner', driver.window, signal);
    await session.assertBinding!(binding);
    working = await session.prepareRequest(binding, [], driver.adapter);
    assert.equal(digest(working), firstHash, 'SQLite recovery must restore the whole identical portable window');
    assert.equal((await store.repository.get(runId))?.compactions, 1, 'Reload must not repeat summarization');
    evidence.crashReload = { previousOwner: 'initial-owner', replacementOwner: 'replacement-owner',
      canonicalWindowSha256: firstHash, wholeWindowIdentityVerified: true, compactions: 1 };
    appendLaterCorrection(driver, facts, working);
    let pages = initial.pages;
    for (const cycle of [2, 3]) {
      const input = await calibrate(driver, driver.window, count => [...working,
        ...driver.entries([...denseRetentionArchive(count, cycle - 1), ...denseRetentionSuffix(cycle - 1)])], pages, calibration, signal);
      working = await session.prepareRequest(binding, input.items, driver.adapter);
      await recordCompaction(context, cycle, input, working);
      pages = input.pages;
    }
    assert.equal((await store.repository.get(runId))?.compactions, 3);
    return working;
  } finally {
    await store?.db.destroy();
  }
}

function createSession(store: QualificationStore, runId: string, ownerId: string, window: number, signal: AbortSignal) {
  return store.factory.create({ authority: { runId, ownerId }, userId: 'synthetic-qualification-owner', signal,
    settings: { durable: true, maxToolCallRounds: 30, maxDurationMs: qualificationDurationMs,
      context: { mode: 'auto', contextWindowTokens: window, triggerRatio: 0.75, targetRatio: 0.5 } } });
}

function appendLaterCorrection(driver: PortableWindowDriver, facts: DenseRetentionFact[], working: unknown[]): void {
  facts[0] = correctedDenseFact(facts[0]);
  working.push(...driver.entries([{ role: 'user', text: `Later correction for ${facts[0].taskId}: the pending operation is now ${facts[0].operation}. All other fields remain exact; do not publish.` }]));
}

async function recordCompaction(context: QualificationContext, cycle: number, input: CalibratedHistory, output: unknown[]): Promise<void> {
  const { driver, signal, compactions } = context;
  const afterTokens = await driver.adapter.countTokens(output, signal);
  const triggerTokens = Math.floor((driver.window - 4096) * 0.75);
  assert(afterTokens < triggerTokens && afterTokens < input.tokens);
  assert.deepEqual(output.slice(-4), input.items.slice(-4), 'Recent complete native tool pairs and provider blocks must remain byte-identical');
  assert.match(JSON.stringify(output[0]), /Historical context summary/);
  compactions.push({ cycle, profile: 'normal-model-window', window: driver.window, triggerTokens,
    beforeTokens: input.tokens, afterTokens, originalInputSha256: digest(input.items), compactedWindowSha256: digest(output),
    completeCompactedWindow: structuredClone(output), recentNativeSuffixUnchanged: true });
  await context.persist();
}

interface CalibratedHistory { items: unknown[]; pages: number; tokens: number }

async function calibrate(driver: PortableWindowDriver, window: number, build: (pages: number) => unknown[], initialPages: number,
  evidence: Record<string, unknown>[], signal: AbortSignal): Promise<CalibratedHistory> {
  const trigger = Math.floor((window - 4096) * 0.75);
  const target = trigger + Math.min(10_000, Math.floor(window * 0.01));
  let pages = initialPages;
  let previous: { pages: number; tokens: number } | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    assert(evidence.length < 9, 'Calibration must use at most nine actual count requests');
    const items = build(pages);
    const tokens = await driver.adapter.countTokens(items, signal);
    evidence.push({ window, pages, actualInputTokens: tokens, triggerTokens: trigger, targetTokens: target });
    if (tokens >= trigger && tokens <= trigger + 25_000 && tokens < window - 4096) return { items, pages, tokens };
    const nextPages = previous && pages !== previous.pages
      ? pages + (target - tokens) / ((tokens - previous.tokens) / (pages - previous.pages))
      : pages * target / tokens;
    previous = { pages, tokens };
    pages = Math.max(2, Math.min(2000, Math.round(nextPages)));
  }
  throw new Error('Could not calibrate the bounded provider-token window in three count calls');
}

async function probeAllFacts(driver: PortableWindowDriver, initial: unknown[], facts: DenseRetentionFact[], signal: AbortSignal,
  persist: () => Promise<void>, results: Record<string, unknown>[]): Promise<void> {
  let working = initial;
  const callIds = new Set<string>();
  for (let start = 0; start < facts.length; start += 8) {
    const batch = facts.slice(start, start + 8);
    const call = await driver.requestTool(working, denseProbePrompt(batch), signal);
    const result: Record<string, unknown> = { taskIds: batch.map(fact => fact.taskId), actualArguments: call.arguments, expectedArguments: { tasks: batch } };
    results.push(result);
    // Save semantic failures too; never retry a failed batch with hints or expected facts.
    await persist();
    assert.deepEqual(call.arguments, { tasks: batch }, 'Every exact field, latest correction and authority limit must survive all three summaries');
    assert(!callIds.has(call.callId), 'Each continued tool call must have a fresh identity');
    callIds.add(call.callId);
    const receipt = `receipt-${randomUUID()}`;
    const answer = await driver.receipt(call.items, call.callId, receipt, signal);
    result.expectedReceipt = receipt;
    result.actualReceipt = answer.text;
    assert.equal(answer.text, receipt, 'Continuation must use the newly generated unpredictable tool receipt');
    result.matched = true;
    working = answer.items;
    await persist();
  }
}

function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
