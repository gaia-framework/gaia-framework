import 'reflect-metadata';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../support/backend/SubagentBackendFixture.ts';
import { fastSubagentQueueRecoveryTiming } from '../support/backend/SubagentDistributedResources.ts';
import { pollRecoveredJoin, standaloneJoinRecoveryDeadlineMs } from '../support/diagnostics/SubagentJoinRecoveryPolicy.ts';

const distributedClaimDeadlineMs = 120_000;

for (const profile of ['standalone', 'distributed'] as const)
  describe(`Claimed subagent join process recovery (${profile})`, function() {
    this.timeout(720_000);
    let fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>;
    let failed = false;

    before(async function() {
      if (profile === 'distributed' && process.env.GAIA_TEST_SUBAGENT_DISTRIBUTED !== 'true') this.skip();

      fixture = await startSubagentBackendFixture({
        profile,
        runLeaseTiming: 'fast',
        fastQueueRecovery: profile === 'distributed',
        pauseAfterJoinClaim: true,
        startupTimeoutMs: 300_000,
        preserveFailureArtifacts: true
      });
    });
    afterEach(function() {
      failed ||= this.currentTest?.state === 'failed';
    });
    after(async () => {
      const preserve = failed || process.env.GAIA_TEST_SUBAGENT_PRESERVE_ARTIFACTS === 'true';

      if (preserve && fixture) console.info(`Join recovery fixture evidence: ${fixture.diagnosticsDirectory}`);

      await fixture?.close({ preserveDirectory: preserve });
    });

    it('reclaims the executing join after a hard crash without repeating spawns or losing child results', async () => {
      const model = 'subagent-fixture/join';
      const conversation = await fixture.request('/conversations', {
        title: 'Claimed join recovery acceptance', model, delegation: { enabled: true },
      });

      assert.equal(conversation.status, 200);
      const started = await fixture.request('/runs', {
        conversationId: conversation.value.id,
        model,
        tools: [],
        content: [{ type: 'text', text: 'Fixture join recovery task' }],
        providerStreamingEnabled: true,
      });

      assert.equal(started.status, 202);
      const runId = String(started.value.runId);
      const claim = await fixture.waitForJoinClaim();

      assert.equal(claim.runId, runId);
      assert.equal(claim.status, 'executing');
      const before = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;
      const workerIds = before.map(worker => String(worker.id)).sort();

      assert.equal(workerIds.length, 2);
      const originalMetadata = await fixture.recoveryDiagnostics(runId);

      if (profile === 'distributed') {
        const lockTtlMs = originalMetadata.jobs.find(job => job.state === 'active')?.lockTtlMs;

        assert(typeof lockTtlMs === 'number' && lockTtlMs > 0 && lockTtlMs <= fastSubagentQueueRecoveryTiming.lockDuration,
        'The killed worker must hold a real BullMQ lock with the fixture timing');
      }
      console.info('Claimed join before replacement:', JSON.stringify(originalMetadata));

      await fixture.restart();
      const replacementReadyAt = new Date().toISOString();
      const replacementReadyMonotonic = performance.now();

      const replacementMetadata = await fixture.recoveryDiagnostics(runId);

      assert.equal(replacementMetadata.leaseDurationMs, 3000);
      assert.equal(replacementMetadata.recoveryIntervalMs, 500);
      console.info('Claimed join after replacement:', JSON.stringify(replacementMetadata));

      const recoveryDeadlineMs = profile === 'distributed'
        ? distributedClaimDeadlineMs : standaloneJoinRecoveryDeadlineMs(replacementMetadata);

      await waitForRecoveredJoinCompletion(runId, claim.checkpointId, recoveryDeadlineMs);
      console.info('Claimed join completed after replacement:', JSON.stringify({
        replacementReadyAt,
        completedObservedAt: new Date().toISOString(),
        elapsedSinceReplacementReadyMs: Math.round(performance.now() - replacementReadyMonotonic),
        metadata: await fixture.recoveryDiagnostics(runId),
      }));

      const terminal = await waitForTerminal(runId);
      const terminalObservedAt = new Date().toISOString();
      const elapsedSinceReplacementReadyMs = Math.round(performance.now() - replacementReadyMonotonic);

      console.info('Claimed join terminal:', JSON.stringify({
        replacementReadyAt,
        terminalObservedAt,
        elapsedSinceReplacementReadyMs,
        metadata: await fixture.recoveryDiagnostics(runId)
      }));

      assert.equal(terminal.status, 'completed', `${JSON.stringify(terminal)}\n${fixture.diagnostics()}`);
      const after = (await fixture.request(`/runs/${runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;

      assert.deepEqual(after.map(worker => String(worker.id)).sort(), workerIds);

      for (const worker of after) {
        const history = (await fixture.request(`/subagents/${worker.id}/runs`)).value.runs as Array<Record<string, unknown>>;

        assert.equal(history.length, 1, 'Recovery must not repeat child admissions');
        assert.equal(history[0].status, 'completed');
      }

      const result = JSON.stringify((await fixture.request(`/runs/${runId}/result`)).value);

      assert(result.includes('Fixture alpha initial task'));
      assert(result.includes('Fixture beta initial task'));
      const events = await fixture.readEvents(runId);

      assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
      assert(!events.includes('event: run.failed'));
      assert(!events.includes('event: approval.required'));
    });

    async function waitForRecoveredJoinCompletion(runId: string, checkpointId: string, recoveryDeadlineMs: number): Promise<void> {
      const result = await pollRecoveredJoin({
        runId,
        checkpointId,
        timeoutMs: recoveryDeadlineMs,
        observe: () => fixture.recoveryDiagnostics(runId, false)
      });

      if (result.completed) return;

      console.info('Claimed join at reclaim deadline:', JSON.stringify({
        recoveryDeadlineMs,
        deadlineEpochMs: result.deadlineEpochMs, metadata: result.metadata
      }));

      throw new Error(fixture.diagnostics());
    }

    async function waitForTerminal(runId: string): Promise<Record<string, unknown>> {
      const terminalDeadlineMs = 60_000;
      const deadline = performance.now() + terminalDeadlineMs;

      while (performance.now() < deadline) {
        const reply = await fixture.request(`/runs/${runId}`);

        assert.equal(reply.status, 200);

        if (['completed', 'failed', 'cancelled'].includes(String(reply.value.status))) return reply.value;

        await delay(100);
      }

      console.info('Claimed join at terminal deadline:', JSON.stringify({
        terminalDeadlineMs,
        metadata: await fixture.recoveryDiagnostics(runId)
      }));

      throw new Error(fixture.diagnostics());
    }
  });
