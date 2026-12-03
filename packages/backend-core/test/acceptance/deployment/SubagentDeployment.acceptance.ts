import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import type { SubagentFixtureUser } from '../../integration/subagents/support/backend/SubagentFixtureUsers.ts';
import { startSubagentTelemetryCollector, verifySubagentTelemetry } from './SubagentTelemetryCollector.ts';
import { loginSubagentDeploymentClient, type SubagentDeploymentClient as Client } from './SubagentDeploymentClient.ts';
import { captureSubagentCampaignFailure } from '../../integration/subagents/support/diagnostics/SubagentCampaignDiagnostics.ts';
import { subagentFailureLocations } from '../../integration/subagents/support/diagnostics/SubagentFailureDiagnostics.ts';
import { deploymentProgressBarrier, qualifyDeploymentProgress } from './SubagentDeploymentProgress.ts';

type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
type Root = { client: Client; id: string; children: Array<{ id: string; latestRunId: string }> };
type Entry = { runId: string; workerId: string; pid: number; enteredAt: string };
const enabled = process.env.GAIA_RUN_SUBAGENT_DEPLOYMENT_ACCEPTANCE === 'true';

(enabled ? describe : describe.skip)('Complete multiworker deployment qualification (synthetic, disposable)', function () {
  const durationMs = Number(process.env.GAIA_SUBAGENT_SOAK_DURATION_MS ?? 7_200_000);
  const heldDurationMs = Number(process.env.GAIA_SUBAGENT_SOAK_HOLD_MS ?? (durationMs >= 60_000 ? 30_000 : 0));
  this.timeout(durationMs + 900_000);

  it('sustains five users in several chats, ordinary Runs, canonical joins and complete worker replacement', async () => {
    assert(Number(process.versions.node.split('.')[0]) >= 24, 'Deployment qualification requires the supported Node 24 runtime');
    assert(Number.isSafeInteger(durationMs) && durationMs >= 1000 && durationMs <= 14_400_000,
      'Explicit bounded soak duration is required (default two hours, maximum four hours)');
    assert(Number.isSafeInteger(heldDurationMs) && heldDurationMs >= 0 && heldDurationMs <= 60_000
      && (durationMs < 60_000 || heldDurationMs >= 30_000), 'Long campaigns must hold every full cohort for 30 to 60 seconds');
    const users: SubagentFixtureUser[] = Array.from({ length: 5 }, () => ({ id: randomUUID(),
      email: `deployment-${randomBytes(12).toString('hex')}@example.test`, password: `Fixture-${randomBytes(24).toString('hex')}!` }));
    const collectorDirectory = await mkdtemp(join(tmpdir(), 'gaia-subagent-telemetry-'));
    const collector = await startSubagentTelemetryCollector(collectorDirectory);
    const fixture = await startSubagentBackendFixture({ profile: 'distributed', workerReplicas: 3, runLeaseTiming: 'production',
      telemetryEndpoint: collector.endpoint,
      startupTimeoutMs: 300_000, additionalUsers: users, runWorkerConcurrency: 40,
      parallelProviderBarrier: true, progressProviderBarrier: true, progressProviderTimeoutMs: 300_000, modelRequestLimit: 64,
      parallelProviderTimeoutMs: 120_000, pauseAfterJoinClaim: true,
      subagentPolicy: { maxConcurrent: 20, maxTotal: 20,
        scheduling: { maxConcurrent: 100, maxConcurrentPerUser: 20, userLimits: {} } } })
      .catch(async error => { await collector.close(); throw error; });
    const started = Date.now();
    const workerEntries = new Map<string, number>();
    const checkpoint = { startedAt: new Date(started).toISOString(), durationMs,
      heldDurationMs, directory: fixture.diagnosticsDirectory, collectorDirectory, apiBase: fixture.base,
      apiPid: fixture.apiProcessId, workers: fixture.workerProcesses(), rounds: 0, children: 0,
      result: 'running', replacement: false, sessionRefreshes: 0, reusedWorkers: 0, concurrentReports: 0,
      cancelledChildren: 0, cancellationReports: 0, runLeaseRenewals: 0, subsequentSessionRefreshes: 0,
      phase: 'starting', lastProgressAt: new Date().toISOString() };
    const progressReplacements: Array<{ workerId: string; priorPid: number; replacementPid: number; recoveredWorkerId: string; recoveredPid: number }> = [];
    let cleanupErrors: unknown[];
    const currentRunIds = new Set<string>();

    try {
      const leaseTimings = await fixture.runtimeLeaseTimings();
      assert.equal(leaseTimings.length, 3);
      for (const timing of leaseTimings) {
        assert.equal(timing.leaseDurationMs, 60_000, 'Complete workers must use the production Run lease duration');
        assert.equal(timing.recoveryIntervalMs, 30_000, 'Complete workers must use the production recovery interval');
      }
      const recoveryObservationMs = Math.max(...leaseTimings.map(timing => timing.leaseDurationMs + timing.recoveryIntervalMs)) + 60_000;
      console.info('Deployment effective lease timing:', JSON.stringify({ leaseTimings, recoveryObservationMs }));
      const clients = await Promise.all(users.map(user => loginSubagentDeploymentClient(fixture.base, user)));
      const probeClient = await loginSubagentDeploymentClient(fixture.base, { id: randomUUID(), ...fixture.credentials });
      for (const client of [...clients, probeClient]) await client.refresh();
      checkpoint.sessionRefreshes = [...clients, probeClient].reduce((count, client) => count + client.refreshCount(), 0);
      await save();
      console.info('Deployment campaign started:', JSON.stringify(checkpoint));
      do {
        currentRunIds.clear();
        checkpoint.phase = 'capacity';
        await save();
        const roundStarted = Date.now();
        for (const worker of fixture.workerProcesses()) {
          const health = await fetch(`http://127.0.0.1:${worker.healthPort}/health/ready`, { signal: AbortSignal.timeout(15_000) });
          assert.equal(health.status, 200, 'Each complete replica must remain ready');
        }
        const roots: Root[] = [];
        for (const client of clients) {
          for (let chat = 0; chat < 2; chat++) roots.push(await createRoot(client, 'subagent-fixture/multiuser', 10, currentRunIds));
        }
        const childIds = new Set(roots.flatMap(root => root.children.map(child => child.latestRunId)));
        assert.equal(childIds.size, 100, 'Five authenticated users must each own twenty independent child Runs');
        await until(async () => (await entries(fixture, childIds)).length === 100,
          60_000, 'One hundred provider calls must enter together across complete workers');
        const observed = await entries(fixture, childIds);
        assert.equal(new Set(observed.map(entry => entry.workerId)).size, 3,
          'Every independent worker process must execute actual providers');
        assert.equal(new Set(observed.map(entry => entry.pid)).size, 3);
        checkpoint.lastProgressAt = new Date().toISOString();
        await save();
        const files = await readdir(fixture.diagnosticsDirectory);
        for (const root of roots) {
          for (const child of root.children) assert(!files.includes(`parallel-exit-${child.latestRunId}.json`));
        }
        for (const entry of observed) workerEntries.set(entry.workerId, (workerEntries.get(entry.workerId) ?? 0) + 1);
        await ordinaryRun(clients[0]);
        const duplicateTarget = observed[0].runId;
        const before = await fixture.recoveryDiagnostics(duplicateTarget, false);
        const repeated = await fixture.recoveryDiagnostics(duplicateTarget, true, true);
        assert.equal(repeated.jobs.reduce((count, job) => count + (job.duplicateDeliveries ?? 0), 0), 2);
        const after = await fixture.recoveryDiagnostics(duplicateTarget, false);
        assert.equal(after.lease.ownerId, before.lease.ownerId, 'Duplicate delivery cannot replace canonical execution ownership');
        assert.equal(after.run.engineExecutionId, before.run.engineExecutionId);
        if (!checkpoint.runLeaseRenewals) {
          await until(async () => {
            const renewed = await fixture.recoveryDiagnostics(duplicateTarget, false);
            assert.equal(renewed.lease.ownerId, before.lease.ownerId);
            assert.equal(renewed.run.engineExecutionId, before.run.engineExecutionId);
            return Date.parse(String(renewed.lease.lastRenewedAt)) > Date.parse(String(before.lease.lastRenewedAt))
              && Date.parse(String(renewed.lease.expiresAt)) > Date.parse(String(before.lease.expiresAt));
          }, 45_000, 'A real held child must renew its production execution lease without changing ownership');
          checkpoint.runLeaseRenewals++;
        }
        const probe = await createRoot(probeClient, 'subagent-fixture/parallel-one', 1, currentRunIds);
        const probeId = probe.children[0].latestRunId;
        const probeIds = new Set([probeId]);
        const telemetryIds = new Set([...childIds, ...roots.map(root => root.id), probe.id, probeId]);
        await delay(heldDurationMs);
        await delay(4500);
        assert.equal((await probeClient.request(`/runs/${probeId}`)).value.status, 'queued');
        assert.equal((await entries(fixture, probeIds)).length, 0);
        // Releasing one user's first child proves a late eligible user receives the next shared slot.
        await release(fixture, [roots[0].children[0].latestRunId]);
        await until(async () => (await entries(fixture, probeIds)).length === 1, 15_000,
          'A newly eligible user must receive shared capacity after release');
        await ordinaryRun(clients[1]);
        // Vary completion order and preserve real mixed provider durations from the maintained fixture.
        const ordered = observed.map(entry => entry.runId).reverse();
        for (let offset = 0; offset < ordered.length; offset += 20) {
          await release(fixture, ordered.slice(offset, offset + 20));
          await delay(250);
        }
        await release(fixture, [probeId]);
        if (!checkpoint.replacement) {
          const claim = await fixture.waitForJoinClaim();
          // A hard kill legitimately drops the dying SDK's unflushed batch; establish collector delivery first.
          await exportedTelemetry(collector.output, telemetryIds, roundStarted);
          assert(claim.workerId && claim.pid);
          const owner = fixture.workerProcesses().find(worker => worker.identity === claim.workerId);
          assert.equal(owner?.pid, claim.pid, 'The killed process must own the committed join claim');
          await fixture.replaceWorker(claim.workerId);
          const replacement = fixture.workerProcesses().find(worker => worker.identity === claim.workerId);
          assert(replacement?.alive && replacement.pid !== claim.pid);
          checkpoint.replacement = true;
          console.info('Deployment committed-join replacement:', JSON.stringify({ runId: claim.runId,
            workerId: claim.workerId, priorPid: claim.pid, replacementPid: replacement.pid }));
        }
        for (const root of [...roots, probe]) await verifyRoot(fixture, root, recoveryObservationMs);
        assert(fixture.workerProcesses().every(worker => worker.alive));
        currentRunIds.clear(); // Failure diagnostics are bounded to the currently exercising phase.
        checkpoint.phase = 'retained-progress-cancellation';
        checkpoint.lastProgressAt = new Date().toISOString();
        await save();
        const barrier = deploymentProgressBarrier(2, recoveryObservationMs);
        const attempts = await Promise.allSettled([0, 1].map(index => qualifyDeploymentProgress(fixture,
          clients[(checkpoint.rounds + index) % clients.length], currentRunIds, recoveryObservationMs,
          { concurrentReady: barrier.arrive, replaceDuringProgress: checkpoint.rounds === 0 && index === 0 })))
          .finally(() => barrier.dispose());
        const failures = attempts.filter(result => result.status === 'rejected').map(result => result.reason as unknown);
        if (failures.length) throw new AggregateError(failures, 'Concurrent deployment progress cohort failed');
        const progress = attempts.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        for (const result of progress) {
          checkpoint.reusedWorkers += result.reusedWorkers;
          checkpoint.concurrentReports += result.concurrentReports;
          checkpoint.cancelledChildren += result.cancelledChildren;
          checkpoint.cancellationReports += result.cancellationReports;
          if (result.replacement) progressReplacements.push(result.replacement);
        }
        checkpoint.rounds++;
        checkpoint.children += 101 + progress.reduce((count, result) => count + result.childRuns, 0);
        checkpoint.sessionRefreshes = [...clients, probeClient].reduce((count, client) => count + client.refreshCount(), 0);
        checkpoint.subsequentSessionRefreshes = checkpoint.sessionRefreshes - clients.length - 1;
        checkpoint.phase = 'cohort-completed';
        checkpoint.lastProgressAt = new Date().toISOString();
        await save();
        console.info('Deployment collector evidence:', JSON.stringify(await exportedTelemetry(collector.output, telemetryIds, roundStarted)));
        console.info('Deployment campaign progress:', JSON.stringify({ rounds: checkpoint.rounds, children: checkpoint.children,
          elapsedMs: Date.now() - started, workerEntries: Object.fromEntries(workerEntries) }));
        // Keep the campaign bounded in request rate and retained disposable data: at most one cohort per minute.
        if (Date.now() - started < durationMs) await delay(Math.max(0, 60_000 - (Date.now() - roundStarted)));
      } while (Date.now() - started < durationMs);
      if (durationMs >= 900_000) {
        assert([...clients, probeClient].every(client => client.refreshCount() >= 2), 'Every real browser session must rotate beyond its initial forced refresh');
        assert(checkpoint.subsequentSessionRefreshes >= 6, 'Long authentication must rotate all six real browser sessions beyond the initial forced refreshes');
      }
      assert(Date.now() - started >= durationMs);
      checkpoint.result = 'passed';
      checkpoint.phase = 'completed';
      await save();
    } catch (error) {
      checkpoint.result = 'failed';
      await save().catch(() => {});
      await captureSubagentCampaignFailure({ directory: fixture.diagnosticsDirectory, runIds: currentRunIds,
        workerTail: fixture.diagnostics(), readMetadata: id => fixture.recoveryDiagnostics(id, false) })
        .catch(diagnosticError => console.error('Deployment failure snapshot unavailable:', JSON.stringify(subagentFailureLocations(diagnosticError))));
      throw error;
    } finally {
      const release = await Promise.allSettled([writeFile(join(fixture.diagnosticsDirectory, 'parallel-release'), 'release')]);
      const cleanup = await Promise.allSettled([fixture.close({ preserveDirectory: true }), collector.close()]);
      cleanupErrors = [...release, ...cleanup].filter(result => result.status === 'rejected').map(result => result.reason as unknown);
      if (cleanupErrors.length) {
        checkpoint.result = 'cleanup-failed';
        await save().catch(() => {});
      }
    }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, 'Owned deployment fixture cleanup failed');

    async function save() {
      await writeFile(join(fixture.diagnosticsDirectory, 'deployment-campaign.json'), JSON.stringify({ ...checkpoint,
        workers: fixture.workerProcesses(), workerEntries: Object.fromEntries(workerEntries), progressReplacements }, null, 2));
    }
  });
});

