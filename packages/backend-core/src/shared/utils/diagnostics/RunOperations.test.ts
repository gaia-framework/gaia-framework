import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { OpenAIClient } from '../../../core/infrastructure/ai/llm/providers/openai/OpenAIClient.js';
import { providerFailure } from '../../../core/infrastructure/services/telemetry/providerFailure.js';
import { ExperienceSchema, FeedbackSchema } from '../../../core/infrastructure/api/v1/requests/runs/RunInspectionRequestSchema.js';
import { contextCounts, observeToolStart, recordOperation, withinRun, type OperationBatch } from './RunOperations.js';
import { generatedDownload, mediaStage } from './MediaStages.js';
import { releaseLabel } from './release.js';

describe('Run operation evidence', () => {
  it('isolates concurrent runs, excludes tool identity and bounds the number of intervals', async () => {
    const batches: OperationBatch[] = [];
    await Promise.all([5, 125].map(n => withinRun(async () => {
      contextCounts({ count: n, invalid: -1 });
      await delay(2);
      for (let i = 0; i < n; i++) {
        observeToolStart(n === 5 ? 'private-name' : String(i % 2));
        recordOperation({ kind: 'tool', name: 'other', status: 'completed', at: new Date().toISOString() });
      }
    }, batch => batches.push(batch))));
    const short = batches.find(b => b.context.count === 5)!;
    const long = batches.find(b => b.context.count === 125)!;
    assert.deepEqual(short.warnings, ['repeated_tool']);
    assert.equal(short.operations.length, 6);
    assert.equal(long.operations.length, 101);
    assert.equal(long.truncated, true);
    assert.deepEqual(long.warnings, []);
    assert(!/private-name|invalid/.test(JSON.stringify(batches)));
  });

  it('distinguishes the first measured context from later prepared inputs', async () => {
    const records: OperationBatch[] = [];
    await withinRun(async () => {
      contextCounts({ preparedInputTokens: undefined });
      contextCounts({ preparedInputTokens: 0 });
      contextCounts({ preparedInputTokens: 200 });
    }, batch => records.push(batch));

    assert.equal(records[0].context.firstPreparedInputTokens, 0);
    assert.equal(records[0].context.preparedInputTokens, 200);
  });

  it('preserves successful results and the original error even if the writer fails', async () => {
    const fail = () => { throw new Error('unavailable'); };
    assert.equal(await withinRun(async () => 42, fail), 42);
    const error = new Error('generation failed');
    await assert.rejects(withinRun(async () => { throw error; }, fail), failure => failure === error);
  });

  it('captures nested fetches and failed saves without re-executing a provider', async () => {
    let calls = 0;
    const records: OperationBatch[] = [];
    await withinRun(async () => {
      const result = await mediaStage('video', 'provider', async () => {
        calls++;
        return generatedDownload(async () => 17);
      });
      assert.equal(result, 17);
      await assert.rejects(mediaStage('video', 'save', async () => { throw new Error('private'); }));
      await generatedDownload(async () => 'unrelated');
    }, batch => records.push(batch));
    assert.equal(calls, 1);
    assert.deepEqual(records[0].operations.slice(1).map(o => [o.name, o.status]), [
      ['video_download', 'completed'], ['video_provider', 'completed'], ['video_save', 'failed'],
    ]);
    assert(!JSON.stringify(records).includes('private'));
  });

  it('observes a real SDK retry, without exposing identifiers or counting it as a new decision', async () => {
    let attempts = 0;
    let retryCallback = 0;
    const client = new OpenAIClient({
      apiKey: 'isolated-test', maxRetries: 1,
      onRetry: () => { retryCallback++; },
      fetch: async () => ++attempts === 1
        ? Response.json({ error: { message: 'private' } }, { status: 429, headers: { 'retry-after-ms': '12' } })
        : Response.json({ object: 'list', data: [] }),
    });
    const records: OperationBatch[] = [];
    await withinRun(async () => client.withOptions({ timeout: 5000 }).withOptions({ maxRetries: 1 }).models.list(), batch => {
      records.push(batch);
    });
    function getRows() { return records[0].operations.filter(o => o.kind === 'retry'); }
    assert.equal(attempts, 2);
    assert.equal(retryCallback, 1);
    assert.equal(getRows().length, 2);
    assert.equal(getRows()[0].httpStatus, 429);
    assert.equal(getRows()[1].retries, 1);
    assert((getRows()[1].waitMs ?? -1) >= 0);
    assert(!JSON.stringify(records).includes('private'));
  });

  it('limits error, release, feedback and platform labels to supported dimensions', () => {
    assert.equal(releaseLabel('owner/private'), 'unknown');
    assert.equal(releaseLabel('v2.3.4'), '2.3.4');
    assert.equal(providerFailure({ status: 429, code: 'insufficient_credits' }).reason, 'insufficient_quota');
    assert.equal(providerFailure({ code: 'private', message: 'private' }).reason, 'unknown');
    assert.equal(providerFailure({ status: 429 }).reason, 'rate_limited');
    assert.equal(providerFailure({ status: 503 }).reason, 'provider_unavailable');
    assert.equal(FeedbackSchema.safeParse({ rating: 'positive', reason: 'other' }).success, false);
    assert.equal(FeedbackSchema.safeParse({ rating: 'negative', text: 'private' }).success, false);
    const sample = { stage: 'first_text', durationMs: 0 };
    for (const platform of ['web', 'android', 'ios', 'windows']) {
      const event = { stage: 'first_text', outcome: 'started', count: 1 };
      const batch = { platform, samples: [], coverage: [event] };
      assert(ExperienceSchema.safeParse(batch).success);
      assert(!ExperienceSchema.safeParse({ ...batch, coverage: [] }).success);
      assert(!ExperienceSchema.safeParse({ ...batch, coverage: [event, event] }).success);

      for (const bad of [{ count: 0 }, { count: 1_000_001 }, { outcome: 'received' }, { userId: 'private' }]) {
        assert(!ExperienceSchema.safeParse({ ...batch, coverage: [{ ...event, ...bad }] }).success);
      }

      assert(ExperienceSchema.safeParse({ platform, samples: [sample], coverage: [] }).success);
      assert(ExperienceSchema.safeParse({ platform, samples: [sample] }).success);
      assert(!ExperienceSchema.safeParse({ platform, samples: Array(25).fill(sample) }).success);
      assert(!ExperienceSchema.safeParse({ platform, samples: [{ ...sample, runId: 'private' }] }).success);
    }
  });
});
