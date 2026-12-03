import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';
import { concurrentProgressLabels } from '../support/providers/SubagentConcurrentProgressFixture.ts';

for (const profile of ['standalone', 'distributed'] as const)
  describe(`Retained workers and durable progress (${profile})`, function() {
    this.timeout(720_000);
    let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
    const parents: string[] = [];

    before(async function() {
      if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

      fixture = await startSubagentBackendFixture({
        profile,
        runLeaseTiming: 'fast',
        fastQueueRecovery: profile === 'distributed',
        startupTimeoutMs: 300_000,
        progressProviderBarrier: true,
        pauseAfterProgressUpdate: true,
        // A held child and its parent can both be admitted to the recovery queue.
        runWorkerConcurrency: profile === 'distributed' ? 2 : undefined,
        preserveFailureArtifacts: true
      });
    });
    after(async () => {
      if (!fixture) return;

      await fixture.close({ preserveDirectory: true });
      console.info('Retained progress evidence retained:', JSON.stringify({ profile, directory: fixture.diagnosticsDirectory, parents }));
    });
    afterEach(async function() {
      if (this.currentTest?.state !== 'failed') return;

      console.info(fixture?.diagnostics());

      for (const id of parents)
        console.info(JSON.stringify({ profile, parentId: id, recovery: await fixture.recoveryDiagnostics(id) }));
    });

    it('publishes a parent interim update before child completion, then reuses that worker in the next parent Run', async () => {
      const conversation = await fixture.request('/conversations', {
        title: 'Retained worker progress',
        model: 'subagent-fixture/progress',
        delegation: { enabled: true }
      });

      assert.equal(conversation.status, 200);
      const first = await start(String(conversation.value.id), 'subagent-fixture/progress');
      const progressEvents = await fixture.readEventsUntil(first, 'message.intermediate.delta');

      console.info(JSON.stringify({ profile, phase: 'first-parent-progress', parentRunId: first }));
      assert(progressEvents.includes('subagent_update_'), `Parent must publish progress. ${fixture.diagnostics()}`);
      const response = await fixture.request(`/runs/${first}/subagents`);

      assert.equal(response.status, 200, JSON.stringify(response.value));
      const activeWorkers = response.value.subagents as Array<Record<string, unknown>>;
      const activeRuns = (await fixture.request(`/subagents/${activeWorkers[0].id}/runs`)).value.runs as Array<Record<string, unknown>>;

      assert(activeRuns.some(run => run.status === 'running'), 'Parent must report before child finishes');
      await fixture.waitForProgressUpdateClaim(first);
      await fixture.restart();
      const afterRestart = (await fixture.request(`/subagents/${activeWorkers[0].id}`)).value;

      assert.equal((afterRestart.reports as unknown[]).length, 1, 'Recovered child must not duplicate its report');
      assert(!['completed', 'failed', 'cancelled'].includes(String((await fixture.request(`/runs/${first}`)).value.status)),
        'Progress recovery must not finalize the parent while its child is held');
      const recoveredEvents = await fixture.readEventSnapshot(first);

      assert.equal((recoveredEvents.match(/event: message.intermediate.delta\n/g) ?? []).length, 1,
        'Replaying an interrupted update must preserve the original event identity');

      for (const run of activeRuns)
        await fixture.releaseProgressChild(String(run.id));

      assert.equal((await terminal(first)).status, 'completed');
      assert.equal(((await fixture.readEventSnapshot(first)).match(/event: message.intermediate.delta\n/g) ?? []).length, 1,
        'Completing recovered work must not append a late duplicate interim event');
      console.info(JSON.stringify({ profile, phase: 'first-parent-completed', parentRunId: first }));
      const workers = (await fixture.request(`/runs/${first}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.equal(workers.length, 1);
      assert.equal(workers[0].state, 'open');
      const workerId = String(workers[0].id);
      const detail = (await fixture.request(`/subagents/${workerId}`)).value;

      assert.equal((detail.reports as unknown[]).length, 1);

      await fixture.restart();
      console.info(JSON.stringify({ profile, phase: 'backend-restarted' }));
      const next = await start(String(conversation.value.id), 'subagent-fixture/reuse');
      const nextProgress = await fixture.readEventsUntil(next, 'message.intermediate.delta');

      assert(nextProgress.includes('subagent_update_'));
      const nextActive = (await fixture.request(`/subagents/${workerId}/runs`)).value.runs as Array<Record<string, unknown>>;

      for (const run of nextActive.filter(run => run.parentRunId === next))
        await fixture.releaseProgressChild(String(run.id));

      assert.equal((await terminal(next)).status, 'completed');
      console.info(JSON.stringify({ profile, phase: 'reused-parent-completed', parentRunId: next }));
      const nextWorkers = (await fixture.request(`/runs/${next}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.deepEqual(nextWorkers.map(worker => worker.id), [workerId]);
      assert.equal(nextWorkers[0].parentRunId, first, 'Origin attribution must remain immutable');
      const history = (await fixture.request(`/subagents/${workerId}/runs`)).value.runs as Array<Record<string, unknown>>;

      assert.equal(history.length, 2);
      assert.deepEqual(history.map(run => run.parentRunId), [first, next]);
      assert.deepEqual(history.map(run => run.rootRunId), [first, next]);
      assert(JSON.stringify((await fixture.request(`/runs/${history[1].id}/result`)).value).includes('retained-progress-7319'),
        'The reused child itself must retain its earlier context');
      const transcript = (await fixture.request(`/conversations/${detail.conversationId}/messages?includeIntermediate=true`)).value as unknown as Array<Record<string, unknown>>;
      const acceptedAssignment = transcript.find(message => message.id === history[1].triggerMessageId);

      assert(acceptedAssignment && !JSON.stringify(acceptedAssignment.content).includes('retained-progress-7319'),
        'The follow-up assignment must not resupply the retained marker');
      assert(JSON.stringify((await fixture.request(`/runs/${next}/result`)).value).includes('retained-progress-7319'));
      const nextReports = (await fixture.request(`/subagents/${workerId}`)).value.reports as Array<Record<string, unknown>>;

      assert.deepEqual(nextReports.map(report => report.parentRunId), [first, next]);
      assert.equal((await fixture.request(`/runs/${first}`)).value.status, 'completed');
    });

    async function start(conversationId: string, model: string): Promise<string> {
      const response = await fixture.request('/runs', {
        conversationId,
        model,
        tools: [],
        providerStreamingEnabled: true,
        content: [{ type: 'text', text: 'Investigate and report progress. Reuse the previous worker when present.' }]
      });

      assert.equal(response.status, 202, JSON.stringify(response.value));
      const id = String(response.value.runId);

      parents.push(id);
      console.info(JSON.stringify({ profile, phase: 'parent-admitted', parentRunId: id }));

      return id;
    }

    async function terminal(runId: string): Promise<Record<string, unknown>> {
      const deadline = Date.now() + 120_000;

      while (Date.now() < deadline) {
        const run = (await fixture.request(`/runs/${runId}`)).value;

        if (['completed', 'failed', 'cancelled'].includes(String(run.status))) return run;

        await delay(250);
      }

      throw new Error(`Run did not settle: ${fixture.diagnostics()}`);
    }
  });

interface ConcurrentReport {
  id: string; subagentId: string; childRunId: string; parentRunId: string;
  sequence: number; message: string; createdAt: string;
}
interface ConcurrentWorker { id: string; currentRunId: string; task: string }
interface ProgressItem { type: string; contentItemId?: string; text?: string }

for (const profile of ['standalone', 'distributed'] as const)
  describe(`Concurrent report attribution (${profile})`, function() {
    this.timeout(720_000);
    let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
    let parentId: string;

    before(async function() {
      if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

      fixture = await startSubagentBackendFixture({
        profile,
        runLeaseTiming: 'fast',
        startupTimeoutMs: 300_000,
        progressProviderBarrier: true,
        runWorkerConcurrency: 4,
        modelRequestLimit: 48,
        subagentPolicy: { maxConcurrent: 3, maxTotal: 3 }
      });
    });
    after(async () => {
      if (!fixture) return;

      await fixture.close({ preserveDirectory: true });
      console.info('Concurrent progress evidence retained:', JSON.stringify({
        profile,
        directory: fixture.diagnosticsDirectory, parentRunId: parentId
      }));
    });
    afterEach(async function() {
      if (this.currentTest?.state !== 'failed') return;

      console.info(fixture?.diagnostics());

      if (parentId) console.info(JSON.stringify(await fixture.recoveryDiagnostics(parentId)));
    });

    it('attributes simultaneous and interleaved reports, replays them once across restart, and waits for every child', async () => {
      const conversation = await fixture.request('/conversations', {
        title: 'Concurrent progress attribution',
        model: 'subagent-fixture/progress-concurrent',
        delegation: { enabled: true }
      });

      assert.equal(conversation.status, 200);
      const admitted = await fixture.request('/runs', {
        conversationId: conversation.value.id,
        model: 'subagent-fixture/progress-concurrent',
        tools: [],
        providerStreamingEnabled: true,
        content: [{ type: 'text', text: 'Coordinate three distinct component checks with attributed progress.' }]
      });

      assert.equal(admitted.status, 202, JSON.stringify(admitted.value));
      parentId = String(admitted.value.runId);
      const workers = await until(async () => (await fixture.request(`/runs/${parentId}/subagents`)).value.subagents as ConcurrentWorker[],
        values => values.length === 3 && values.every(worker => !!worker.currentRunId), 'three admitted child Runs');

      assert.equal(new Set(workers.map(worker => worker.currentRunId)).size, 3);
      await until(async () => Promise.all(workers.map(worker => run(worker.currentRunId))),
        values => values.every(value => value.status === 'running'), 'three concurrently running children');
      await fixture.waitForProgressStage(parentId, 'parent-wait');

      await Promise.all(workers.map(worker => fixture.releaseProgressStage(worker.currentRunId, 'report-1')));
      const firstReports = await until(() => reports(workers), values => values.length === 3, 'simultaneous first reports');

      assertIdentities(workers, firstReports);
      await fixture.releaseProgressStage(parentId, 'parent-wait');
      const firstUpdates = await until(updates, values => firstReports.every(report => values.some(item => item.text?.includes(report.message))),
        'first attributed inline update');

      assert(firstUpdates.some(item => firstReports.every(report => item.text?.includes(report.message))),
        'Reports accumulated before the first wait must be delivered in one batch');
      await assertUnfinished(workers);

      // The production report interval applies; observe its durable timestamp instead of racing it.
      const nextAllowed = Math.max(...firstReports.map(report => Date.parse(report.createdAt))) + 2100;

      await delay(Math.max(0, nextAllowed - Date.now()));
      await fixture.releaseProgressStage(workers[0].currentRunId, 'report-2');
      const interleaved = await until(() => reports(workers), values => values.length === 4, 'one interleaved second report');
      const secondReport = interleaved.find(report => report.sequence === 2)!;

      await until(updates, values => values.some(item => item.text?.includes(secondReport.message)), 'interleaved inline summary');
      await Promise.all(workers.slice(1).map(worker => fixture.releaseProgressStage(worker.currentRunId, 'report-2')));
      const allReports = await until(() => reports(workers), values => values.length === 6, 'remaining simultaneous reports');

      assertIdentities(workers, allReports);
      await until(updates, values => allReports.every(report => values.some(item => item.text?.includes(report.message))), 'all attributed inline updates');
      assertSummaries(workers, allReports, await updates());
      await assertUnfinished(workers);
      await until(async () => (await fixture.request(`/runs/${parentId}/recovery`)).value,
        value => value.statusDetail === 'waiting_for_subagents', 'durable parent wait before restart');

      await fixture.restart();
      await until(async () => Promise.all(workers.map(worker => run(worker.currentRunId))),
        values => values.every(value => value.status === 'running'), 'recovered held children');
      assert.deepEqual((await reports(workers)).map(report => report.id).sort(), allReports.map(report => report.id).sort(),
        'Provider continuation recovery must not append duplicate reports');
      assertSummaries(workers, allReports, await updates());
      await assertUnfinished(workers);

      await fixture.releaseProgressChild(workers[0].currentRunId);
      await until(() => run(workers[0].currentRunId), value => value.status === 'completed', 'first child completion');
      assert(!terminal(await run(parentId)), 'A result from one child cannot finish the parent while siblings are held');
      await Promise.all(workers.slice(1).map(worker => fixture.releaseProgressChild(worker.currentRunId)));
      const final = await until(() => run(parentId), terminal, 'parent completion after every child');

      assert.equal(final.status, 'completed');
      const result = (await fixture.request(`/runs/${parentId}/result`)).value as { message?: { content?: ProgressItem[] } };
      const content = result.message?.content ?? [];

      assertSummaries(workers, allReports, content.filter(isUpdate));

      for (const label of concurrentProgressLabels)
        assert(content.some(item => item.type === 'text' && item.text?.includes(`${label} task complete`)));

      const finalIndex = content.findIndex(item => item.type === 'text' && item.text?.includes('All concurrent tasks finished'));

      assert(finalIndex > Math.max(...content.map((item, index) => isUpdate(item) ? index : -1)), 'Inline progress must precede the final answer in canonical content');

      const firstReplay = progressEvents(await fixture.readEvents(parentId));
      const secondReplay = progressEvents(await fixture.readEvents(parentId));

      assert.equal(firstReplay.length, 6, 'Each durable report must have exactly one persisted progress event');
      assert.deepEqual(firstReplay, secondReplay, 'Replayed report identities and provenance must remain stable');
      assert.deepEqual(firstReplay.map(event => event.report.id).sort(), allReports.map(report => report.id).sort());

      for (const event of firstReplay) {
        assert.equal(event.subagentId, event.report.subagentId);
        assert.deepEqual(event.report, allReports.find(report => report.id === event.report.id));
      }
    });

    async function reports(workers: ConcurrentWorker[]): Promise<ConcurrentReport[]> {
      return (await Promise.all(workers.map(async worker => (await fixture.request(`/subagents/${worker.id}`)).value.reports as ConcurrentReport[]))).flat();
    }
    async function updates(): Promise<ProgressItem[]> {
      const recovery = (await fixture.request(`/runs/${parentId}/recovery`)).value as { partialMessage?: { contentItems?: ProgressItem[] } };

      return (recovery.partialMessage?.contentItems ?? []).filter(isUpdate);
    }
    async function run(id: string) {
      return (await fixture.request(`/runs/${id}`)).value;
    }
    async function assertUnfinished(workers: ConcurrentWorker[]) {
      assert(!terminal(await run(parentId)), 'Progress must not finalize its parent');

      for (const worker of workers)
        assert.equal((await run(worker.currentRunId)).status, 'running', 'All children remain held after reporting');
    }
    function assertIdentities(workers: ConcurrentWorker[], values: ConcurrentReport[]) {
      assert.equal(new Set(values.map(report => report.id)).size, values.length);

      for (const worker of workers) {
        const label = concurrentProgressLabels.find(candidate => worker.task.startsWith(`Attribution task ${candidate}:`));

        assert(label, 'Every worker retains its distinct task label');
        const owned = values.filter(report => report.subagentId === worker.id);

        assert.deepEqual(owned.map(report => report.sequence).sort(), owned.length === 1 ? [1] : [1, 2]);

        for (const report of owned) {
          assert.equal(report.childRunId, worker.currentRunId);
          assert.equal(report.parentRunId, parentId);
          assert(report.message.startsWith(`${label} milestone ${report.sequence}:`));
        }
      }
    }
    function assertSummaries(workers: ConcurrentWorker[], values: ConcurrentReport[], items: ProgressItem[]) {
      const combined = items.map(item => item.text).join('\n');

      for (const report of values) {
        const worker = workers.find(candidate => candidate.id === report.subagentId)!;
        const label = concurrentProgressLabels.find(candidate => worker.task.startsWith(`Attribution task ${candidate}:`));

        assert(combined.includes(`Progress from ${label}: ${report.message}`), 'Each inline summary must attribute the report to the correct task');
        assert.equal(combined.split(report.message).length - 1, 1, 'A delivered report must not generate a duplicate interim summary');
      }
    }
    async function until<T>(read: () => Promise<T>, ready: (value: T) => boolean, description: string): Promise<T> {
      const deadline = Date.now() + 120_000;

      while (Date.now() < deadline) {
        const value = await read();

        if (ready(value)) return value;

        await delay(100);
      }

      throw new Error(`Concurrent progress did not reach ${description}: ${fixture.diagnostics()}`);
    }
  });

function terminal(run: Record<string, unknown>): boolean { return ['completed', 'failed', 'cancelled'].includes(String(run.status)); }
function isUpdate(item: ProgressItem): boolean { return item.type === 'intermediate_text' && item.contentItemId?.startsWith('subagent_update_') === true; }
function progressEvents(text: string): Array<{ subagentId: string; report: ConcurrentReport }> {
  return text.split('\n\n').filter(frame => frame.includes('event: subagent.progress\n')).map(frame => {
    const data = frame.split('\n').find(line => line.startsWith('data: '));
    assert(data);
    return JSON.parse(data.slice(6)) as { subagentId: string; report: ConcurrentReport };
  });
}
