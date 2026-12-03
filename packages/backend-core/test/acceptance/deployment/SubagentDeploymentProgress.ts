import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import type { SubagentDeploymentClient } from './SubagentDeploymentClient.ts';
import { subagentFailureLocations } from '../../integration/subagents/support/diagnostics/SubagentFailureDiagnostics.ts';

type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
type Row = Record<string, unknown>;
interface Worker { id: string; currentRunId: string; task: string }
export interface DeploymentReport { id: string; subagentId: string; childRunId: string; parentRunId: string; sequence: number; message: string; createdAt: string }
interface Item { type: string; text?: string; contentItemId?: string }
interface Replacement { workerId: string; priorPid: number; replacementPid: number; recoveredWorkerId: string; recoveredPid: number }

/** Exercises the retained/progress contracts through normal authenticated HTTP and controlled providers. */
export async function qualifyDeploymentProgress(fixture: Fixture, client: SubagentDeploymentClient, tracked: Set<string>, recoveryMs: number,
  options: { replaceDuringProgress?: boolean; concurrentReady?: () => Promise<void> } = {}) {
  const releases = new Set<string>();
  const parents = new Set<string>();
  let failure: unknown;
  let cleanupErrors: unknown[];
  let outcome: { reusedWorkers: number; concurrentReports: number; cancelledChildren: number; cancellationReports: number; childRuns: number; replacement?: Replacement } | undefined;
  const conversation = async (model: string) => {
    const response = await client.request('/conversations', { title: 'Disposable deployment progress', model, delegation: { enabled: true } });
    assert.equal(response.status, 200);
    return String(response.value.id);
  };
  const start = async (conversationId: string, model: string) => {
    const response = await client.request('/runs', { conversationId, model, tools: [], providerStreamingEnabled: true,
      content: [{ type: 'text', text: 'Complete the controlled deployment assignment with progress.' }] });
    assert.equal(response.status, 202);
    const id = String(response.value.runId);
    tracked.add(id);
    parents.add(id);
    return id;
  };
  const workers = async (parent: string, count: number) => poll(async () => {
    const response = await client.request(`/runs/${parent}/subagents`);
    assert.equal(response.status, 200);
    const values = response.value.subagents as Worker[];
    for (const worker of values) if (worker.currentRunId) { tracked.add(worker.currentRunId); releases.add(worker.currentRunId); }
    return values;
  }, values => values.length === count && values.every(worker => !!worker.currentRunId), recoveryMs, 'admitted children');
  const reports = async (values: Worker[]) => (await Promise.all(values.map(async worker => {
    const response = await client.request(`/subagents/${worker.id}`);
    assert.equal(response.status, 200);
    return response.value.reports as DeploymentReport[];
  }))).flat();
  const updates = async (parent: string) => {
    const response = await client.request(`/runs/${parent}/recovery`);
    assert.equal(response.status, 200);
    return ((response.value.partialMessage as { contentItems?: Item[] } | undefined)?.contentItems ?? []).filter(isUpdate);
  };
  const settle = async (parent: string, status = 'completed') => {
    await poll(async () => (await client.request(`/runs/${parent}`)).value, run => run.status === status, recoveryMs, `${status} parent`);
    await poll(async () => Number((await fixture.recoveryDiagnostics(parent, false)).root.activeCount), count => count === 0, recoveryMs, 'released root reservations');
  };
  const completeProgress = async (chat: string, model: string) => {
    const parent = await start(chat, model);
    const children = await workers(parent, 1);
    const observed = await poll(() => reports(children), values => values.some(report => report.parentRunId === parent), recoveryMs, 'worker report');
    const report = observed.find(value => value.parentRunId === parent)!;
    assert.equal(report.childRunId, children[0].currentRunId);
    assert.equal(report.subagentId, children[0].id);
    await poll(() => updates(parent), values => values.length > 0, recoveryMs, 'inline parent update before completion');
    assert.equal((await client.request(`/runs/${parent}`)).value.status, 'running');
    assert.equal((await client.request(`/runs/${children[0].currentRunId}`)).value.status, 'running');
    await fixture.releaseProgressChild(children[0].currentRunId);
    await settle(parent);
    const saved = (await client.request(`/runs/${parent}/result`)).value;
    assert((saved.message as { content: Item[] }).content.some(isUpdate), 'Saved parent retains its explicit inline update');
    return { parent, child: children[0], report };
  };

  try {
    const retainedChat = await conversation('subagent-fixture/progress');
    const original = await completeProgress(retainedChat, 'subagent-fixture/progress');
    const reused = await completeProgress(retainedChat, 'subagent-fixture/reuse');
    assert.equal(reused.child.id, original.child.id);
    assert.notEqual(reused.child.currentRunId, original.child.currentRunId);
    const detail = (await client.request(`/subagents/${original.child.id}`)).value;
    assert.equal(detail.parentRunId, original.parent, 'Worker origin cannot be rewritten');
    const history = (await client.request(`/subagents/${original.child.id}/runs`)).value.runs as Row[];
    assert.equal(history.length, 2);
    assert.deepEqual(history.map(run => run.parentRunId), [original.parent, reused.parent]);
    assert.deepEqual((detail.reports as DeploymentReport[]).map(report => report.id), [original.report.id, reused.report.id]);
    const result = (await client.request(`/runs/${reused.child.currentRunId}/result`)).value;
    assert(finalText(result).includes('retained-progress-7319'), 'The reused child must retain context');
    const transcript = (await client.request(`/conversations/${detail.conversationId}/messages?includeIntermediate=true`)).value as unknown as Row[];
    const assignment = transcript.find(message => message.id === history[1].triggerMessageId);
    assert(assignment && !JSON.stringify(assignment.content).includes('retained-progress-7319'), 'The new assignment cannot supply the retained answer');
    assert.equal((await client.request(`/runs/${original.parent}`)).value.status, 'completed');

    const concurrent = await start(await conversation('subagent-fixture/progress-concurrent'), 'subagent-fixture/progress-concurrent');
    const children = await workers(concurrent, 3);
    await fixture.waitForProgressStage(concurrent, 'parent-wait');
    await options.concurrentReady?.();
    await Promise.all(children.map(worker => fixture.releaseProgressStage(worker.currentRunId, 'report-1')));
    const first = await poll(() => reports(children), values => values.length === 3, recoveryMs, 'simultaneous reports');
    await fixture.releaseProgressStage(concurrent, 'parent-wait');
    await poll(() => updates(concurrent), values => first.every(report => values.some(item => item.text?.includes(report.message))), recoveryMs, 'simultaneous inline summaries');
    await delay(Math.max(0, Math.max(...first.map(report => Date.parse(report.createdAt))) + 2100 - Date.now()));
    await fixture.releaseProgressStage(children[0].currentRunId, 'report-2');
    const interleaved = await poll(() => reports(children), values => values.length === 4, recoveryMs, 'interleaved report');
    const second = interleaved.find(report => report.sequence === 2)!;
    await poll(() => updates(concurrent), values => values.some(item => item.text?.includes(second.message)), recoveryMs, 'interleaved inline summary');
    await Promise.all(children.slice(1).map(worker => fixture.releaseProgressStage(worker.currentRunId, 'report-2')));
    const all = await poll(() => reports(children), values => values.length === 6, recoveryMs, 'six attributed reports');
    await poll(() => updates(concurrent), values => all.every(report => values.some(item => item.text?.includes(report.message))), recoveryMs, 'all inline summaries');
    assertDeploymentReports(children, concurrent, all, await updates(concurrent));
    let replacement: Replacement | undefined;
    if (options.replaceDuringProgress) {
      const childId = children[0].currentRunId;
      const ownerPath = join(fixture.diagnosticsDirectory, `progress-owner-${childId}.json`);
      const owner = (await poll(() => readOwner(ownerPath), value => !!value, recoveryMs, 'current provider owner'))!;
      assert.equal(fixture.workerProcesses().find(worker => worker.identity === owner.workerId)?.pid, owner.pid);
      await fixture.replaceWorker(owner.workerId);
      const recovered = (await poll(() => readOwner(ownerPath), value => !!value && value.pid !== owner.pid,
        recoveryMs, 'child provider continuation after whole-worker replacement'))!;
      const replacementProcess = fixture.workerProcesses().find(worker => worker.identity === owner.workerId);
      assert(replacementProcess?.alive && replacementProcess.pid !== owner.pid);
      assert(fixture.workerProcesses().some(worker => worker.alive && worker.identity === recovered.workerId && worker.pid === recovered.pid));
      replacement = { workerId: owner.workerId, priorPid: owner.pid, replacementPid: replacementProcess.pid!,
        recoveredWorkerId: recovered.workerId, recoveredPid: recovered.pid };
      assert.deepEqual((await reports(children)).map(report => report.id).sort(), all.map(report => report.id).sort(), 'Worker replacement cannot append duplicate reports');
      assertDeploymentReports(children, concurrent, all, await updates(concurrent));
    }
    for (const child of children) assert.equal((await client.request(`/runs/${child.currentRunId}`)).value.status, 'running');
    await fixture.releaseProgressChild(children[0].currentRunId);
    await poll(async () => (await client.request(`/runs/${children[0].currentRunId}`)).value.status, status => status === 'completed', recoveryMs, 'first child completion');
    assert.equal((await client.request(`/runs/${concurrent}`)).value.status, 'running', 'One completed child cannot finish its parent');
    await Promise.all(children.slice(1).map(worker => fixture.releaseProgressChild(worker.currentRunId)));
    await settle(concurrent);
    for (const child of children) assert.equal(((await client.request(`/subagents/${child.id}/runs`)).value.runs as Row[]).length, 1);
    const saved = (await client.request(`/runs/${concurrent}/result`)).value;
    const content = (saved.message as { content: Item[] }).content;
    assertDeploymentReports(children, concurrent, all, content.filter(isUpdate));
    assert(finalText(saved).includes('All concurrent tasks finished'));
    const events = await client.events(concurrent);
    const replay = reportEvents(events);
    assert.deepEqual(replay.map(report => report.id).sort(), all.map(report => report.id).sort());
    assert.deepEqual(reportEvents(await client.events(concurrent)), replay, 'Canonical report replay must remain stable');

    const cancelled = await start(await conversation('subagent-fixture/progress-concurrent'), 'subagent-fixture/progress-concurrent');
    const stopping = await workers(cancelled, 3);
    await fixture.waitForProgressStage(cancelled, 'parent-wait');
    await Promise.all(stopping.map(worker => fixture.releaseProgressStage(worker.currentRunId, 'report-1')));
    const beforeCancel = await poll(() => reports(stopping), values => values.length === 3, recoveryMs, 'reports before cancellation');
    await fixture.releaseProgressStage(cancelled, 'parent-wait');
    await poll(() => updates(cancelled), values => beforeCancel.every(report => values.some(item => item.text?.includes(report.message))), recoveryMs, 'updates before cancellation');
    assert.equal((await client.request(`/runs/${cancelled}/cancel`, {})).status, 200);
    await settle(cancelled, 'cancelled');
    for (const child of stopping) {
      await poll(async () => (await client.request(`/runs/${child.currentRunId}`)).value.status, status => status === 'cancelled', recoveryMs, 'cancelled child');
      const current = (await client.request(`/subagents/${child.id}`)).value;
      assert.equal(current.state, 'open', 'Cancellation retains the worker');
      assert(!current.currentRunId);
      const rejected = await client.request(`/subagents/${child.id}/runs`, { parentRunId: cancelled, content: [{ type: 'text', text: 'Must not be admitted after cancellation' }] }, { 'Idempotency-Key': randomUUID() });
      assert.equal(rejected.status, 409);
      const rejectedCode = rejected.value.code ?? (rejected.value.error as Row | undefined)?.code;
      assert(['parent_run_closed', 'subagent_parent_closed'].includes(String(rejectedCode)), 'Require definite closed-parent rejection');
      assert.equal(((await client.request(`/subagents/${child.id}/runs`)).value.runs as Row[]).length, 1);
    }
    outcome = { reusedWorkers: 1, concurrentReports: 6, cancelledChildren: 3, cancellationReports: 3, childRuns: 8, replacement };
  } catch (error) {
    console.error('Deployment progress scenario failure:', JSON.stringify(subagentFailureLocations(error)));
    failure = error;
  } finally {
    // Release only this helper's owned stage files, including failures before cancellation settles.
    const cleanup = await Promise.allSettled([...releases].flatMap(id => [fixture.releaseProgressChild(id), fixture.releaseProgressStage(id, 'report-1'), fixture.releaseProgressStage(id, 'report-2')])
      .concat([...parents].map(id => fixture.releaseProgressStage(id, 'parent-wait'))));
    cleanupErrors = cleanup.filter(result => result.status === 'rejected').map(result => result.reason as unknown);
  }
  if (failure || cleanupErrors.length) throw new AggregateError([...(failure ? [failure] : []), ...cleanupErrors], 'Deployment progress qualification or owned cleanup failed');
  assert(outcome);
  return outcome;
}

