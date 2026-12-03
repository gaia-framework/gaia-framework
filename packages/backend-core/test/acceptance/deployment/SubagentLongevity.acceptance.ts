import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { LONGEVITY_MARKER, LONGEVITY_MODEL } from '../../integration/subagents/support/longevity/SubagentLongevityProvider.ts';
import { longevityTimestampMs } from '../../integration/subagents/support/longevity/SubagentLongevityTimestamp.ts';
import type { LongevityWorkspaceRunner } from '../../integration/subagents/support/longevity/SubagentLongevityRunners.ts';
import { loginSubagentDeploymentClient, type SubagentDeploymentClient } from './SubagentDeploymentClient.ts';
import { assertLongevityElapsed, assertUnlimitedDurableExecution, durableLongevityPolicy, durableLongevityProfile } from './SubagentLongevityPolicy.ts';
import { assertLongevityOwnedGone, freezeLongevitySource, hash, saveLongevityFailureDatabase, verifyLongevitySource, verifyLongevityWorkspaceImage } from './SubagentLongevityEvidence.ts';

const enabled = process.env.GAIA_RUN_SUBAGENT_DURABLE_LONGEVITY === 'true';
const policy = durableLongevityPolicy(process.env.GAIA_SUBAGENT_DURABLE_LONGEVITY_SMOKE === 'true');
type Row = Record<string, unknown>;

