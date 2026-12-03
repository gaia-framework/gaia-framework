import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { observeRunCompactionCalibration } from '../../../acceptance/runs/RunCompactionCalibration.ts';
import type { RunExecutionSessionFactory } from '../../../../src/core/domain/services/runs/RunExecutionSession.js';
import { runLiveBudgetFetch } from '../../../acceptance/runs/RunLiveRequestBudget.ts';

describe('Run compaction calibration evidence', () => {
  it('measures the exact adapter input before compaction and refuses an out-of-window campaign before provider dispatch', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-calibration-'));
    const evidencePath = join(directory, 'calibration.jsonl');
    let delegated = 0;
    let countedInput: readonly unknown[] | undefined;
    let count = 13000;
    const factory = {
      create: async () => ({
        prepareRequest: async (_binding: unknown, items: unknown[]) => {
          delegated++;

          return [...items];
        }
      })
    } as unknown as RunExecutionSessionFactory;

    observeRunCompactionCalibration(factory, evidencePath);
    const input = {
      authority: { runId: 'calibrated' },
      settings: {
        context: {
          mode: 'auto',
          contextWindowTokens: 24576, triggerRatio: 0.5, targetRatio: 0.15
        }
      },
      signal: new AbortController().signal
    };
    const adapter = {
      contextWindowTokens: 128000,
      reservedOutputTokens: 4096,
      countTokens: async (values: readonly unknown[]) => {
        if (values === items) countedInput = values;

        return values === items ? count : 1000;
      },
      compact: async () => []
    };
    const items = [{ role: 'user' as const, content: 'provider-native preserved input' }];

    try {
      const session = await factory.create(input as never);

      assert.deepEqual(await session.prepareRequest({ provider: 'openai_responses', model: 'azure/gpt-6.1-sol', codecVersion: 1 }, items, adapter), items);
      assert.equal(countedInput, items);
      assert.equal(delegated, 1);
      const record = JSON.parse((await readFile(evidencePath, 'utf8')).trim());

      assert.equal(record.counted, 13000);
      assert.equal(record.trigger, 10240);
      assert.equal(record.usable, 20480);
      assert.equal(record.retainedCount, 1000);
      assert.equal(record.preFramingSummaryHeadroom, 2072);
      assert.equal(record.target, record.retainedCount + record.preFramingSummaryHeadroom, 'Target includes retained context; framing further reduces the summary allowance');
      count = 20481;
      const rejected = await factory.create(input as never);

      await assert.rejects(rejected.prepareRequest({ provider: 'openai_responses', model: 'azure/gpt-6.1-sol', codecVersion: 1 }, items, adapter), /Exact production adapter count/);
      assert.equal(delegated, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('accepts pre-framing headroom 4149 while enforcing actual requested output 3966 through the physical guard', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-framing-'));
    const evidencePath = join(directory, 'calibration.jsonl');
    const budgetPath = join(directory, 'budget.json');
    const items = Array.from({ length: 5 }, () => ({ role: 'user' as const, content: 'bounded retained text' }));
    const factory = { create: async () => ({ prepareRequest: async (_binding: unknown, input: unknown[]) => [...input] }) } as unknown as RunExecutionSessionFactory;

    observeRunCompactionCalibration(factory, evidencePath);
    let dispatched = 0;

    try {
      const session = await factory.create({
        authority: { runId: 'framing' },
        signal: new AbortController().signal,
        settings: { context: { mode: 'auto', contextWindowTokens: 65536, triggerRatio: 0.5, targetRatio: 0.35 } }
      } as never);

      await session.prepareRequest({ provider: 'openai_responses', model: 'azure/gpt-6.1-sol', codecVersion: 1 }, items,
        {
          contextWindowTokens: 1050000,
          reservedOutputTokens: 4096,
          countTokens: async input => input === items ? 32395 : 17355,
          compact: async () => []
        });
      const calibration = JSON.parse((await readFile(evidencePath, 'utf8')).trim());

      assert.equal(calibration.preFramingSummaryHeadroom, 4149);
      await writeFile(budgetPath, JSON.stringify({ limit: 32, physicalRequests: 0, reservedOutputTokens: 0 }));
      const guarded = await runLiveBudgetFetch(budgetPath, async () => {
        dispatched++;

        return new Response('{}');
      }, new Set(['example.test']));

      await guarded('https://example.test/responses', { method: 'POST', body: JSON.stringify({ max_output_tokens: 3966 }) });
      await assert.rejects(guarded('https://example.test/responses', { method: 'POST', body: JSON.stringify({ max_output_tokens: 4097 }) }), /bounded physical output/);
      assert.equal(dispatched, 1);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
