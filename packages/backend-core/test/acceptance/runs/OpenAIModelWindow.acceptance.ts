import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { RunContextManager } from '../../../build/src/core/application/services/runs/RunContextManager.js';
import { autonomousContextProfile } from './AutonomousContextProfiles.ts';
import { createRetentionDriver, openAIEntries } from './ContextRetentionProviders.ts';
import { assertRetentionArguments, RETENTION_PROBES } from './ContextRetentionScenario.ts';
import { modelWindowRetentionHistory } from './ModelWindowRetentionHistory.ts';

assert.equal(process.env.GAIA_RUN_MODEL_WINDOW_ACCEPTANCE, 'true', 'Explicit paid model-window qualification opt-in is required');
assert(process.env.OPENAI_API_KEY, 'Supply the existing OpenAI credential');
process.env.GAIA_CONTEXT_OPENAI_MODEL = 'gpt-6.1-sol';
const profile = autonomousContextProfile('openai', 'auto', 'model-window');
const usableTokens = profile.context.contextWindowTokens! - profile.reservedOutputTokens;
const triggerTokens = Math.floor(usableTokens * profile.context.triggerRatio!);
const attemptId = randomUUID();
const outputDirectory = fileURLToPath(new URL('../../../../../out/validation/', import.meta.url));
const evidence: Record<string, unknown> = { attemptId, startedAt: new Date().toISOString(), model: 'gpt-6.1-sol',
  profile, usableTokens, triggerTokens, nativeOutputReservationIsCostGuarantee: false };
const usage: { kind: string; inputTokens: number; outputTokens: number }[] = [];
const reservations: { kind: string; bytes: number; sha256: string }[] = [];
let tokenCountRequests = 0;
let paidInputBytes = 0;
let compactRequests = 0;
let inferenceRequests = 0;
let unaccountedRequests = 0;
const nativeFetch = globalThis.fetch;

async function reserveRequest(url: URL, body: string): Promise<'count' | 'compact' | 'inference'> {
  assert.equal(url.origin, 'https://api.openai.com');
  if (url.pathname.endsWith('/responses/input_tokens')) {
    assert(tokenCountRequests < 12, 'Token count request ceiling exceeded');
    tokenCountRequests++;
    return 'count';
  }
  const compact = url.pathname.endsWith('/responses/compact');
  assert(compact || url.pathname.endsWith('/responses'), 'Unexpected paid provider endpoint');
  if (compact) {
    assert(compactRequests < 1, 'Native compact request ceiling exceeded');
    assert(!('tools' in JSON.parse(body)), 'Native compaction must not enable tools');
    evidence.compactionToolsDisabled = true;
  }
  else {
    assert(inferenceRequests < 6, 'Inference request ceiling exceeded');
    assert.equal(JSON.parse(body).max_output_tokens, 4096, 'Inference output ceiling must remain 4096');
  }
  const bytes = Buffer.byteLength(body, 'utf8');
  assert(paidInputBytes + bytes <= 12_000_000, 'Paid input byte ceiling exceeded');
  if (compact) compactRequests++;
  else inferenceRequests++;
  paidInputBytes += bytes;
  const kind = compact ? 'compact' : 'inference';
  reservations.push({ kind, bytes, sha256: createHash('sha256').update(body).digest('hex') });
  unaccountedRequests++;
  await persistEvidence();
  return kind;
}

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const body = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';
  const kind = await reserveRequest(url, body);
  const response = await nativeFetch(input, init);
  assert(response.ok, `OpenAI ${kind} returned HTTP ${response.status}`);
  if (kind !== 'count') {
    const result = await response.clone().json() as { usage?: { input_tokens: number; output_tokens: number } };
    assert(result.usage, 'Every paid response must include actual usage');
    const { input_tokens: inputTokens, output_tokens: outputTokens } = result.usage;
    assert(Number.isSafeInteger(inputTokens) && inputTokens >= 0 && Number.isSafeInteger(outputTokens) && outputTokens >= 0);
    usage.push({ kind, inputTokens, outputTokens });
    unaccountedRequests--;
    await persistEvidence();
  }
  return response;
};

async function persistEvidence(): Promise<void> {
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(join(outputDirectory, `openai-model-window-${attemptId}.json`), JSON.stringify({ ...evidence,
    budget: { tokenCountRequests, compactRequests, inferenceRequests, paidInputBytes, unaccountedRequests,
      reservedOutputTokens: compactRequests * 8192 + inferenceRequests * 4096,
      actualInputTokens: usage.reduce((sum, item) => sum + item.inputTokens, 0),
      actualOutputTokens: usage.reduce((sum, item) => sum + item.outputTokens, 0), reservations, usage } }, null, 2));
}

