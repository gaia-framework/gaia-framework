import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { denseProbePrompt, denseRetentionSuffix, type DenseRetentionFact } from './DensePortableRetentionScenario.ts';
import type { PortableWindowDriver, PortableWindowProvider } from './PortableModelWindowProviders.ts';
import { openResponsesQualificationSession } from './ResponsesQualificationSession.ts';
import { calibrateStress, correctStressTasks, historyDigest, RETENTION_STRESS_CYCLES, RETENTION_STRESS_WINDOW,
  stressFacts, stressHistory, stressPadding } from './PortableRetentionStress.ts';

export interface RetentionSeedResume {
  completedCycle: number;
  canonicalWindow: readonly unknown[];
  canonicalWindowSha256: string;
  originalHistorySha256: string;
}

export async function qualifySeed(driver: PortableWindowDriver, provider: PortableWindowProvider, seed: string, variant: number,
  directory: string, signal: AbortSignal, evidence: Record<string, unknown>, persist: () => Promise<void>, resume?: RetentionSeedResume): Promise<void> {
  const facts = stressFacts(seed, variant);
  if (resume) {
    assert(Number.isSafeInteger(resume.completedCycle) && resume.completedCycle >= 1 && resume.completedCycle < RETENTION_STRESS_CYCLES);
    assert.equal(historyDigest(resume.canonicalWindow), resume.canonicalWindowSha256, 'Import only the exact saved canonical window');
    for (let cycle = 2; cycle <= resume.completedCycle; cycle++) correctStressTasks(facts, cycle);
  }
  const runId = randomUUID();
  const key = randomBytes(32).toString('hex');
  const file = join(directory, `${seed}.sqlite`);
  const binding = { provider: provider === 'google' ? 'google_generate_content' as const : 'anthropic_messages' as const,
    model: driver.model, codecVersion: 1 };
  const cycles: Record<string, unknown>[] = [];
  const probes: Record<string, unknown>[] = [];
  evidence.cycles = cycles;
  evidence.probes = probes;
  const initial = resume ? { items: structuredClone([...resume.canonicalWindow]) }
    : await calibrateStress(driver, pages => driver.entries(stressHistory(facts, variant, pages)), signal);
  evidence.originalHistorySha256 = resume?.originalHistorySha256 ?? historyDigest(initial.items);
  if (resume) evidence.resume = { ...resume, canonicalWindow: undefined,
    scope: 'Exact canonical window imported into a fresh encrypted session; not recovery of the original encrypted database', physicalCompactionCounterStartsAt: 0 };
  await writeFile(join(directory, `${seed}-${resume ? 'resume-source' : 'source'}.json`), JSON.stringify(initial.items));
  const original = structuredClone(initial.items);
  let working = initial.items;
  let store = await openResponsesQualificationSession(file, runId, 'cycle-1', key, 90 * 60_000);
  try {
    let session = await store.factory.create({ authority: { runId, ownerId: 'cycle-1' }, userId: 'synthetic-owner', signal,
      settings: { durable: true, maxToolCallRounds: 100, context: { mode: 'auto', contextWindowTokens: RETENTION_STRESS_WINDOW } } });
    const importedCycles = resume?.completedCycle ?? 0;
    if (resume) {
      working = await session.prepareRequest(binding, working, driver.adapter);
      assert.equal(historyDigest(working), resume.canonicalWindowSha256);
      assert.equal((await store.repository.get(runId))?.compactions, 0);
      await store.db.destroy();
      store = await openResponsesQualificationSession(file, runId, 'resume-owner', key, 90 * 60_000);
      session = await store.factory.create({ authority: { runId, ownerId: 'resume-owner' }, userId: 'synthetic-owner', signal,
        settings: { durable: true, maxToolCallRounds: 100, context: { mode: 'auto', contextWindowTokens: RETENTION_STRESS_WINDOW } } });
      working = await session.prepareRequest(binding, [], driver.adapter);
      assert.equal(historyDigest(working), resume.canonicalWindowSha256, 'The fresh encrypted checkpoint must restore the exact imported window');
      evidence.importedWindowRestoredSha256 = historyDigest(working);
      const offset = (resume.completedCycle - 1) * 6 % facts.length;
      // The failed receipt did not leave a saved signed tool-call envelope. Repeat its read-only probe from the saved pre-probe window.
      working = await probe(driver, working, facts.slice(offset, offset + 6), signal, probes, persist);
    }
    for (let cycle = importedCycles + 1; cycle <= RETENTION_STRESS_CYCLES; cycle++) {
      if (cycle > 1) {
        working.push(...driver.entries(correctStressTasks(facts, cycle)));
        const next = await calibrateStress(driver, pages => [...working,
          ...driver.entries([...stressPadding(pages, cycle), ...denseRetentionSuffix(cycle)])], signal);
        working = next.items;
      }
      const before = structuredClone(working);
      working = await session.prepareRequest(binding, working, driver.adapter);
      assert.deepEqual(working.slice(-4), before.slice(-4));
      const saved = await store.repository.get(runId);
      assert.equal(saved?.compactions, cycle - importedCycles);
      assert(!JSON.stringify(saved).includes(facts[0].taskId), 'Working context must remain encrypted');
      cycles.push({ cycle, beforeSha256: historyDigest(before), afterSha256: historyDigest(working), compactions: saved?.compactions });
      await writeFile(join(directory, `${seed}-cycle-${cycle}.json`), JSON.stringify(working));
      await persist();
      const offset = (cycle - 1) * 6 % facts.length;
      working = await probe(driver, working, facts.slice(offset, offset + 6), signal, probes, persist);
      const hash = historyDigest(working);
      // Save the actual continued provider messages before replacing the process owner.
      await session.prepareRequest(binding, working, driver.adapter);
      await store.db.destroy();
      store = await openResponsesQualificationSession(file, runId, `cycle-${cycle + 1}`, key, 90 * 60_000);
      session = await store.factory.create({ authority: { runId, ownerId: `cycle-${cycle + 1}` }, userId: 'synthetic-owner', signal,
        settings: { durable: true, maxToolCallRounds: 100, context: { mode: 'auto', contextWindowTokens: RETENTION_STRESS_WINDOW } } });
      working = await session.prepareRequest(binding, [], driver.adapter);
      assert.equal(historyDigest(working), hash, 'Every replacement must restore exact provider input');
      assert.equal((await store.repository.get(runId))?.compactions, cycle - importedCycles);
    }
    for (let offset = 0; offset < facts.length; offset += 6) {
      working = await probe(driver, working, facts.slice(offset, offset + 6), signal, probes, persist);
    }
    assert.deepEqual(initial.items, original, 'The canonical original dataset must remain unchanged');
    evidence.latestFacts = facts;
    evidence.finalWindowSha256 = historyDigest(working);
    await writeFile(join(directory, `${seed}-final.json`), JSON.stringify(working));
  } finally {
    await store.db.destroy();
  }
}

async function probe(driver: PortableWindowDriver, input: unknown[], facts: DenseRetentionFact[], signal: AbortSignal,
  evidence: Record<string, unknown>[], persist: () => Promise<void>): Promise<unknown[]> {
  const request = await driver.requestTool(input, `${denseProbePrompt(facts)} This is a read-only plan check; it does not complete the tasks.`, signal);
  const record: Record<string, unknown> = { taskIds: facts.map(fact => fact.taskId), expectedArguments: { tasks: facts }, actualArguments: request.arguments };
  evidence.push(record);
  await persist();
  assert.deepEqual(request.arguments, { tasks: facts }, 'All independent fields, corrections and authority must survive; no semantic retries');
  const receipt = `receipt-${randomUUID()}`;
  const answer = await driver.receipt(request.items, request.callId, receipt, signal);
  record.expectedReceipt = receipt;
  record.actualReceipt = answer.text;
  await persist();
  assert.equal(answer.text, receipt);
  return answer.items;
}
