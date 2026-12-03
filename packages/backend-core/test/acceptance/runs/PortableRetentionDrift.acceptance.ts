import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createPortableWindowDriver, PortableWindowBudget, type PortableWindowProvider } from './PortableModelWindowProviders.ts';
import { DENSE_RECEIPT_INSTRUCTIONS } from './DensePortableRetentionScenario.ts';
import { qualifySeed } from './PortableRetentionDriftJourney.ts';
import { RETENTION_STRESS_CYCLES, RETENTION_STRESS_SEEDS, RETENTION_STRESS_WINDOW } from './PortableRetentionStress.ts';

const suite = process.env.GAIA_PORTABLE_RETENTION_DRIFT === '1' ? describe : describe.skip;

suite('Portable varied dense retention over eight compactions (paid, opt-in)', function () {
  this.timeout(5_400_000);
  it('preserves three independent datasets, corrections and authority through durable reloads', async () => {
    const provider = process.env.GAIA_PORTABLE_RETENTION_PROVIDER;
    assert(provider === 'google' || provider === 'anthropic', 'Explicitly select google or anthropic');
    await qualifyDrift(provider);
  });
});

async function qualifyDrift(provider: PortableWindowProvider): Promise<void> {
  const attemptId = randomUUID();
  const directory = resolve('out/validation/portable-retention-drift', `${provider}-${attemptId}`);
  await mkdir(directory, { recursive: true });
  const evidence: Record<string, unknown> = { attemptId, provider, startedAt: new Date().toISOString(), passed: false,
    profile: 'explicit-96000-token-stress-window', contextWindowTokens: RETENTION_STRESS_WINDOW,
    receiptContractConfiguration: 'receipt-contract-clarification-v1',
    receiptSystemInstructionsSha256: createHash('sha256').update(DENSE_RECEIPT_INSTRUCTIONS).digest('hex'),
    independentSeeds: RETENTION_STRESS_SEEDS, cyclesPerSeed: RETENTION_STRESS_CYCLES, retries: 0,
    scope: 'compiled portable adapter and durable encrypted SQLite session; actual model arguments and unpredictable receipts' };
  const compiledAdapter = await readFile(new URL('../../../build/src/core/infrastructure/ai/llm/context/PortableContextAdapter.js', import.meta.url));
  evidence.compiledAdapterSha256 = createHash('sha256').update(compiledAdapter).digest('hex');
  await writeFile(join(directory, 'compiled-PortableContextAdapter.js'), compiledAdapter);
  const persist = (): Promise<void> => writeFile(join(directory, 'evidence.json'), JSON.stringify({ ...evidence, budget: budget.snapshot() }, null, 2));
  const budget: PortableWindowBudget = new PortableWindowBudget(persist, fetch, 96, {
    maximumCounts: 292, maximumSummaryRequests: 24, maximumContinuationRequests: 72,
    maximumSummaryOutputTokens: 32_768, maximumInputBytes: 18_000_000,
  });
  const driver = createPortableWindowDriver(provider, budget, { contextWindowTokens: RETENTION_STRESS_WINDOW, maxSummaryOutputTokens: 32_768 });
  const signal = AbortSignal.timeout(5_280_000);
  const seeds: Record<string, unknown>[] = [];
  evidence.datasets = seeds;
  try {
    evidence.model = driver.model;
    evidence.metadata = await driver.verifyMetadata(signal);
    for (let variant = 0; variant < RETENTION_STRESS_SEEDS; variant++) {
      const seed = randomUUID();
      const record: Record<string, unknown> = { seed, variant, passed: false };
      seeds.push(record);
      await qualifySeed(driver, provider, seed, variant, directory, signal, record, persist);
      record.passed = true;
      await persist();
    }
    assert.equal(budget.summaries.length, RETENTION_STRESS_CYCLES * RETENTION_STRESS_SEEDS);
    assert.equal(budget.requests.filter(request => request.kind === 'continuation').length, 72);
    evidence.passed = true;
  } catch (error) {
    evidence.failure = { name: error instanceof Error ? error.name : 'UnknownError',
      message: error instanceof assert.AssertionError ? error.message : 'Provider or fixture operation failed' };
    throw error;
  } finally {
    evidence.completedAt = new Date().toISOString();
    await persist();
    console.log(JSON.stringify({ provider, attemptId, passed: evidence.passed, evidenceDirectory: directory }));
  }
}