async function createRun(client: Client, model: string, delegated: boolean): Promise<string> {
  const conversation = await client.request('/conversations', { title: 'Disposable deployment qualification', model, delegation: { enabled: delegated } });
  assert.equal(conversation.status, 200);
  const started = await client.request('/runs', { conversationId: conversation.value.id, model, tools: [], providerStreamingEnabled: true,
    content: [{ type: 'text', text: 'Complete this independent deterministic fixture assignment.' }] });
  assert.equal(started.status, 202);
  return String(started.value.runId);
}

async function createRoot(client: Client, model = 'subagent-fixture/multiuser', count = 10, tracked?: Set<string>): Promise<Root> {
  const id = await createRun(client, model, true);
  tracked?.add(id);
  let children: Root['children'] = [];
  await until(async () => {
    const response = await client.request(`/runs/${id}/subagents`);
    assert.equal(response.status, 200);
    children = response.value.subagents as Root['children'];
    for (const child of children) tracked?.add(child.latestRunId);
    return children.length === count;
  }, 30_000, 'Every requested child must be canonically admitted');
  return { client, id, children };
}

async function entries(fixture: Fixture, selected: ReadonlySet<string>): Promise<Entry[]> {
  const files = (await readdir(fixture.diagnosticsDirectory)).filter(name => name.startsWith('parallel-enter-')
    && selected.has(name.slice('parallel-enter-'.length, -'.json'.length)));
  return Promise.all(files.map(async name => JSON.parse(await readFile(join(fixture.diagnosticsDirectory, name), 'utf8')) as Entry));
}