(enabled ? describe : describe.skip)('Combined durable parent and retained child longevity (controlled provider)', function () {
  this.timeout(policy.watchdogMs + 300_000);
  it('preserves unlimited execution, authority, acknowledgments, identity and effects through replacement', async () => {
    assert(Number(process.versions.node.split('.')[0]) >= 24);
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
    const topology = durableLongevityProfile(process.env.GAIA_SUBAGENT_DURABLE_LONGEVITY_PROFILE, image);
    const frozen = await freezeLongevitySource(root, image, topology.profile);
    const fixture = await startSubagentBackendFixture({ profile: topology.profile, workerReplicas: topology.workerReplicas,
      runLeaseTiming: 'production', startupTimeoutMs: 300_000, durableLongevity: { pacingMs: policy.pacingMs },
      workspaceImage: image, modelRequestLimit: topology.maxModelRequests, subagentPolicy: { maxConcurrent: 2, maxTotal: 4,
        maxAdmissions: 16, maxTaskDurationMs: policy.watchdogMs, maxReservedInputTokens: 134_217_728 } });
    const directory = fixture.diagnosticsDirectory;
    console.info('Controlled durable longevity started:', JSON.stringify({ directory, qualification: policy.smoke ? 'smoke-only' : 'one-hour', frozenHead: frozen.head }));
    const manifestPath = join(directory, 'durable-longevity-frozen-manifest.json');
    const manifestBytes = JSON.stringify(frozen, null, 2); await writeFile(manifestPath, manifestBytes);
    const tracked = new Set<string>();
    const evidence: Row = { result: 'running', qualification: policy.smoke ? 'smoke-only' : 'one-hour', policy, topology,
      frozen: { head: frozen.head, node: frozen.node, nodeSha256: frozen.nodeSha256,
        sourceFileCount: frozen.sourceFileCount, compiledFileCount: frozen.compiledFileCount,
        manifestPath, manifestSha256: hash(manifestBytes), images: frozen.images },
      directory, workspaceImage: image ?? null, workspaceQualification: image ? 'pending' : 'not-selected',
      workspaceExecutorReplacement: 'not-injected',
      authorityPolicy: { maxModelRequests: topology.maxModelRequests, maxAdmissions: 16, maxTaskDurationMs: policy.watchdogMs,
        maxReservedInputTokens: 134_217_728, maxReservedOutputTokens: topology.maxReservedOutputTokens, legacyIterationCeiling: 3 }, samples: [] };
    let failure: unknown;
    let ownedClient: SubagentDeploymentClient | undefined;
    let originalWorkspace: LongevityWorkspaceRunner | undefined;
    const watchdogAt = Date.now() + policy.watchdogMs;
    try {
      const timings = await fixture.runtimeLeaseTimings();
      assert.equal(timings.length, topology.workerReplicas);
      for (const timing of timings) {
        assert.equal(timing.leaseDurationMs, 60_000); assert.equal(timing.recoveryIntervalMs, 30_000);
        assert.deepEqual(timing.runtime, { deploymentMode: topology.profile,
          processRole: topology.profile === 'distributed' ? 'worker' : 'combined',
          databaseType: topology.profile === 'distributed' ? 'pg' : 'sqlite',
          queueProvider: topology.profile === 'distributed' ? 'bullmq' : 'memory', recoveryEnabled: true,
          workspaceEnabled: topology.profile === 'standalone', durableWorkspaceEnabled: topology.profile === 'standalone' });
      }
      evidence.runtime = timings;
      if (topology.profile === 'standalone') await assertRecoveryScan(fixture.apiProcessId!);
      const client = await loginSubagentDeploymentClient(fixture.base, { id: randomUUID(), ...fixture.credentials });
      ownedClient = client;
      await client.refresh();
      const conversation = await request('/conversations', { title: 'Disposable combined durable longevity', model: LONGEVITY_MODEL,
        delegation: { enabled: true } });
      const conversationId = String(conversation.id);
      const start = async (reuse: boolean) => {
        const run = await request('/runs', { conversationId, model: LONGEVITY_MODEL, tools: image ? [{ name: 'workspace' }] : [],
          providerStreamingEnabled: true, execution: { durable: true, maxToolCallRounds: null, maxDurationMs: null, context: { mode: 'disabled' } },
          content: [{ type: 'text', text: JSON.stringify({ reuse, marker: LONGEVITY_MARKER }) }] }, 202);
        tracked.add(String(run.runId)); return String(run.runId);
      };
      const parent = await start(false);
      const workers = await poll(async () => (await request(`/runs/${parent}/subagents`)).subagents as Row[], values => values.length === 1 && !!values[0].currentRunId);
      const worker = workers[0]; const workerId = String(worker.id); const child = String(worker.currentRunId); tracked.add(child);
      assert.equal(worker.name, 'Durable longevity reviewer');
      await poll(async () => (await request(`/runs/${child}`)).status, status => status === 'running');
      await poll(() => fixture.longevityMetadata(parent), metadata => metadata.reports.length > 0);
      for (const id of [parent, child]) assertUnlimitedDurableExecution((await fixture.longevityMetadata(id)).execution);
      if (image) {
        const workspace = await poll(() => fixture.longevityMetadata(child), metadata => metadata.workspaces.some(workspace => !!workspace.runnerId));
        const actual = workspace.workspaces.find(workspace => workspace.runnerId)!; assert.equal(actual.durable, true);
        originalWorkspace = { workspaceId: String(actual.id), runnerId: String(actual.runnerId) };
        evidence.originalWorkspace = originalWorkspace;
        await verifyLongevityWorkspaceImage(String(actual.runnerId), frozen.images.find(value => value.reference === image)!.id);
      }
      const readyAt = Date.now(); evidence.readyAt = new Date(readyAt).toISOString(); evidence.parent = parent; evidence.child = child; evidence.workerId = workerId;
      await save();
      console.info('Controlled durable longevity ready:', JSON.stringify({ directory, readyAt: evidence.readyAt,
        earliestFinishAt: new Date(readyAt + policy.durationMs).toISOString(), parent, child }));
      const initialChildLease = await fixture.recoveryDiagnostics(child, false);
      assert(initialChildLease.lease?.ownerId);
      const claim = await poll(async () => readJson(join(directory, 'longevity-crash-claim.json')) as Promise<Row>, value => value.runId === parent);
      const owner = fixture.workerProcesses().find(value => value.identity === claim.workerId);
      assert(owner?.alive && owner.pid === claim.pid, 'Only the acknowledged boundary owner can be replaced');
      const before = await fixture.recoveryDiagnostics(parent, false);
      assert.equal(before.lease?.ownerId, claim.ownerId);
      const beforeMetadata = await fixture.longevityMetadata(parent);
      assert(beforeMetadata.continuation && beforeMetadata.continuation.rounds > 0);
      if (topology.profile === 'standalone') await holdChild('parent-companion', child, parent, false);
      await fixture.replaceWorker(String(claim.workerId), Number(claim.pid));
      evidence.workerReplacement = { ...claim, replacementPid: fixture.workerProcesses().find(value => value.identity === claim.workerId)?.pid };
      await save();
      await poll(() => fixture.longevityMetadata(parent), value => value.continuation!.revision > beforeMetadata.continuation!.revision);
      if (topology.profile === 'standalone') await holdChild('api', child, parent, true);
      evidence.apiReplacement = await fixture.restartApi(fixture.apiProcessId);
      if (topology.profile === 'standalone') await assertRecoveryScan(fixture.apiProcessId!);
      await save();
      const afterRestart = await request(`/runs/${parent}`); assert.equal(afterRestart.status, 'running');
      let lastChildRevision = 0;
      let leaseRenewed = false;
      let priorLease = (await poll(() => fixture.recoveryDiagnostics(child, false), value => !!value.lease)).lease;
      let childReplaced = false;
      while (Date.now() - readyAt < policy.durationMs || !childReplaced) {
        const metadata = await fixture.longevityMetadata(child);
        assertUnlimitedDurableExecution(metadata.execution);
        assert(metadata.continuation && metadata.continuation.revision >= lastChildRevision);
        lastChildRevision = metadata.continuation.revision;
        const lease = await fixture.recoveryDiagnostics(child, false);
        assert.equal((await request(`/runs/${parent}`)).status, 'running');
        assert.equal(lease.run?.status, 'running');
        leaseRenewed ||= !!lease.lease && lease.lease.ownerId === priorLease?.ownerId
          && longevityTimestampMs(lease.lease.lastRenewedAt) > longevityTimestampMs(priorLease.lastRenewedAt);
        if (lease.lease) priorLease = lease.lease;
        const samples = evidence.samples as Row[]; assert(samples.length < 512);
        samples.push({ at: new Date().toISOString(), childRevision: lastChildRevision, lease: lease.lease, budget: metadata.budget });
        assert(longevityTimestampMs(Number(metadata.budget?.deadlineAt)) > Date.now(), 'Explicit delegation authority budget must remain live');
        assert(Number(metadata.budget?.modelRequestCount) <= topology.maxModelRequests);
        if (!childReplaced && Date.now() - readyAt >= (policy.smoke ? 0 : policy.durationMs / 3)) {
          const childClaim = await holdChild('child', child, parent, topology.profile === 'standalone');
          const childOwner = fixture.workerProcesses().find(value => value.identity === childClaim.workerId);
          assert(childOwner?.alive && childOwner.pid === childClaim.pid);
          const beforeChild = await fixture.longevityMetadata(child);
          assert(beforeChild.checkpoints.every(checkpoint => checkpoint.calls.every(call => call.executionStatus !== 'executing')));
          assert(beforeChild.invocations.some(call => call.functionName === 'subagent_report' && call.status === 'completed'));
          assert.equal((await fixture.recoveryDiagnostics(child, false)).lease?.ownerId, childClaim.ownerId);
          await fixture.replaceWorker(String(childClaim.workerId), Number(childClaim.pid));
          if (topology.profile === 'standalone') await assertRecoveryScan(fixture.apiProcessId!);
          const recovered = await poll(() => fixture.longevityMetadata(child), value => !!value.continuation
            && value.continuation.revision > beforeChild.continuation!.revision);
          const recoveredLease = await poll(() => fixture.recoveryDiagnostics(child, false), value => !!value.lease && value.lease.ownerId !== childClaim.ownerId);
          assert.equal(recoveredLease.run?.id, child);
          assert(recovered.continuation!.rounds >= beforeChild.continuation!.rounds);
          if (image) assert(recovered.workspaces.some(workspace => workspace.id === childClaim.workspaceId));
          evidence.childReplacement = { ...childClaim, recoveredOwnerId: recoveredLease.lease.ownerId,
            beforeRevision: beforeChild.continuation!.revision, afterRevision: recovered.continuation!.revision };
          console.info('Controlled durable child recovered:', JSON.stringify({ directory, child, beforeRevision: beforeChild.continuation!.revision,
            afterRevision: recovered.continuation!.revision }));
          childReplaced = true; priorLease = recoveredLease.lease;
        }
        await save(); await delay(policy.pacingMs);
        assert(Date.now() < watchdogAt, 'Owned qualification watchdog expired');
      }
      assertLongevityElapsed(readyAt, Date.now(), policy.durationMs, policy.smoke);
      assert(childReplaced, 'The child execution owner must actually be replaced');
      if (!leaseRenewed) await poll(async () => (await fixture.recoveryDiagnostics(child, false)).lease,
        value => !!value && value.ownerId === priorLease?.ownerId
          && longevityTimestampMs(value.lastRenewedAt) > longevityTimestampMs(priorLease.lastRenewedAt));
      evidence.runLeaseRenewed = true;
      const childMetadata = await fixture.longevityMetadata(child);
      if (!policy.smoke) assert(childMetadata.continuation!.rounds > 10, 'Real durable work must cross the legacy ten-round default');
      await release(child); await settle(parent, 'completed'); await settle(child, 'completed');
      const result = await request(`/runs/${parent}/result`); assert(JSON.stringify(result).includes(LONGEVITY_MARKER));
      const content = (result.message as { content: Array<{ type: string; text?: string; contentItemId?: string }> }).content;
      const updates = content.filter(item => item.type === 'intermediate_text' && item.text?.startsWith('Durable child progress observed'));
      assert(updates.length > 0, 'Durable progress must survive in the final parent result');
      assert.equal(new Set(updates.map(item => item.text)).size, updates.length, 'Recovery must not publish a parent update twice');
      assert.equal(new Set(updates.map(item => item.contentItemId)).size, updates.length);
      await assertReceipts(parent);
      const reusedParent = await start(true);
      const reused = await poll(async () => (await request(`/runs/${reusedParent}/subagents`)).subagents as Row[],
        values => values.length === 1 && !!values[0].currentRunId);
      assert.equal(reused[0].id, workerId); const reusedChild = String(reused[0].currentRunId); tracked.add(reusedChild);
      assert.equal(reused[0].name, worker.name);
      for (const id of [reusedParent, reusedChild]) await poll(() => fixture.longevityMetadata(id), value => !!value.execution);
      assertUnlimitedDurableExecution((await fixture.longevityMetadata(reusedChild)).execution);
      const retainedHistory = await poll(() => readJson(join(directory, `longevity-retained-history-${reusedChild}.json`)), value => value.originalResultPresent === true);
      evidence.reuse = { parent: reusedParent, child: reusedChild, workerId, name: worker.name, retainedHistory };
      const enqueue = async () => {
        const queued = await request(`/subagents/${workerId}/runs`, { parentRunId: reusedParent,
          content: [{ type: 'text', text: `Retain ${LONGEVITY_MARKER}; queued FIFO task` }] }, 201, { 'Idempotency-Key': randomUUID() });
        tracked.add(String(queued.id)); return String(queued.id);
      };
      const first = await enqueue(); const second = await enqueue();
      assert.equal((await request(`/runs/${first}`)).status, 'queued'); assert.equal((await request(`/runs/${second}`)).status, 'queued');
      await request(`/runs/${reusedChild}/cancel`, {}); await settle(reusedChild, 'cancelled');
      await poll(async () => (await request(`/runs/${first}`)).status, value => value === 'running');
      assert.equal((await request(`/runs/${second}`)).status, 'queued', 'Cancelled work releases exactly the next FIFO assignment');
      await release(first); await settle(first, 'completed');
      await poll(async () => (await request(`/runs/${second}`)).status, value => value === 'running');
      await release(second); await settle(second, 'completed'); await settle(reusedParent, 'completed');
      await assertReceipts(reusedParent);
      const retained = await request(`/subagents/${workerId}`); assert.equal(retained.state, 'open'); assert.equal(retained.conversationId, worker.conversationId);
      assert.equal(retained.name, worker.name);
      for (const id of [parent, reusedParent]) assert.equal(Number((await fixture.longevityMetadata(id)).budget?.activeCount), 0);
      evidence.sessionRefreshes = client.refreshCount(); if (!policy.smoke) assert(client.refreshCount() >= 4);
      evidence.elapsedMs = Date.now() - readyAt;
      const artifacts = (await readdir(directory)).filter(file => file.startsWith(`longevity-artifact-${child}-`));
      if (image) { assert(artifacts.length >= 2); let finalRead = false;
        for (const file of artifacts) { const receipt = await readJson(join(directory, file));
          assert.equal(receipt.sha256, hash(LONGEVITY_MARKER)); finalRead ||= receipt.final === true; }
        assert(finalRead, 'The original child must read its exact artifact after both owner and API recovery');
        evidence.workspaceQualification = 'actual-exec-and-exact-read-before-after-recovery'; }
      const renewalPath = join(directory, 'longevity-workspace-renewals.jsonl');
      const renewals = await readFile(renewalPath, 'utf8').catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
        throw error;
      });
      const renewalReceipts: Array<{ expiresAt: string; observedAt: string }> = renewals.trim() ? renewals.trim().split('\n').map(line => JSON.parse(line)) : [];
      for (const receipt of renewalReceipts) {
        const ttl = longevityTimestampMs(receipt.expiresAt) - longevityTimestampMs(receipt.observedAt);
        assert(ttl >= 3_550_000 && ttl <= 3_610_000, 'Only actual normal one-hour credential responses qualify');
      }
      evidence.workspaceCredentialRenewals = renewalReceipts;
      evidence.workspaceRenewalQualification = renewals.trim() ? 'actual-production-TTL-responses-observed' : 'not-observed';
      if (topology.profile === 'standalone') {
        const pid = fixture.apiProcessId!;
        const scans = await poll(async () => (await readFile(join(directory, `longevity-recovery-scans-${pid}.jsonl`), 'utf8'))
          .trim().split('\n').map(line => JSON.parse(line) as { pid: number; at: string; role: string }),
        values => values.length >= 2 && longevityTimestampMs(values.at(-1)!.at) - longevityTimestampMs(values[0].at) >= 29_000);
        assert(scans.every(scan => scan.pid === pid && scan.role === 'combined'));
        evidence.inlineRecoveryHost = { pid, scans: scans.length, firstAt: scans[0].at, lastAt: scans.at(-1)!.at,
          sha256: hash(JSON.stringify(scans)), actualProductionIntervalObserved: true };
      }
      await verifyLongevitySource(root, frozen); evidence.preCleanupResult = policy.smoke ? 'smoke-passed' : 'one-hour-passed';
      evidence.result = 'provisional-awaiting-owned-cleanup'; await save();

      async function request(route: string, body?: unknown, status = 200, headers?: Record<string, string>): Promise<Row> {
        assert(Date.now() < watchdogAt, 'Owned watchdog expired');
        const reply = await client.request(route, body, headers); assert.equal(reply.status, status, `${route} status`); return reply.value;
      }
      async function settle(id: string, status: string) { await poll(async () => (await request(`/runs/${id}`)).status, value => value === status); }
      async function release(id: string) { await writeFile(join(directory, `longevity-release-${id}`), 'release'); }
      async function holdChild(boundary: string, childId: string, parentId: string, requireParkedParent: boolean) {
        await writeFile(join(directory, `longevity-${boundary}-crash-arm-${childId}`), 'arm');
        const held = await poll(() => readJson(join(directory, `longevity-${boundary}-crash-claim.json`)), value => value.runId === childId);
        const metadata = await fixture.longevityMetadata(childId);
        assert(metadata.checkpoints.every(checkpoint => checkpoint.calls.every(call => call.executionStatus !== 'executing')));
        assert(metadata.invocations.some(call => call.functionName === 'subagent_report' && call.status === 'completed'));
        assert.equal((await fixture.recoveryDiagnostics(childId, false)).lease?.ownerId, held.ownerId);
        if (topology.profile === 'standalone') assert.equal(held.pid, fixture.apiProcessId);
        if (requireParkedParent) await poll(() => fixture.recoveryDiagnostics(parentId, false),
          value => value.run?.statusDetail === 'waiting_for_subagents' && !value.lease);
        return held;
      }
      async function assertRecoveryScan(pid: number) {
        await poll(async () => readFile(join(directory, `longevity-recovery-scans-${pid}.jsonl`), 'utf8').catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
          throw error;
        }), value => value.trim().length > 0);
      }
      async function assertReceipts(id: string) {
        const metadata = await fixture.longevityMetadata(id); assert(metadata.reports.length > 0 && metadata.receipts.length > 0);
        assert(metadata.reports.every(report => report.deliveredBy && report.published));
        const delivered = metadata.receipts.flatMap(receipt => receipt.reportIds);
        assert.equal(new Set(delivered).size, delivered.length, 'A report must not acquire duplicate delivery receipts');
        assert.equal(new Set(metadata.invocations.map(call => call.id)).size, metadata.invocations.length);
        const callIds = metadata.invocations.flatMap(call => call.providerCallIds);
        assert(callIds.length > 0 && callIds.every(callId => callId.startsWith(`${id}:longevity:`)));
        assert.equal(new Set(callIds).size, callIds.length, 'One original provider call must identify one canonical invocation');
        assert.equal(new Set(metadata.events.map(event => event.sequence)).size, metadata.events.length);
        assert.equal(metadata.events.filter(event => event.type === 'run.completed').length, 1);
        assert.equal(metadata.events.filter(event => event.type === 'message.completed').length, 1);
        assert(metadata.reports.every(report => delivered.includes(String(report.id))));
      }
    } catch (error) {
      failure = error; evidence.result = 'failed'; evidence.failure = error instanceof Error ? error.name : 'UnknownFailure';
      await save();
      try { await saveLongevityFailureDatabase(directory, topology.profile); evidence.failureDatabaseSaved = true; }
      catch { evidence.failureDatabaseSaved = false; }
    } finally {
      const ownedPids = [fixture.apiProcessId, ...fixture.workerProcesses().map(worker => worker.pid)].filter((pid): pid is number => pid !== undefined);
      try { evidence.workspaceInventoryBeforeCancellation = await fixture.longevityWorkspaceInventory(); await save(); }
      catch (error) { evidence.workspaceInventoryBeforeCancellation = 'unavailable'; failure ??= error; }
      if (!image) evidence.workspaceCleanup = [];
      // Cancel only this attempt's owned Runs. Preserve every attempt directory and SQL failure dump.
      const cancellations = await Promise.allSettled([...tracked].map(async id => {
        assert(ownedClient, 'Owned cleanup must use its current rotated session');
        const reply = await ownedClient.request(`/runs/${id}/cancel`, {});
        assert.equal(reply.status, 200, 'Owned cancellation cleanup must be authenticated');
        await poll(async () => {
          const state = await ownedClient!.request(`/runs/${id}`);
          assert.equal(state.status, 200, 'Owned cancellation settlement must be authenticated');
          return state.value.status;
        }, status => ['completed', 'cancelled', 'failed'].includes(String(status)));
      }));
      evidence.cleanupCancellationFailures = cancellations.filter(value => value.status === 'rejected').length;
      if (cancellations.some(value => value.status === 'rejected')) failure ??= new Error('Owned authenticated cancellation cleanup failed');
      if (image) {
        try {
          const beforeCleanup = await fixture.longevityWorkspaceInventory();
          evidence.workspaceInventoryBeforeCleanup = beforeCleanup; await save();
          evidence.workspaceCleanup = await fixture.finalizeLongevityWorkspaces(!!failure);
          assert(Array.isArray(evidence.workspaceCleanup));
          assert.deepEqual(evidence.workspaceCleanup.map(item => item.id).sort(), beforeCleanup.map(item => item.id).sort(),
            'Cleanup must account for every exact owned workspace');
        }
        catch (error) { evidence.workspaceCleanup = 'failed'; failure ??= error; }
      }
      try { await fixture.close({ preserveDirectory: true }); evidence.cleanup = 'owned-processes-and-selected-profile-resources-stopped'; }
      catch (error) { evidence.cleanup = 'failed'; failure ??= error; }
      try { evidence.cleanupVerification = await assertLongevityOwnedGone(directory, ownedPids, evidence.workspaceCleanup, topology.profile, originalWorkspace); }
      catch (error) { evidence.cleanup = 'failed'; failure ??= error; }
      if (failure && evidence.result !== 'failed') evidence.result = 'cleanup-failed';
      if (!failure) { evidence.result = evidence.preCleanupResult; evidence.final = true; evidence.completedAt = new Date().toISOString();
        evidence.runnerExit = 'must-be-observed-by-invoking-parent'; }
      await save();
    }
    console.info('Controlled durable longevity evidence:', JSON.stringify({ directory, result: evidence.result, cleanup: evidence.cleanup }));
    if (failure) throw failure;

    async function save() { await writeFile(join(directory, 'durable-longevity.json'), JSON.stringify(evidence, null, 2)); }
    async function poll<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
      const deadline = Math.min(watchdogAt, Date.now() + policy.observationMs);
      do {
        const value = await read();
        if (ready(value)) return value;
        await delay(250);
      } while (Date.now() < deadline);
      throw new Error('Bounded longevity observation timed out');
    }
  });
});

async function readJson(path: string): Promise<Row> {
  try { return JSON.parse(await readFile(path, 'utf8')) as Row; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return {};
    throw error;
  }
}
