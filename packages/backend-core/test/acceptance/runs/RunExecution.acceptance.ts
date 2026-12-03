import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { loginSubagentDeploymentClient } from '../deployment/SubagentDeploymentClient.ts';
import { openLongevitySqlite } from '../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';
import { RUN_QUALIFICATION_MODEL } from './RunQualificationProvider.ts';

type Row = Record<string, unknown>;
type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
const execute = promisify(execFile);
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const enabled = process.env.GAIA_RUN_UNIFIED_EXECUTION_QUALIFICATION === 'true';

(enabled ? describe : describe.skip)('Checkpointed Run API qualification (isolated scripted SQLite)', function() {
  this.timeout(900000);
  let fixture: Fixture;
  const tracked = new Set<string>();
  const evidence: Row = {
    qualification: 'bounded-controlled-api',
    result: 'not-started',
    elapsedQualification: 'No thirty-minute or one-hour endurance claim',
    scenarios: []
  };
  const foreign = {
    id: randomUUID(),
    email: `unified-foreign-${randomUUID()}@example.test`,
    password: `Fixture-${randomUUID()}!`
  };
  let failed = false;

  before(async () => {
    const expected = process.env.GAIA_UNIFIED_FROZEN_HEAD;

    assert(expected && /^[a-f0-9]{40}$/.test(expected), 'Select the built frozen candidate explicitly');
    assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), expected);
    assert.equal((await execute('git', ['status', '--porcelain'], { cwd: root, windowsHide: true })).stdout.trim(), '', 'Qualification requires a clean frozen candidate');
    fixture = await startSubagentBackendFixture({
      profile: 'standalone',
      executionQualification: true,
      additionalUsers: [foreign],
      startupTimeoutMs: 300000
    });
    Object.assign(evidence, {
      candidateHead: expected,
      directory: fixture.diagnosticsDirectory,
      base: fixture.base,
      originalPid: fixture.apiProcessId,
      result: 'running',
      startedAt: new Date().toISOString()
    });
    console.info('Run qualification started:', JSON.stringify({ directory: fixture.diagnosticsDirectory, pid: fixture.apiProcessId, candidateHead: expected }));
    await save();
  });
  afterEach(async function() {
    if (this.currentTest?.state === 'failed') failed = true;

    (evidence.scenarios as unknown[]).push({ name: this.currentTest?.title, state: this.currentTest?.state });

    if (fixture) await save();
  });
  after(async () => {
    if (!fixture) return;

    try {
      for (const id of tracked) {
        try {
          const run = await request(`/runs/${id}`);

          if (!['completed', 'cancelled', 'failed'].includes(String(run.status))) await fixture.request(`/runs/${id}/cancel`, {});
        } catch (error) {
          evidence.cleanupFailure = error instanceof Error ? error.message : String(error);
        }
      }

      Object.assign(evidence, {
        result: failed ? 'failed' : 'passed',
        finishedAt: new Date().toISOString(),
        finalPid: fixture.apiProcessId,
        diagnostics: fixture.diagnostics()
      });
      await save();
    } finally {
      await fixture.close({ preserveDirectory: true });
    }
  });

  it('runs a short ordinary task without execution flags through the persisted default path', async () => {
    const id = await start('short', 0, false);

    assert.equal((await terminal(id)).status, 'completed');
    const execution = await request(`/runs/${id}/execution`);
    const settings = execution.settings as Row;

    assert.equal(settings.version, 1);
    assert.equal(settings.durable, true);
    assert.equal(settings.maxToolCallRounds, null);
    assert.equal(settings.deadlineAt, undefined);
    assert(Number((execution.sharedBudget as Row).modelRequestCount) >= 1, 'Ordinary tasks require actual usage accounting too');
    assert(sqlite('SELECT name FROM knex_migrations').some(row => String(row.name).includes('20261025000100_add_subagent_usage_ledger')));
  });

  it('crosses former model-call and tool-round limits using default admission and actual durable checkpoints', async () => {
    const id = await start('rounds', 110);

    assert.equal((await terminal(id)).status, 'completed');
    const execution = await request(`/runs/${id}/execution`);

    assert(Number(execution.consumedToolRounds) >= 110);
    const budget = execution.sharedBudget as Row;

    assert(Number(budget.modelRequestCount) >= 111);
    assert(Number(budget.reservedInputTokens) >= 2220);
    assert.equal((budget.limits as Row).maxRequests, null);
    const reservations = sqlite(`SELECT * FROM subagent_usage_reservations WHERE "runId" = '${id}'`);

    assert(reservations.length >= 111);
    assert(reservations.every(row => row.actualUsage != null), 'Every completed scripted physical request reports usage');
  });

  it('crosses 100 assignments and delivers every result through bounded API history pages', async () => {
    const id = await start('assignments', 106);
    // Default FIFO dispatch uses about two seconds per assignment; retain a finite
    // harness bound without changing production scheduling or task lifetime.
    assert.equal((await terminal(id, 300000)).status, 'completed');
    const workers = (await request(`/runs/${id}/subagents`)).subagents as Row[];

    assert.equal(workers.length, 1);
    const first = await request(`/subagents/${workers[0].id}/runs?limit=100`);

    assert.equal((first.runs as Row[]).length, 100);
    assert.equal(typeof first.nextCursor, 'string');
    const second = await request(`/subagents/${workers[0].id}/runs?limit=100&cursor=${encodeURIComponent(String(first.nextCursor))}`);

    assert.equal((second.runs as Row[]).length, 6);
    const children = [...first.runs as Row[], ...second.runs as Row[]];

    assert.equal(new Set(children.map(run => run.id)).size, 106);
    assert(children.every(run => run.parentRunId === id && run.status === 'completed'));
    assert.equal(sqlite(`SELECT * FROM subagent_observations WHERE "parentRunId" = '${id}'`).length, 106);
  });

  it('recovers the same parent and child after replacing their exact isolated backend process', async () => {
    const id = await start('restart', 1);
    const worker = await waitWorker(id);
    const child = String(worker.currentRunId ?? worker.latestRunId);

    await poll(async () => boundaries(child), values => values.length > 0);
    const priorPid = fixture.apiProcessId;

    assert(priorPid);
    await fixture.restart();
    assert.notEqual(fixture.apiProcessId, priorPid);
    await poll(async () => boundaries(child), values => values.some(value => value.pid === fixture.apiProcessId));
    const recovered = (await request(`/runs/${id}/subagents`)).subagents as Row[];

    assert.equal(recovered[0].id, worker.id);
    assert.equal(recovered[0].currentRunId ?? recovered[0].latestRunId, child);
    await writeFile(join(fixture.diagnosticsDirectory, `unified-release-${child}`), 'released', { flag: 'wx' });
    assert.equal((await terminal(child)).status, 'completed');
    assert.equal((await terminal(id)).status, 'completed');
    assert.equal(sqlite(`SELECT * FROM subagent_admissions WHERE "parentRunId" = '${id}'`).length, 1);
    evidence.restart = { parent: id, child, worker: worker.id, priorPid, replacementPid: fixture.apiProcessId };
  });

  it('preserves exact child approval binding across restart and resumes after owner approval', async () => {
    const id = await start('approval', 1, true, undefined, [{ name: 'approval_required_calculator' }]);
    const worker = await waitWorker(id);
    const child = String(worker.currentRunId ?? worker.latestRunId);

    await poll(() => request(`/runs/${child}`), value => value.statusDetail === 'waiting_for_approval');
    const recovery = await request(`/runs/${child}/recovery`);
    const approvalId = String((recovery.pendingApproval as Row).approvalRequestId);

    await fixture.restart();
    assert.equal((await fixture.request(`/runs/${id}/approvals/${approvalId}/approve`, {})).status, 400);
    assert.equal((await fixture.request(`/runs/${child}/approvals/${approvalId}/approve`, {})).status, 202);
    assert.equal((await terminal(child)).status, 'completed');
    assert.equal((await terminal(id)).status, 'completed');
  });

  it('pauses at a finite shared request budget and owner-extends then resumes the same persisted Run', async () => {
    const id = await start('rounds', 8, true, { budget: { maxRequests: 2 } });
    const paused = await poll(() => request(`/runs/${id}`), value => value.statusDetail === 'waiting_for_budget');
    const status = await request(`/runs/${id}/execution`);
    const budget = status.sharedBudget as Row;

    assert.equal(Number(budget.modelRequestCount), 2);
    const other = await loginSubagentDeploymentClient(fixture.base, foreign);
    const extension = {
      expectedRevision: budget.revision,
      idempotencyKey: `qualification-${id}`,
      limits: { maxRequests: 20 }
    };

    assert.equal((await other.request(`/runs/${id}/budget/extend`, extension)).status, 404);
    assert.equal((await fixture.request(`/runs/${id}/resume`, {})).status, 409);
    const changed = await request(`/runs/${id}/budget/extend`, extension);

    assert.equal((await request(`/runs/${id}/budget/extend`, extension)).revision, changed.revision);
    assert.equal((await fixture.request(`/runs/${id}/budget/extend`, { ...extension, idempotencyKey: 'stale-revision' })).status, 409);
    await fixture.restart();
    assert.equal((await request(`/runs/${id}`)).statusDetail, 'waiting_for_budget', 'Restart must not replenish or resume the budget');
    assert.equal((await fixture.request(`/runs/${id}/resume`, {})).status, 202);
    const completed = await terminal(id);

    assert.equal(completed.id, id);
    assert.equal(completed.triggerMessageId, paused.triggerMessageId);
    assert.equal(completed.status, 'completed');
    assert(Number((await request(`/runs/${id}/execution`)).consumedToolRounds) >= 8);
  });

  it('extends an assignment budget and replays only the exact pre-admission checkpoint call', async () => {
    const id = await start('assignments', 2, true, { budget: { maxAdmissions: 1 } });

    await poll(() => request(`/runs/${id}`), value => value.statusDetail === 'waiting_for_budget');
    const worker = await waitWorker(id);
    const before = (await request(`/subagents/${worker.id}/runs`)).runs as Row[];

    assert.equal(before.length, 1, 'Rejected assignment transaction must not create a second Run');
    const checkpoints = sqlite(`SELECT * FROM run_approval_checkpoints WHERE "runId" = '${id}'`);
    const exact = checkpoints.find(row => JSON.stringify(row.toolCalls).includes(`${id}:unified:1`));

    assert(exact, 'The rejected assignment must retain its original provider call identity');
    const calls = typeof exact.toolCalls === 'string' ? JSON.parse(exact.toolCalls) as Row[] : exact.toolCalls as Row[];

    assert.equal(calls.find(call => call.providerCallId === `${id}:unified:1`)?.executionStatus, 'pending');
    const execution = await request(`/runs/${id}/execution`);
    const budget = execution.sharedBudget as Row;

    assert.equal(budget.admissionCount, 1);
    await request(`/runs/${id}/budget/extend`, {
      expectedRevision: budget.revision,
      idempotencyKey: `assignment-${id}`,
      limits: { maxAdmissions: 2 }
    });
    await fixture.restart();
    assert.equal((await fixture.request(`/runs/${id}/resume`, {})).status, 202);
    assert.equal((await terminal(id)).status, 'completed');
    const after = (await request(`/subagents/${worker.id}/runs`)).runs as Row[];

    assert.equal(after.length, 2);
    assert(after.every(run => run.status === 'completed'));
    assert.equal(after[0].id, before[0].id);
    const preserved = sqlite(`SELECT * FROM run_approval_checkpoints WHERE "id" = '${exact.id}'`)[0];
    const finalCalls = typeof preserved.toolCalls === 'string' ? JSON.parse(preserved.toolCalls) as Row[] : preserved.toolCalls as Row[];

    assert.equal(finalCalls.filter(call => call.providerCallId === `${id}:unified:1`).length, 1);
    assert.equal(finalCalls.find(call => call.providerCallId === `${id}:unified:1`)?.executionStatus, 'succeeded');
    assert.equal((await request(`/runs/${id}/execution`)).sharedBudget && ((await request(`/runs/${id}/execution`)).sharedBudget as Row).admissionCount, 2);
  });

  it('cancels the parent and held child without reviving either after restart', async () => {
    const id = await start('cancel', 1);
    const worker = await waitWorker(id);
    const child = String(worker.currentRunId ?? worker.latestRunId);

    await poll(async () => boundaries(child), values => values.length > 0);
    assert.equal((await fixture.request(`/runs/${id}/cancel`, {})).status, 200);
    assert.equal((await terminal(id)).status, 'cancelled');
    assert.equal((await terminal(child)).status, 'cancelled');
    await fixture.restart();
    assert.equal((await request(`/runs/${id}`)).status, 'cancelled');
    assert.equal((await request(`/runs/${child}`)).status, 'cancelled');
  });

  async function start(scenario: string, total: number, delegated = true, execution?: Row, tools: Array<{ name: string }> = []): Promise<string> {
    const conversation = await request('/conversations', {
      title: 'Disposable unified Run qualification',
      model: RUN_QUALIFICATION_MODEL,
      ...(delegated ? { delegation: { enabled: true } } : {})
    });
    const body = {
      conversationId: conversation.id,
      model: RUN_QUALIFICATION_MODEL,
      tools,
      providerStreamingEnabled: true,
      ...(execution ? { execution } : {}),
      content: [{ type: 'text', text: JSON.stringify({ scenario, total, round: 0, workerId: '', phase: 'work' }) }]
    };

    if (!execution) assert(!Object.hasOwn(body, 'execution'));

    const run = await request('/runs', body, 202);
    const id = String(run.runId);

    assert(/^[a-f0-9-]{36}$/.test(id));
    tracked.add(id);

    return id;
  }
  async function request(route: string, body?: unknown, expected = 200): Promise<Row> {
    const reply = await fixture.request(route, body);

    assert.equal(reply.status, expected, JSON.stringify({ route, status: reply.status, body: reply.value }));

    return reply.value;
  }
  async function terminal(id: string, durationMs = 180000): Promise<Row> {
    return poll(async () => {
      const run = await request(`/runs/${id}`);

      assert.notEqual(run.statusDetail, 'waiting_for_recovery', `Unexpected recovery pause: ${JSON.stringify(run)}`);

      return run;
    }, value => ['completed', 'failed', 'cancelled'].includes(String(value.status)), durationMs);
  }
  async function waitWorker(id: string): Promise<Row> {
    const page = await poll(() => request(`/runs/${id}/subagents`), value => (value.subagents as Row[]).some(worker => worker.currentRunId ?? worker.latestRunId));
    const worker = (page.subagents as Row[])[0];

    tracked.add(String(worker.currentRunId ?? worker.latestRunId));

    return worker;
  }
  async function boundaries(id: string): Promise<Row[]> {
    try {
      return (await readFile(join(fixture.diagnosticsDirectory, 'unified-provider-boundaries.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line) as Row).filter(row => row.runId === id);
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];

      throw error;
    }
  }
  function sqlite(sql: string): Row[] {
    const database = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

    try {
      return database.prepare(sql).all() as Row[];
    } finally {
      database.close();
    }
  }
  async function save() {
    await writeFile(join(fixture.diagnosticsDirectory, 'unified-execution-evidence.json'), JSON.stringify(evidence, null, 2));
  }
});

async function poll<T>(read: () => Promise<T>, ready: (value: T) => boolean, durationMs = 180000): Promise<T> {
  const deadline = Date.now() + durationMs;

  while (Date.now() < deadline) {
    const value = await read();

    if (ready(value)) return value;

    await delay(50);
  }

  throw new Error('Isolated unified Run qualification condition timed out');
}