export function assertDeploymentReports(children: Worker[], parent: string, reports: DeploymentReport[], items: Item[]) {
  assert.equal(new Set(reports.map(report => report.id)).size, reports.length);
  const combined = items.map(item => item.text ?? '').join('\n');
  for (const child of children) {
    const label = ['Atlas', 'Boreal', 'Cedar'].find(name => child.task.startsWith(`Attribution task ${name}:`));
    assert(label);
    const owned = reports.filter(report => report.subagentId === child.id);
    assert.deepEqual(owned.map(report => report.sequence).sort((left, right) => left - right), [1, 2]);
    for (const report of owned) {
      assert.equal(report.parentRunId, parent);
      assert.equal(report.childRunId, child.currentRunId);
      assert(report.message.startsWith(`${label} milestone ${report.sequence}:`));
      assert(combined.includes(`Progress from ${label}: ${report.message}`));
      assert.equal(combined.split(report.message).length - 1, 1, 'Summaries must not duplicate reports');
    }
  }
}

/** All authenticated reporting cohorts must be active together before their first reports are released. */
export function deploymentProgressBarrier(parties: number, timeoutMs: number) {
  let arrivals = 0;
  let release!: () => void;
  let reject!: (error: Error) => void;
  const waiting = new Promise<void>((resolve, fail) => { release = resolve; reject = fail; });
  const timer = setTimeout(() => reject(new Error('Concurrent authenticated progress cohorts did not all become ready')), timeoutMs);
  // The first cohort can fail before reaching the shared gate.
  void waiting.catch(() => {});
  return {
    arrive: async () => { if (++arrivals === parties) { clearTimeout(timer); release(); } await waiting; },
    dispose: () => { clearTimeout(timer); reject(new Error('Concurrent progress phase disposed')); },
  };
}

function isUpdate(item: Item) { return item.type === 'intermediate_text' && item.contentItemId?.startsWith('subagent_update_') === true; }
function finalText(result: Row) { return (result.message as { content: Item[] }).content.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n'); }
function reportEvents(text: string): DeploymentReport[] {
  return text.split(/\r?\n\r?\n/).flatMap(block => {
    if (!block.includes('event: subagent.progress')) return [];
    const data = block.split(/\r?\n/).find(line => line.startsWith('data: '));
    assert(data);
    const payload = JSON.parse(data.slice(6)) as { subagentId: string; report: DeploymentReport };
    assert.equal(payload.subagentId, payload.report.subagentId);
    return [payload.report];
  });
}
async function poll<T>(read: () => Promise<T>, ready: (value: T) => boolean, timeout: number, label: string): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (ready(value)) return value;
    await delay(500);
  }
  throw new Error(`Deployment progress timed out waiting for ${label}`);
}
async function readOwner(path: string): Promise<{ workerId: string; pid: number } | undefined> {
  try { return JSON.parse(await readFile(path, 'utf8')) as { workerId: string; pid: number }; }
  catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}
