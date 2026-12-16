import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import createKnex, { type Knex } from 'knex';
import { KnexRunDao } from '../../../../src/core/infrastructure/persistence/dao/knex/KnexRunDao.js';
import { KnexMediaReferenceRecorder } from '../../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import type { LoggerService } from '../../../../src/core/domain/ports/services/LoggerService.js';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';

describe('Delegated Run startup cleanup and retained canonical history (standalone)', function () {
  this.timeout(900_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
  let db: Knex;

  async function openFixture(options: { pauseActiveForStartupRecovery?: boolean } = {}) {
    fixture = await startSubagentBackendFixture({ ...options, runLeaseTiming: 'fast', startupTimeoutMs: 300_000 });
    db = createKnex({ client: 'better-sqlite3', connection: { filename: join(fixture.diagnosticsDirectory, 'candidate.sqlite') }, useNullAsDefault: true });
  }
  afterEach(async () => { await db?.destroy(); await fixture?.close(); });

  it('recovers active root and child snapshots older than the production cleanup cutoff while failing ordinary interrupted work', async () => {
    await openFixture({ pauseActiveForStartupRecovery: true });
    const first = await start('Fixture pause before first response');
    const second = await start('Fixture children paused before first response');
    const markers = await waitForMarkers();
    assert(markers.some(marker => marker.runId === first.runId && marker.role === 'root'));
    const children = markers.filter(marker => marker.role === 'child');
    assert.equal(children.length, 2);
    const pausedIds = [first.runId, ...children.map(child => child.runId)];
    const old = Date.now() - 120_000;
    const ordinaryId = randomUUID();

    await db.transaction(async trx => {
      // Take the SQLite write lock before reading. Otherwise a concurrent
      // lease refresh can invalidate the read snapshot before the INSERT.
      await trx('runs').whereIn('id', pausedIds).update({ updatedAt: old });
      const original = await trx('runs').where({ id: first.runId }).first();
      await trx('runs').insert({ ...original, id: ordinaryId, status: 'running', statusDetail: null,
        createdAt: old, updatedAt: old, subagentId: null, parentRunId: null, rootRunId: null });
    });
    for (const id of pausedIds) {
      const run = await db('runs').where({ id }).first();
      assert.equal(run.status, 'running');
      assert.equal(run.statusDetail, null);
      assert(await db('run_execution_snapshots').where({ runId: id }).first(), 'The real engine must have saved a restart snapshot');
    }
    await writeFile(join(fixture.diagnosticsDirectory, 'startup-recovery-resumed'), 'replacement may continue', { mode: 0o600 });

    await fixture.restart();

    for (const id of [first.runId, second.runId, ...children.map(child => child.runId)]) {
      const recovered = await terminal(id);
      const stored = await db('runs').where({ id }).first('errorMessage');
      assert.equal(recovered.status, 'completed', `${JSON.stringify({ runId: id, status: recovered.status, storedErrorMessage: stored.errorMessage })}\n${fixture.diagnostics()}`);
    }
    const ordinary = (await fixture.request(`/runs/${ordinaryId}`)).value;
    assert.equal(ordinary.status, 'failed');
    assert(String((await db('runs').where({ id: ordinaryId }).first('errorMessage')).errorMessage).includes('interrupted'));
    const events = await fixture.readEvents(first.runId);
    assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
    assert(!events.includes('event: run.failed'));
  });

  it('keeps terminal root and child history readable through retention and removes descendants on canonical parent deletion', async () => {
    await openFixture();
    const { runId, conversationId } = await start('Fixture retained completed history');
    assert.equal((await terminal(runId)).status, 'completed');
    const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
    assert.equal(workers.length, 2);
    const before = await Promise.all(workers.map(worker => fixture.request(`/subagents/${worker.id}/runs`)));
    const childIds = before.flatMap(reply => (reply.value.runs as Array<Record<string, unknown>>).map(run => String(run.id)));
    const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as LoggerService;
    const dao = new KnexRunDao(logger, db, new KnexMediaReferenceRecorder());

    await dao.deleteTerminalRunsOlderThan(new Date(Date.now() + 1000), 1000);

    assert.equal((await fixture.request(`/runs/${runId}`)).status, 200);
    for (let index = 0; index < workers.length; index++) {
      const worker = workers[index];
      const detail = await fixture.request(`/subagents/${worker.id}`);
      assert.equal(detail.status, 200);
      assert.equal(typeof detail.value.assignment, 'string');
      assert.deepEqual((await fixture.request(`/subagents/${worker.id}/runs`)).value, before[index].value);
    }
    assert.equal((await fixture.request(`/conversations/${conversationId}`, undefined, 'DELETE')).status, 200);

    for (const worker of workers) {
      assert.equal((await fixture.request(`/subagents/${worker.id}`)).status, 404);
      assert.equal((await fixture.request(`/conversations/${worker.conversationId}`)).status, 404);
    }
    assert.equal((await db('runs').whereIn('id', [runId, ...childIds])).length, 0);
    assert.equal((await db('subagent_admissions').whereIn('runId', childIds)).length, 0);
  });

  async function start(text: string) {
    const model = 'subagent-fixture/join';
    const conversation = await fixture.request('/conversations', { title: text, model, delegation: { enabled: true } });
    assert.equal(conversation.status, 200);
    const started = await fixture.request('/runs', { conversationId: conversation.value.id, model, tools: [],
      content: [{ type: 'text', text }], providerStreamingEnabled: true });
    assert.equal(started.status, 202);
    return { runId: String(started.value.runId), conversationId: String(conversation.value.id) };
  }

  async function waitForMarkers(): Promise<Array<{ runId: string; role: string }>> {
    for (let attempt = 0; attempt < 600; attempt++) {
      const files = (await readdir(fixture.diagnosticsDirectory)).filter(file => /^startup-recovery-.*\.json$/.test(file));
      if (files.length === 3) return Promise.all(files.map(async file => JSON.parse(await readFile(join(fixture.diagnosticsDirectory, file), 'utf8'))));
      await delay(50);
    }
    throw new Error(fixture.diagnostics());
  }

  async function terminal(runId: string): Promise<Record<string, unknown>> {
    for (let attempt = 0; attempt < 1200; attempt++) {
      const reply = await fixture.request(`/runs/${runId}`);
      assert.equal(reply.status, 200);
      if (['completed', 'failed', 'cancelled'].includes(String(reply.value.status))) return reply.value;
      await delay(100);
    }
    throw new Error(fixture.diagnostics());
  }
});
