import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';

for (const profile of ['standalone', 'distributed'] as const)
  describe(`Subagent HTTP execution through the candidate backend (${profile})`, function() {
    this.timeout(360_000);
    let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
    let failed = false;

    before(async function() {
      if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

      fixture = await startSubagentBackendFixture({
        profile,
        runWorkerConcurrency: 3,
        runLeaseTiming: 'fast',
        fastQueueRecovery: profile === 'distributed',
        pauseActiveForStartupRecovery: true,
        startupTimeoutMs: 300_000,
        preserveFailureArtifacts: true,
      });
      await releaseStartupBarrier();
    });
    afterEach(function() {
      failed ||= this.currentTest?.state === 'failed';
    });
    after(async () => {
      if (failed && fixture) console.error(`Failed HTTP fixture evidence: ${fixture.diagnosticsDirectory}`);

      await fixture?.close({ preserveDirectory: failed });
    });

    it('keeps ordinary chat unchanged when delegation is absent', async () => {
      const { runId, conversationId } = await startRun(false);
      const run = await waitForRun(runId);

      assert.equal(run.status, 'completed');
      const execution = await fixture.request(`/runs/${runId}/execution`);

      assert.equal(execution.status, 200);
      const settings = execution.value.settings as Record<string, unknown>;

      assert.equal(settings.version, 1);
      assert.equal(settings.durable, true);
      assert.equal(settings.maxToolCallRounds, null);
      assert.equal(settings.maxDurationMs, null);
      const workers = await fixture.request(`/runs/${runId}/subagents`);

      assert.deepEqual(workers.value.subagents, []);
      const delegatedHistory = await fixture.request(`/runs?conversationId=${conversationId}&hasSubagents=true`);

      assert.equal(delegatedHistory.status, 200);
      assert.deepEqual(delegatedHistory.value.runs, []);
    });

    it('clears a conversation override and uses current Assistant policy on subsequent Runs', async () => {
      const model = 'subagent-fixture/parent';
      const assistant = await fixture.request('/assistants', {
        name: 'Policy inheritance',
        description: 'Conversation reset regression',
        model,
        instructions: 'Complete the requested fixture tasks.',
        delegation: { enabled: true },
      });

      assert.equal(assistant.status, 200);
      const assistantId = String(assistant.value.id);
      const conversation = await fixture.request('/conversations', {
        title: 'Inherited policy', model, assistantId,
      });

      assert.equal(conversation.status, 200);
      const conversationId = String(conversation.value.id);
      const path = `/conversations/${conversationId}`;

      assert.deepEqual(conversation.value.delegation, { enabled: true });

      assert.equal((await fixture.request(path, { delegation: { enabled: false } }, 'PUT')).status, 200);
      assert.equal((await fixture.request(path, { title: 'Renamed' }, 'PUT')).status, 200);
      assert.deepEqual((await fixture.request(path)).value.delegation, { enabled: false });
      await assertExecutionPolicy(false);

      assert.equal((await fixture.request(path, { delegation: null }, 'PUT')).status, 200);
      assert.equal(Object.hasOwn((await fixture.request(path)).value, 'delegation'), false);
      assert.equal((await fixture.request(`/assistants/${assistantId}`, { delegation: { enabled: false } }, 'PATCH')).status, 200);
      await assertExecutionPolicy(false);
      assert.equal((await fixture.request(`/assistants/${assistantId}`, { delegation: { enabled: true } }, 'PATCH')).status, 200);
      await assertExecutionPolicy(true);
      assert.equal(Object.hasOwn((await fixture.request(path)).value, 'delegation'), false);

      for (const delegation of [true, { enabled: 'true' }, { enabled: true, maxConcurrent: 999 }]) {
        assert.equal((await fixture.request(path, { delegation }, 'PUT')).status, 400);
      }

      async function assertExecutionPolicy(enabled: boolean) {
        const started = await fixture.request('/runs', {
          conversationId,
          model,
          tools: [],
          providerStreamingEnabled: true,
          content: [{ type: 'text', text: 'Complete the two fixture tasks and follow up.' }],
        });

        assert.equal(started.status, 202);
        const runId = String(started.value.runId);

        assert.equal((await waitForRun(runId)).status, 'completed', fixture.diagnostics());
        const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as unknown[];

        assert.equal(workers.length, enabled ? 2 : 0);
      }
    });

    it('spawns workers, waits durably and runs a follow-up through the same Run pipeline', async () => {
      const { runId, conversationId } = await startRun(true);
      const run = await waitForRun(runId);

      assert.equal(run.status, 'completed', `${JSON.stringify(run)}\n${fixture.diagnostics()}`);

      const listing = await fixture.request(`/runs/${runId}/subagents`);

      assert.equal(listing.status, 200);
      const workers = listing.value.subagents as Array<Record<string, unknown>>;

      assert.equal(workers.length, 2);
      const disabled = await fixture.request(`/conversations/${conversationId}`, { delegation: { enabled: false } }, 'PUT');

      assert.equal(disabled.status, 200);
      const ordinary = await fixture.request('/runs', {
        conversationId,
        model: 'subagent-fixture/parent',
        tools: [],
        providerStreamingEnabled: true,
        content: [{ type: 'text', text: 'An ordinary follow-up for the history filter.' }],
      });

      assert.equal(ordinary.status, 202);
      assert.equal((await waitForRun(String(ordinary.value.runId))).status, 'completed');
      const ordinaryWorkers = await fixture.request(`/runs/${ordinary.value.runId}/subagents`);

      assert.equal(ordinaryWorkers.status, 200);
      assert.deepEqual(ordinaryWorkers.value.subagents, []);
      const delegatedHistory = await fixture.request(`/runs?conversationId=${conversationId}&hasSubagents=true`);

      assert.equal(delegatedHistory.status, 200);
      assert.deepEqual((delegatedHistory.value.runs as Array<Record<string, unknown>>).map(run => run.id), [runId]);

      const counts: number[] = [];

      for (const worker of workers) {
        const history = await fixture.request(`/subagents/${worker.id}/runs`);

        assert.equal(history.status, 200);
        const runs = history.value.runs as Array<Record<string, unknown>>;

        counts.push(runs.length);
        assert(runs.every(child => child.status === 'completed' && child.parentRunId === runId));

        const bypass = await fixture.request('/runs', {
          conversationId: worker.conversationId,
          model: 'subagent-fixture/child',
          content: [{ type: 'text', text: 'Bypass worker admission' }],
        });

        assert.equal(bypass.status, 409);
      }

      assert.deepEqual(counts.sort(), [1, 2]);
      const conversations = await fixture.request('/conversations');
      const serialized = JSON.stringify(conversations.value);

      assert(serialized.includes(conversationId));

      for (const worker of workers)
        assert(!serialized.includes(String(worker.conversationId)));
    });

    it('joins outstanding results before publishing the parent final response', async () => {
      const { runId } = await startRun(true, 'subagent-fixture/join');
      const run = await waitForRun(runId);

      assert.equal(run.status, 'completed', fixture.diagnostics());
      const result = await fixture.request(`/runs/${runId}/result`);
      const final = JSON.stringify(result.value);

      assert(final.includes('Fixture alpha initial task'));
      assert(final.includes('Fixture beta initial task'));
      const events = await fixture.readEvents(runId);

      assert(events.includes('event: run.waiting_for_subagents'));
      assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
      assert(!events.includes('event: approval.required'));
    });

    it('lets the parent model inspect, stop only the current turn, inspect cancellation and reuse the open worker', async () => {
      const { runId } = await startRun(true, 'subagent-fixture/control');
      const parent = await waitForRun(runId);

      assert.equal(parent.status, 'completed', `${JSON.stringify(parent)}\n${fixture.diagnostics()}`);
      const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.equal(workers.length, 1);
      const history = (await fixture.request(`/subagents/${workers[0].id}/runs`)).value.runs as Array<Record<string, unknown>>;

      assert.deepEqual(history.map(run => run.status), ['cancelled', 'completed']);
      const result = JSON.stringify((await fixture.request(`/runs/${runId}/result`)).value);

      assert(result.includes('Fixture control follow-up task'));
      assert(result.includes('cancellationRequested'));
      assert(result.includes('cancelled'));
      const events = await fixture.readEvents(runId);

      assert(events.includes('subagent_inspect'));
      assert(events.includes('subagent_stop'));
      assert(!events.includes('subagent_close'));
    });

    it('recovers a parked parent and running children after hard process replacement without duplicating spawns', async () => {
      // A listed worker can still be queued. Replace the process only after both
      // child Runs have reached the synthetic provider with their snapshots saved.
      const { runId, workerIds, childRunIds } = await parkWithRunningChildren();

      await fixture.restart();
      const run = await waitForRun(runId, childRunIds);

      assert.equal(run.status, 'completed', `${JSON.stringify(run)}\n${fixture.diagnostics()}`);
      const after = await fixture.request(`/runs/${runId}/subagents`);

      assert.deepEqual((after.value.subagents as Array<Record<string, unknown>>).map(worker => worker.id).sort(), workerIds);
      const result = await fixture.request(`/runs/${runId}/result`);

      assert(JSON.stringify(result.value).includes('Fixture alpha follow-up task'));
      const events = await fixture.readEvents(runId);
      const sequences = [...events.matchAll(/^id: (\d+)$/gm)].map(match => Number(match[1]));

      assert(sequences.length > 0 && sequences.every((sequence, index) => index === 0 || sequence > sequences[index - 1]));
      assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
    });

    it('cancels a parked parent and prevents later child assignments from starting', async () => {
      const { runId } = await startRun(true);

      await waitForDetail(runId, 'waiting_for_subagents');
      assert.equal((await fixture.request(`/runs/${runId}/cancel`, {})).status, 200);
      assert.equal((await waitForRun(runId)).status, 'cancelled');
      const events = await fixture.readEvents(runId);

      assert(!events.includes('event: run.completed'));
      const late = await fixture.request(`/runs/${runId}/subagents`, { name: 'Late worker', task: 'Late work' }, 'POST', { 'Idempotency-Key': `late-${runId}` });

      assert.equal(late.status, 409);
    });

    it('enforces durable REST idempotency, request scope and authenticated access', async () => {
      const { runId } = await startRun(true);

      await waitForDetail(runId, 'waiting_for_subagents');
      const path = `/runs/${runId}/subagents`;
      const payload = { name: 'REST checker', task: 'Fixture REST admitted task' };

      assert.equal((await fixture.request(path, payload)).status, 400);
      assert.equal((await fixture.request(path, { ...payload, tools: ['memory_write'] }, 'POST', { 'Idempotency-Key': 'scope' })).status, 400);
      assert.equal((await fixture.request(path, undefined, 'GET', { cookie: '', Authorization: '' })).status, 401);
      const headers = { 'Idempotency-Key': `rest-${runId}` };
      const created = await fixture.request(path, payload, 'POST', headers);

      assert.equal(created.status, 201, JSON.stringify(created.value));
      assert.equal(created.value.name, payload.name);
      const replay = await fixture.request(path, { ...payload, name: `  ${payload.name}  ` }, 'POST', headers);

      assert.equal(replay.status, 201);
      assert.equal(replay.value.id, created.value.id);
      assert.equal((await fixture.request(path, { ...payload, name: 'Different checker' }, 'POST', headers)).status, 409);
      assert.equal((await fixture.request(path, { task: payload.task }, 'POST', { 'Idempotency-Key': `unnamed-${runId}` })).status, 400);
      assert.equal((await fixture.request(path, { name: 'REST checker', task: 'Conflicting task' }, 'POST', headers)).status, 409);
      const followupPath = `/subagents/${created.value.id}/runs`;
      const followup = { content: [{ type: 'text', text: 'Fixture REST follow-up task' }] };
      const followupHeaders = { 'Idempotency-Key': `followup-${runId}` };
      const admitted = await fixture.request(followupPath, followup, 'POST', followupHeaders);

      assert.equal(admitted.status, 201);
      assert.equal((await fixture.request(followupPath, followup, 'POST', followupHeaders)).value.id, admitted.value.id);
      assert.equal((await fixture.request(followupPath, { content: [{ type: 'text', text: 'Changed assignment' }] }, 'POST', followupHeaders)).status, 409);
      assert.equal((await waitForRun(runId)).status, 'completed');
      const history = await fixture.request(followupPath);

      assert.equal((history.value.runs as unknown[]).length, 2);
      assert.equal((await fixture.request(`/subagents/${created.value.id}`)).value.name, payload.name);
    });

    it('keeps child approvals on exact child Runs and resumes mixed tool batches after approve and reject', async () => {
      const { runId } = await startRun(true, 'subagent-fixture/approval',
        [{ name: 'approval_required_calculator' }, { name: 'approval_safe_context_lookup' }]);

      await waitForDetail(runId, 'waiting_for_subagents');
      const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.equal(workers.length, 2);
      const childIds = workers.map(worker => String(worker.latestRunId));

      for (let index = 0; index < childIds.length; index++) {
        const childId = childIds[index];

        await waitForDetail(childId, 'waiting_for_approval');
        const recovery = await fixture.request(`/runs/${childId}/recovery`);
        const approval = recovery.value.pendingApproval as Record<string, unknown>;

        assert(approval && typeof approval.approvalRequestId === 'string', JSON.stringify(recovery.value));
        const action = index === 0 ? 'approve' : 'reject';

        assert.equal((await fixture.request(`/runs/${runId}/approvals/${approval.approvalRequestId}/${action}`, {})).status, 400);
        assert.equal((await fixture.request(`/runs/${childId}/approvals/${approval.approvalRequestId}/${action}`, {})).status, 202);
      }

      const parent = await waitForRun(runId);

      assert.equal(parent.status, 'completed', `${JSON.stringify(parent)}\n${fixture.diagnostics()}`);
      const result = JSON.stringify((await fixture.request(`/runs/${runId}/result`)).value);

      assert(result.includes('Fixture approval child result'));
      assert(result.includes(':calculator'));
      assert(result.includes('Safe context gathered for Fixture approval context'));
      assert(JSON.stringify((await fixture.request(`/runs/${childIds[0]}/result`)).value).includes('80'));
      assert(JSON.stringify((await fixture.request(`/runs/${childIds[1]}/result`)).value).includes('tool_approval_rejected'));
      const parentEvents = await fixture.readEvents(runId);

      assert(!parentEvents.includes('event: approval.required'));

      for (const childId of childIds)
        assert((await fixture.readEvents(childId)).includes('event: approval.required'));
    });

    it('retains private scope through child approval, backend restart and tool continuation', async () => {
      const project = await fixture.request('/projects', { name: 'Private worker context', memoryMode: 'project-only' });
      assert.equal(project.status, 201);
      const projectId = String(project.value.id);
      const { runId, conversationId } = await startRun(true, 'subagent-fixture/approval',
        [{ name: 'approval_required_calculator' }, { name: 'approval_safe_context_lookup' }], projectId);
      await waitForDetail(runId, 'waiting_for_subagents');
      const workers = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
      assert.equal(workers.length, 2);
      const children = workers.map(worker => String(worker.latestRunId));
      for (const id of children) await waitForDetail(id, 'waiting_for_approval');
      assert.equal((await fixture.request(`/projects/conversations/${conversationId}`, { projectId: null }, 'PUT')).status, 409);

      await fixture.restart();
      for (const id of children) {
        const recovery = await fixture.request(`/runs/${id}/recovery`);
        const approval = recovery.value.pendingApproval as Record<string, unknown>;
        assert(approval?.approvalRequestId, JSON.stringify(recovery.value));
        assert.equal((await fixture.request(`/runs/${id}/approvals/${approval.approvalRequestId}/approve`, {})).status, 202);
      }
      assert.equal((await waitForRun(runId)).status, 'completed', fixture.diagnostics());

      for (const id of [runId, ...children]) {
        const snapshot = await fixture.readRunSnapshot(id);

        assert.deepEqual(snapshot.contextScope, { version: 1, projectId, mode: 'project-only' });
      }
    });

    async function startRun(delegation: boolean, model = 'subagent-fixture/parent', tools: Array<{ name: string }> = [], projectId?: string) {
      const conversation = await fixture.request('/conversations', {
        title: 'Subagent integration',
        model,
        projectId,
        ...(delegation ? { delegation: { enabled: true } } : {}),
      });

      assert.equal(conversation.status, 200, JSON.stringify(conversation.value));

      const started = await fixture.request('/runs', {
        conversationId: conversation.value.id,
        model,
        content: [{ type: 'text', text: 'Complete the two fixture tasks and follow up.' }],
        tools,
        providerStreamingEnabled: true,
      });

      assert.equal(started.status, 202, JSON.stringify(started.value));

      return { runId: String(started.value.runId), conversationId: String(conversation.value.id) };
    }

    function releaseStartupBarrier() {
      return writeFile(join(fixture.diagnosticsDirectory, 'startup-recovery-resumed'), 'replacement may continue', { mode: 0o600 });
    }

    async function parkWithRunningChildren() {
      await unlink(join(fixture.diagnosticsDirectory, 'startup-recovery-resumed'));
      try {
        const { runId } = await startRun(true);
        await waitForDetail(runId, 'waiting_for_subagents');
        const before = await fixture.request(`/runs/${runId}/subagents`);
        const workers = before.value.subagents as Array<{ id: string; latestRunId: string }>;
        const workerIds = workers.map(worker => worker.id).sort();
        const childRunIds = workers.map(worker => worker.latestRunId);

        assert.equal(workerIds.length, 2);
        assert.equal(new Set(childRunIds).size, 2);
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          const files = await readdir(fixture.diagnosticsDirectory);
          if (childRunIds.every(id => files.includes(`startup-recovery-${id}.json`))) {
            return { runId, workerIds, childRunIds };
          }
          await delay(50);
        }
        assert.fail(`Both children must be running before restart. ${fixture.diagnostics()}`);
      } finally {
        // The in-flight calls stay paused until killed. Only new calls read this marker.
        await releaseStartupBarrier();
      }
    }

    async function waitForDetail(runId: string, detail: string) {
      const deadline = Date.now() + 30_000;

      while (Date.now() < deadline) {
        const reply = await fixture.request(`/runs/${runId}`);

        assert.equal(reply.status, 200);

        if (reply.value.statusDetail === detail) return;

        assert(!['completed', 'failed', 'cancelled'].includes(String(reply.value.status)), JSON.stringify(reply.value));
        await delay(25);
      }

      assert.fail(`Run did not reach ${detail}`);
    }

    async function waitForRun(runId: string, children: string[] = []) {
      const deadline = Date.now() + 90_000;
      let value: Record<string, unknown> = {};

      while (Date.now() < deadline) {
        const reply = await fixture.request(`/runs/${runId}`);

        assert.equal(reply.status, 200);
        value = reply.value;

        if (['completed', 'failed', 'cancelled'].includes(String(value.status))) return value;

        assert(!['waiting_for_recovery', 'waiting_for_budget'].includes(String(value.statusDetail)),
          `Unexpected parked Run: ${JSON.stringify(value)}\n${fixture.diagnostics()}`);

        await delay(200);
      }

      const recovery = await Promise.all([runId, ...children].map(id => fixture.recoveryDiagnostics(id)));
      assert.fail(`Run did not settle: ${JSON.stringify({ value, recovery })}`);
    }
  });
