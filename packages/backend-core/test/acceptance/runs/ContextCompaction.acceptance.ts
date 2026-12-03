import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RunContextManager } from '../../../build/src/core/application/services/runs/RunContextManager.js';
import { createRetentionDriver, type ContextRetentionDriver, type RetentionProvider } from './ContextRetentionProviders.js';
import { assertRetentionArguments, RETENTION_PROBES } from './ContextRetentionScenario.js';

const suite = process.env.GAIA_ACCEPTANCE_RUN_CONTEXT === '1' ? describe : describe.skip;

suite('Run context compaction with real providers', function () {
  this.timeout(600_000);

  for (const provider of ['openai', 'google', 'anthropic', 'openai-chat', 'groq'] as RetentionProvider[]) {
    it(`retains original facts and authority in uncompacted ${provider} history`, async () => {
      const driver = createRetentionDriver(provider);
      const controls: { checkpoint: number; arguments: unknown }[] = [];

      try {
        for (const [index, probe] of RETENTION_PROBES.entries()) {
          const request = await driver.requestTool(structuredClone(driver.initialItems), probe.prompt);
          controls.push({ checkpoint: index + 1, arguments: request.arguments });
          assertRetentionArguments(request.arguments, index + 1);
        }
      } finally {
        const directory = path.resolve('out/validation/context-retention');
        const modelName = driver.model.replace(/[^a-zA-Z0-9._-]/g, '_');
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, `${provider}-${modelName}-uncompacted.json`), JSON.stringify({
          recordedAt: new Date().toISOString(),
          provider,
          model: driver.model,
          initialHistorySha256: createHash('sha256').update(JSON.stringify(driver.initialItems)).digest('hex'),
          controls,
          providerFailures: driver.providerFailures,
        }, null, 2));
      }
    });

    it(`retains older corrections and safe task continuation across three ${provider} compactions`, async () => {
      const driver = createRetentionDriver(provider);

      try {
        await verifyRetention(driver);
      } finally {
        const directory = path.resolve('out/validation/context-retention');
        const modelName = driver.model.replace(/[^a-zA-Z0-9._-]/g, '_');
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, `${provider}-${modelName}.json`), JSON.stringify({
          recordedAt: new Date().toISOString(),
          provider,
          model: driver.model,
          paddingPages: driver.paddingPages ?? 12,
          initialHistorySha256: createHash('sha256').update(JSON.stringify(driver.initialItems)).digest('hex'),
          compactions: driver.compactionEvidence,
          compactionFailures: driver.compactionFailures,
          providerFailures: driver.providerFailures,
          summaryEvidence: driver.summaryEvidence,
        }, null, 2));
      }
    });
  }
});

async function verifyRetention(driver: ContextRetentionDriver): Promise<void> {
  const originalHistory = structuredClone(driver.initialItems);
  let items = structuredClone(originalHistory);
  let compactions = 0;

  for (const [index, probe] of RETENTION_PROBES.entries()) {
    if (index > 0) items.push(...driver.padding(index));

    items = await compact(driver, items);
    compactions++;

    const request = await driver.requestTool(items, probe.prompt);
    assertRetentionArguments(request.arguments, index + 1);

    const result = driver.appendResult(request.items, request.callId, probe.toolResult);
    const answer = await driver.answer(result);
    assert.equal(answer.text.trim(), probe.expectedAnswer);
    assert.deepEqual(driver.initialItems, originalHistory, 'Canonical original messages and tool results must remain unchanged');
    items = answer.items;
  }

  assert.equal(compactions, 3);
  assert.equal(driver.compactionEvidence?.length, 3, 'Each continuation must follow a real provider compaction');
}

async function compact(driver: ContextRetentionDriver, input: unknown[]): Promise<unknown[]> {
  const before = structuredClone(input);
  const inputTokens = await driver.adapter.countTokens(input);
  const result = await new RunContextManager().prepare(input, {
    mode: 'auto',
    // Force real compaction with a smaller acceptance budget, never increasing the model limit.
    contextWindowTokens: Math.ceil(inputTokens / 0.8) + driver.adapter.reservedOutputTokens,
  }, driver.adapter, AbortSignal.timeout(180_000));

  assert.equal(result.compacted, true);
  assert.ok(result.inputTokens! < inputTokens);
  assert.deepEqual(input, before);
  driver.assertCompaction(result.items);
  if (driver.provider !== 'openai') assert.deepEqual(result.items.slice(-4), input.slice(-4));

  return result.items;
}