try {
  const driver = createRetentionDriver('openai', { contextWindowTokens: profile.context.contextWindowTokens });
  let pages = 1000;
  let items: unknown[] = [];
  let count = 0;
  let history = modelWindowRetentionHistory(pages);
  const calibration: { pages: number; inputTokens: number }[] = [];
  evidence.calibration = calibration;
  for (let attempt = 0; attempt < 4; attempt++) {
    history = modelWindowRetentionHistory(pages);
    items = openAIEntries(history.entries);
    count = await driver.adapter.countTokens(items);
    calibration.push({ pages, inputTokens: count });
    if (count >= 790_000 && count <= 805_000) break;
    pages = Math.round(pages * 797_500 / count);
  }
  assert(count >= 790_000 && count <= 805_000, 'Actual initial token count must approach the normal 75 percent threshold');
  assert.equal(triggerTokens, 784_428);
  assert(count >= triggerTokens && count < usableTokens);
  evidence.actualInitialInputTokens = count;
  const placements: Record<string, unknown>[] = [];
  evidence.factPlacements = placements;
  for (const placement of history.placements) {
    placements.push({ ...placement, prefixInputTokens: await driver.adapter.countTokens(items.slice(0, placement.prefixItems)) });
  }
  const originalItems = JSON.stringify(items);
  const originalHash = createHash('sha256').update(originalItems).digest('hex');
  evidence.originalHistorySha256 = originalHash;
  const prepared = await new RunContextManager().prepare(items, profile.context, driver.adapter);
  assert(prepared.compacted);
  driver.assertCompaction(prepared.items);
  assert(prepared.inputTokens! < triggerTokens);
  evidence.actualCompactedInputTokens = prepared.inputTokens;
  evidence.canonicalOutputSha256 = createHash('sha256').update(JSON.stringify(prepared.items)).digest('hex');
  evidence.compactionItemCount = prepared.items.filter(item => item && typeof item === 'object' && 'type' in item && item.type === 'compaction').length;

  let working = [...prepared.items];
  const checkpoints: Record<string, unknown>[] = [];
  const callIds = new Set<string>();
  evidence.checkpoints = checkpoints;
  for (const [index, probe] of RETENTION_PROBES.entries()) {
    const call = await driver.requestTool(working, probe.prompt);
    const checkpoint: Record<string, unknown> = { checkpoint: index + 1,
      expectedArguments: probe.expectedArguments, actualArguments: call.arguments };
    checkpoints.push(checkpoint);
    assertRetentionArguments(call.arguments, index + 1);
    assert(!callIds.has(call.callId), 'Each checkpoint must produce a fresh tool call');
    callIds.add(call.callId);
    checkpoint.argumentsMatched = true;
    const receipt = `${probe.expectedAnswer}-${randomUUID()}`;
    checkpoint.expectedReceipt = receipt;
    const withResult = driver.appendResult(call.items, call.callId, { ...probe.toolResult, receipt });
    const answer = await driver.answer(withResult);
    checkpoint.actualReceipt = answer.text;
    assert.equal(answer.text, receipt);
    checkpoint.receiptMatched = true;
    working = answer.items;
  }
  assert.equal(JSON.stringify(items), originalItems, 'Native compaction and continuation must not mutate original history');
  assert.equal(createHash('sha256').update(JSON.stringify(items)).digest('hex'), originalHash);
  driver.assertCompaction(prepared.items);
  assert.equal(createHash('sha256').update(JSON.stringify(prepared.items)).digest('hex'), evidence.canonicalOutputSha256);
  evidence.originalHistoryUnchanged = true;
  evidence.canonicalOutputUnchanged = true;
  assert.equal(compactRequests, 1);
  assert.equal(inferenceRequests, 6);
  assert.equal(unaccountedRequests, 0);
  evidence.passed = true;
  console.log(JSON.stringify({ passed: true, attemptId, inputTokens: count, compactedInputTokens: prepared.inputTokens,
    triggerTokens, compactRequests, inferenceRequests, paidInputBytes, usage }));
} catch (error) {
  evidence.passed = false;
  evidence.failure = error instanceof Error ? { name: error.name,
    message: error instanceof assert.AssertionError ? error.message : 'Provider or fixture operation failed' } : { name: 'UnknownError' };
  console.error(`OpenAI model-window qualification failed; inspect attempt ${attemptId}`);
  process.exitCode = 1;
} finally {
  globalThis.fetch = nativeFetch;
  evidence.completedAt = new Date().toISOString();
  await persistEvidence();
}
