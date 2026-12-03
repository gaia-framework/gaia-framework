import 'reflect-metadata';
import assert from 'node:assert/strict';
import { access, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';

const cohorts = [
  { label: 'root cap two', model: 'subagent-fixture/parallel', limit: 2, queueCapacity: 3,
    names: ['alpha', 'beta', 'gamma'], staggered: false },
  { label: 'ten staggered workers', model: 'subagent-fixture/parallel-ten', limit: 10, queueCapacity: 11,
    names: Array.from({ length: 10 }, (_, index) => `worker-${index + 1}`), staggered: true },
];

for (const profile of ['standalone', 'distributed'] as const)
for (const cohort of cohorts)
describe(`Actual subagent provider overlap (${profile}, ${cohort.label})`, function () {
  this.timeout(720_000);
  let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;

  before(async function () {
    if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

    fixture = await startSubagentBackendFixture({ profile, startupTimeoutMs: 300_000,
      parallelProviderBarrier: true, parallelProviderTimeoutMs: cohort.staggered ? 120_000 : 30_000,
      runWorkerConcurrency: cohort.queueCapacity,
      subagentPolicy: { maxConcurrent: cohort.limit, maxTotal: cohort.names.length } });
  });
  after(async () => { await fixture?.close(); });

  it('holds the full provider cohort concurrently, honors the root cap and joins every result without leaking slots', async () => {
    const model = cohort.model;
    const conversation = await fixture.request('/conversations', {
      title: 'Provider overlap with bounded root concurrency', model, delegation: { enabled: true },
    });
    assert.equal(conversation.status, 200);
    const started = await fixture.request('/runs', {
      conversationId: conversation.value.id, model, tools: [], providerStreamingEnabled: true,
      content: [{ type: 'text', text: 'Fixture provider overlap task' }],
    });
    assert.equal(started.status, 202);
    const runId = String(started.value.runId);

    try {
      await waitForParentWait(runId);
      const entries = await waitForEntries();
      const parent = (await fixture.request(`/runs/${runId}`)).value;
      assert.equal(parent.statusDetail, 'waiting_for_subagents');
      const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
      assert.equal(workers.length, cohort.names.length);
      const enteredIds = entries.map(entry => entry.runId);
      assert.equal(new Set(enteredIds).size, cohort.limit, 'Distinct child provider calls must all enter before release');
      assert(enteredIds.every(id => workers.some(worker => worker.latestRunId === id)));
      const queued = workers.filter(worker => !enteredIds.includes(String(worker.latestRunId)));
      assert.equal(queued.length, cohort.names.length - cohort.limit);
      for (const worker of queued) {
        const queuedRun = (await fixture.request(`/runs/${worker.latestRunId}`)).value;
        assert.equal(queuedRun.status, 'queued');
        assert.equal(queuedRun.statusDetail, 'queued_subagent');
      }
      const { root } = await fixture.recoveryDiagnostics(runId, false);
      assert.equal(Number(root.maxConcurrent), cohort.limit);
      assert.equal(Number(root.activeCount), cohort.limit);
      assert.equal(Number(root.totalCount), cohort.names.length);
      assert.equal(Number(root.admissionCount), cohort.names.length);
      assert.equal((await readdir(fixture.diagnosticsDirectory)).filter(name => name.startsWith('parallel-exit-')).length, 0);
      await assert.rejects(access(join(fixture.diagnosticsDirectory, 'parallel-release')));
      console.info('Child provider overlap established:', JSON.stringify({ profile, runId, enteredIds,
        queuedRunIds: queued.map(worker => worker.latestRunId), rootLimit: cohort.limit,
        configuredQueueConcurrency: cohort.queueCapacity, root }));

      if (cohort.staggered) await releaseInOrder(runId, entries);
    } finally {
      // Release held provider calls even when an assertion fails, before fixture shutdown.
      await writeFile(join(fixture.diagnosticsDirectory, 'parallel-release'), 'release');
    }

    const terminal = await waitForTerminal(runId);
    assert.equal(terminal.status, 'completed', fixture.diagnostics());
    const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
    assert.equal(workers.length, cohort.names.length);
    const result = JSON.stringify((await fixture.request(`/runs/${runId}/result`)).value);
    for (const name of cohort.names) assert(result.includes(`Fixture parallel ${name} initial task`));
    for (const worker of workers) {
      const history = (await fixture.request(`/subagents/${worker.id}/runs`)).value.runs as Array<Record<string, unknown>>;
      assert.equal(history.length, 1, 'Each child has exactly one admission');
      assert.equal(history[0].status, 'completed');
    }
    const markers = await readdir(fixture.diagnosticsDirectory);
    assert.equal(markers.filter(name => name.startsWith('parallel-enter-')).length, cohort.names.length);
    assert.equal(markers.filter(name => name.startsWith('parallel-exit-')).length, cohort.names.length);
    await waitForReleasedSlots(runId);
    const events = await fixture.readEvents(runId);
    assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
    assert(!events.includes('event: run.failed'));
  });

  async function releaseInOrder(parentRunId: string, entries: Array<{ runId: string }>): Promise<void> {
    const order = [...entries].reverse();

    for (const [index, entry] of order.entries()) {
      await writeFile(join(fixture.diagnosticsDirectory, `parallel-release-${entry.runId}`), 'release');
      const child = await waitForTerminal(entry.runId, 10_000);
      assert.equal(child.status, 'completed', fixture.diagnostics());
      const exits = (await readdir(fixture.diagnosticsDirectory)).filter(name => name.startsWith('parallel-exit-'));
      assert.equal(exits.length, index + 1, 'Unreleased providers must remain held');
      if (index + 1 < order.length) {
        const parent = (await fixture.request(`/runs/${parentRunId}`)).value;
        assert.equal(parent.statusDetail, 'waiting_for_subagents', 'The parent must retain every outstanding child');
      }
      console.info('Staggered child completed:', JSON.stringify({ profile, runId: entry.runId, completedCount: index + 1 }));
    }
  }

  async function waitForReleasedSlots(runId: string): Promise<void> {
    const deadline = performance.now() + 10_000;

    while (performance.now() < deadline) {
      const { root } = await fixture.recoveryDiagnostics(runId, false);
      if (Number(root.activeCount) === 0) {
        assert.equal(Number(root.totalCount), cohort.names.length);
        assert.equal(Number(root.admissionCount), cohort.names.length);
        console.info('Provider cohort settled:', JSON.stringify({ profile, runId, root }));
        return;
      }

      await delay(100);
    }

    assert.fail('All completed child Runs must release their root concurrency slots');
  }

  async function waitForParentWait(runId: string): Promise<void> {
    const deadline = performance.now() + 10_000;

    while (performance.now() < deadline) {
      const run = (await fixture.request(`/runs/${runId}`)).value;
      if (run.statusDetail === 'waiting_for_subagents') return;
      assert(!['completed', 'failed', 'cancelled'].includes(String(run.status)), fixture.diagnostics());

      await delay(50);
    }

    throw new Error(`Parent did not wait for its held providers. ${fixture.diagnostics()}`);
  }

  async function waitForEntries(): Promise<Array<{ runId: string }>> {
    const deadline = performance.now() + 20_000;

    while (performance.now() < deadline) {
      const files = (await readdir(fixture.diagnosticsDirectory)).filter(name => name.startsWith('parallel-enter-'));
      assert(files.length <= cohort.limit, 'Root limit must prevent excess provider entry before release');
      if (files.length === cohort.limit) return Promise.all(files.map(async file => JSON.parse(await readFile(join(fixture.diagnosticsDirectory, file), 'utf8'))));

      await delay(50);
    }

    throw new Error(`The full actual child provider cohort did not overlap. ${fixture.diagnostics()}`);
  }

  async function waitForTerminal(runId: string, timeoutMs = 30_000): Promise<Record<string, unknown>> {
    const deadline = performance.now() + timeoutMs;

    while (performance.now() < deadline) {
      const run = (await fixture.request(`/runs/${runId}`)).value;
      if (['completed', 'failed', 'cancelled'].includes(String(run.status))) return run;

      await delay(100);
    }

    throw new Error(fixture.diagnostics());
  }
});