async function release(fixture: Fixture, ids: string[]): Promise<void> {
  for (const id of ids) await writeFile(join(fixture.diagnosticsDirectory, `parallel-release-${id}`), 'release');
}

async function ordinaryRun(client: Client): Promise<void> {
  const id = await createRun(client, 'subagent-fixture/child', false);
  await completed(client, id, 15_000);
  assert.deepEqual((await client.request(`/runs/${id}/subagents`)).value.subagents, []);
}

async function verifyRoot(fixture: Fixture, root: Root, recoveryObservationMs: number): Promise<void> {
  await completed(root.client, root.id, recoveryObservationMs);
  const result = await root.client.request(`/runs/${root.id}/result`);
  assert.equal(result.status, 200);
  const serialized = JSON.stringify(result.value);
  const message = result.value.message as { content: Array<Record<string, unknown>> };
  assert(Array.isArray(message.content));
  const tools = message.content.filter(item => item.type === 'tool_invocation');
  assert.equal(new Set(tools.map(item => item.toolInvocationId)).size, tools.length, 'Canonical tool results must not be duplicated');
  const spawns = tools.filter(item => item.functionName === 'subagent_spawn');
  assert.equal(spawns.length, root.children.length, 'Every child must have exactly one canonical spawn result');
  assert(spawns.every(item => item.status === 'completed' && item.displayResult));
  for (let index = 1; index <= root.children.length; index++)
    assert(serialized.includes(`Fixture parallel worker-${index} initial task${root.children.length === 10 ? ` root-${root.id}` : ''}`),
      'Joined results must belong to the canonical root');
  for (const child of root.children) {
    const history = await root.client.request(`/subagents/${child.id}/runs`);
    assert.equal(history.status, 200);
    const runs = history.value.runs as Array<Record<string, unknown>>;
    assert.equal(runs.length, 1, 'Replacement and dispatch recovery cannot duplicate child admission');
    assert.equal(runs[0].id, child.latestRunId);
    assert.equal(runs[0].status, 'completed');
    const events = await root.client.events(child.latestRunId);
    assert.equal((events.match(/event: run.completed/g) ?? []).length, 1);
  }
  await until(async () => Number((await fixture.recoveryDiagnostics(root.id, false)).root.activeCount) === 0,
    15_000, 'Completed roots must release all canonical reservations');
  const events = await root.client.events(root.id);
  assert.equal((events.match(/event: run.completed/g) ?? []).length, 1, 'Parent completion must be exactly once');
  assert(!events.includes('event: run.failed'));
}

async function completed(client: Client, id: string, timeoutMs: number): Promise<void> {
  await until(async () => {
    const run = await client.request(`/runs/${id}`);
    assert.equal(run.status, 200);
    assert(!['failed', 'cancelled'].includes(String(run.value.status)), `Unexpected terminal ${run.value.status}`);
    return run.value.status === 'completed';
  }, timeoutMs, 'Canonical Run did not complete');
}

async function until(predicate: () => Promise<boolean>, timeoutMs: number, message: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(500);
  }
  assert.fail(message);
}

async function exportedTelemetry(output: string, runIds: ReadonlySet<string>, metricsAfterMs: number): Promise<Record<string, number>> {
  const deadline = Date.now() + 30_000;
  while (true) {
    try { return await verifySubagentTelemetry(output, { runIds, metricsAfterMs }); }
    catch (error) {
      if (!(error instanceof assert.AssertionError) || Date.now() >= deadline) throw error;
      // Both the runtime SDK and collector batch asynchronously; observe their real eventual export.
      await delay(1000);
    }
  }
}
