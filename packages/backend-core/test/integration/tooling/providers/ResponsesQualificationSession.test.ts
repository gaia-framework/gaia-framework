import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openResponsesQualificationSession } from '../../../acceptance/runs/ResponsesQualificationSession.ts';

describe('Responses qualification SQLite fixture', () => {
  it('reloads encrypted context with a new fenced session and rejects old authority', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-responses-session-test-'));
    const runId = randomUUID();
    const file = join(directory, 'context.sqlite');
    const key = randomBytes(32).toString('hex');
    const binding = {
      provider: 'openai_responses' as const,
      model: 'azure/gpt-6.1-sol',
      codecVersion: 2,
      transportIdentity: 'ab'.repeat(32)
    };
    const settings = { durable: true, maxToolCallRounds: 4, context: { mode: 'disabled' as const } };
    const firstOpenedAt = Date.now();
    let store = await openResponsesQualificationSession(file, runId, 'first', key);

    try {
      const defaultLease = await store.db('run_processing_leases').where({ runId }).first();

      assert(new Date(defaultLease.expiresAt).getTime() >= firstOpenedAt + 20 * 60_000);
      assert(new Date(defaultLease.expiresAt).getTime() <= Date.now() + 20 * 60_000);
      const first = await store.factory.create({
        authority: { runId, ownerId: 'first' },
        userId: 'owner',
        settings,
        signal: new AbortController().signal
      });

      await first.prepareRequest(binding, ['original corrected task context']);
      const before = await store.repository.get(runId);

      assert.equal((before?.workingContext?.[0] as Record<string, unknown>).version, 3);
      assert(!JSON.stringify(before).includes('original corrected task context'));
      await store.db.destroy();
      const replacementOpenedAt = Date.now();

      store = await openResponsesQualificationSession(file, runId, 'replacement', key, 50 * 60_000);
      const extendedLease = await store.db('run_processing_leases').where({ runId }).first();

      assert(new Date(extendedLease.expiresAt).getTime() >= replacementOpenedAt + 50 * 60_000);
      assert(new Date(extendedLease.expiresAt).getTime() <= Date.now() + 50 * 60_000);
      const second = await store.factory.create({
        authority: { runId, ownerId: 'replacement' },
        userId: 'owner',
        settings,
        signal: new AbortController().signal
      });

      await second.assertBinding(binding);
      assert.deepEqual(await second.prepareRequest(binding, []), ['original corrected task context']);
      const saved = await store.repository.get(runId);

      assert(saved);
      await assert.rejects(store.repository.save(saved, { runId, ownerId: 'first' }), { code: 'run_recovery_required' });
      await assert.rejects(second.assertBinding({ ...binding, transportIdentity: 'cd'.repeat(32) }), { code: 'run_recovery_required' });
    } finally {
      await store.db.destroy();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
