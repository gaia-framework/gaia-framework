import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { openLongevitySqlite } from '../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';
import { RUN_QUALIFICATION_MODEL } from './RunQualificationProvider.ts';
import { RUN_ENDURANCE_DURATION_MS, RUN_QUALIFICATION_MAX_HOLD_MS } from './RunEndurancePolicy.ts';
import { loginSubagentDeploymentClient, type SubagentDeploymentClient } from '../deployment/SubagentDeploymentClient.ts';

const enabled = process.env.GAIA_RUN_UNIFIED_ENDURANCE_QUALIFICATION === 'true';
const execute = promisify(execFile);
type Row = Record<string, unknown>;

(enabled ? describe : describe.skip)('Run parent and child actual 31-minute endurance (isolated scripted SQLite)', function() {
  this.timeout(45 * 60 * 1000);
  it('keeps the same default parent and held child active beyond thirty minutes across process replacement, then aggregates the released result', async () => {
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const expected = process.env.GAIA_UNIFIED_FROZEN_HEAD;

    assert(expected && /^[a-f0-9]{40}$/.test(expected), 'An explicit frozen source is required');
    assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), expected);
    assert.equal((await execute('git', ['status', '--porcelain'], { cwd: root, windowsHide: true })).stdout.trim(), '');
    const fixture = await startSubagentBackendFixture({
      profile: 'standalone',
      executionQualification: true,
      qualificationHoldMs: RUN_QUALIFICATION_MAX_HOLD_MS,
      preserveFailureArtifacts: true,
      startupTimeoutMs: 300000
    });
    const evidence: Row = {
      candidateHead: expected,
      qualification: 'actual-31-minute-parent-and-child',
      result: 'running',
      fixtureDirectory: fixture.diagnosticsDirectory,
      paidProviderCalls: 0,
      simulatedTime: false,
      minimumAdmissionElapsedMs: RUN_ENDURANCE_DURATION_MS,
      fixtureHoldTimeoutMs: RUN_QUALIFICATION_MAX_HOLD_MS,
      startedAt: new Date().toISOString()
    };
    let parentId: string | undefined;
    let childId: string | undefined;
    let workerId: string | undefined;
    let browser: SubagentDeploymentClient | undefined;
    let session: Row | undefined;
    let sessionIds: string[] = [];
    const observations: Row[] = [];

    try {
      const originalSessions = authenticationSessions();

      assert.equal(originalSessions.length, 1, 'The disposable fixture has exactly one initial owner session');
      browser = await loginSubagentDeploymentClient(fixture.base, { id: String(originalSessions[0].userId), ...fixture.credentials });
      const sessions = authenticationSessions();
      const added = sessions.filter(value => !originalSessions.some(original => original.id === value.id));

      assert.equal(added.length, 1, 'Endurance opens one normal owner browser session before admission');
      session = added[0];
      assert.equal(session.userId, originalSessions[0].userId);
      sessionIds = sessions.map(value => String(value.id)).sort();
      assertAuthentication();
      const conversation = await request('/conversations', {
        title: 'Isolated actual unified task endurance',
        model: RUN_QUALIFICATION_MODEL,
        delegation: { enabled: true }
      });
      const body = {
        conversationId: conversation.id,
        model: RUN_QUALIFICATION_MODEL,
        tools: [],
        providerStreamingEnabled: true,
        content: [{
          type: 'text',
          text: JSON.stringify({ scenario: 'endurance', total: 1, round: 0, workerId: '', phase: 'work' })
        }]
      };

      assert(!Object.hasOwn(body, 'execution'), 'Admission must use the ordinary default task path');
      const admitted = await request('/runs', body, 202);
      const admissionMonotonic = performance.now();

      parentId = String(admitted.runId);
      const workers = await poll(async () => (await request(`/runs/${parentId}/subagents`)).subagents as Row[],
        values => values.length === 1 && !!values[0].currentRunId);

      workerId = String(workers[0].id);
      childId = String(workers[0].currentRunId);
      await poll(boundaries, values => values.some(value => value.runId === childId));
      const heldMonotonic = performance.now();
      const initial = await assertHolding();
      const parentCreatedAt = initial.parent.createdAt, childCreatedAt = initial.child.createdAt;
      const historical = canonicalRows(String(initial.parent.conversationId), String(initial.child.conversationId));

      assert(historical.length >= 2, 'Both canonical accepted task inputs must exist before replacement');
      const originalMessages = new Map(historical.map(row => [String(row.id), digest(row)]));

      Object.assign(evidence, {
        parentId,
        childId,
        workerId,
        parentCreatedAt,
        childCreatedAt,
        originalPid: fixture.apiProcessId,
        acceptedAt: new Date().toISOString(),
        originalMessageCount: originalMessages.size
      });
      await save();
      const finishAt = Math.max(admissionMonotonic + RUN_ENDURANCE_DURATION_MS, heldMonotonic + 30 * 60 * 1000 + 1000);
      let replaced = false;

      while (performance.now() < finishAt) {
        const current = await assertHolding();

        assert.equal(current.parent.createdAt, parentCreatedAt);
        assert.equal(current.child.createdAt, childCreatedAt);
        assertOriginalMessages();
        const elapsedMs = performance.now() - admissionMonotonic;

        observations.push({
          at: new Date().toISOString(),
          admissionElapsedMs: elapsedMs,
          pid: fixture.apiProcessId,
          parentStatus: current.parent.status,
          parentStatusDetail: current.parent.statusDetail,
          childStatus: current.child.status
        });

        if (!replaced && elapsedMs >= RUN_ENDURANCE_DURATION_MS / 2) {
          evidence.beforeReplacement = { elapsedMs, pid: fixture.apiProcessId };
          await save();
          const originalPid = fixture.apiProcessId;

          await fixture.restart();
          assert.notEqual(fixture.apiProcessId, originalPid);
          await poll(boundaries, values => values.some(value => value.runId === childId && value.pid === fixture.apiProcessId));
          evidence.afterReplacement = { elapsedMs: performance.now() - admissionMonotonic, pid: fixture.apiProcessId };
          replaced = true;
        }

        await save();
        console.info('Run endurance observation:', JSON.stringify(observations.at(-1)));
        await delay(Math.min(30000, Math.max(1, finishAt - performance.now())));
      }

      assert(replaced, 'The real process replacement must occur while both task identities remain unfinished');
      await assertHolding();
      const heldElapsedMs = performance.now() - heldMonotonic;
      const admissionElapsedMs = performance.now() - admissionMonotonic;

      assert(admissionElapsedMs >= RUN_ENDURANCE_DURATION_MS && heldElapsedMs > 30 * 60 * 1000);
      Object.assign(evidence, { beforeRelease: { admissionElapsedMs, heldElapsedMs, at: new Date().toISOString() } });
      await save();
      await writeFile(join(fixture.diagnosticsDirectory, `unified-release-${childId}`), 'released after actual elapsed qualification', { flag: 'wx' });
      const child = await poll(() => request(`/runs/${childId}`), terminal);
      const parent = await poll(() => request(`/runs/${parentId}`), terminal);

      assert.equal(child.status, 'completed');
      assert.equal(parent.status, 'completed');
      assert.equal(parent.createdAt, parentCreatedAt);
      assert.equal(child.createdAt, childCreatedAt);
      const history = (await request(`/subagents/${workerId}/runs`)).runs as Row[];

      assert.equal(history.length, 1);
      assert.equal(history[0].id, childId);
      const result = await request(`/runs/${parentId}/result`);

      assert(JSON.stringify(result.message).includes('Run endurance aggregate'));
      assert(JSON.stringify(result.message).includes('Run qualification completed child-hold 0'), 'The parent must aggregate the released child canonical result');
      assertOriginalMessages();
      assertAuthentication();
      assert(browser.refreshCount() >= 2, 'Actual endurance must span at least two normal access-token renewals');
      Object.assign(evidence, {
        result: 'workloadPassed',
        finalParent: parent,
        finalChild: child,
        finalHistory: history,
        finalExecution: await request(`/runs/${parentId}/execution`),
        resultMessageId: (result.message as Row).id
      });

      function assertOriginalMessages() {
        const retained = new Map(canonicalRows(String(initial.parent.conversationId), String(initial.child.conversationId)).map(row => [String(row.id), digest(row)]));

        for (const [id, hash] of originalMessages)
          assert.equal(retained.get(id), hash, 'Every original canonical message remains byte-equivalent');
      }
    } catch (error) {
      evidence.result = 'failed';
      evidence.failure = error instanceof Error ? error.message : String(error);

      throw error;
    } finally {
      await finish();
    }

    async function finish() {
      try {
        try {
          for (const id of [parentId, childId].filter((value): value is string => !!value)) {
            const run = await request(`/runs/${id}`).catch(() => undefined);

            if (run && !terminal(run)) await request(`/runs/${id}/cancel`, {});
          }
        } finally {
          await fixture.close({ preserveDirectory: true });
        }

        if (evidence.result === 'workloadPassed') evidence.result = 'passed';
      } catch (error) {
        evidence.result = 'failed';
        evidence.teardownFailure = error instanceof Error ? error.message : String(error);

        throw error;
      } finally {
        evidence.finishedAt = new Date().toISOString();
        await save();
      }
    }
    async function request(route: string, body?: unknown, status = 200): Promise<Row> {
      assert(browser, 'The endurance owner browser session must exist before task requests');
      const reply = await browser.request(route, body);

      assert.equal(reply.status, status, JSON.stringify({ route, status: reply.status, response: reply.value }));

      return reply.value;
    }
    async function assertHolding() {
      const parent = await request(`/runs/${parentId}`), child = await request(`/runs/${childId}`);

      assertAuthentication();
      const workers = (await request(`/runs/${parentId}/subagents`)).subagents as Row[];

      assert.equal(workers.length, 1);
      assert.equal(workers[0].id, workerId);
      assert.equal(workers[0].currentRunId ?? workers[0].latestRunId, childId);

      for (const run of [parent, child]) {
        assert.equal(run.status, 'running', JSON.stringify(run));
        assert(!['waiting_for_budget', 'waiting_for_recovery', 'waiting_for_approval'].includes(String(run.statusDetail)), JSON.stringify(run));
        const execution = await request(`/runs/${run.id}/execution`), settings = execution.settings as Row;

        assert.equal(settings.version, 1);
        assert.equal(settings.maxDurationMs, null);
        assert.equal(settings.maxToolCallRounds, null);
        assert.equal(settings.deadlineAt, undefined);

        for (const field of ['maxRequests', 'maxAdmissions', 'maxReservedInputTokens', 'maxReservedOutputTokens', 'maxReservedCostMicroUnits', 'deadlineAt'])
          assert.equal((settings.budget as Row)[field], null, `The default task must have no finite ${field}`);
      }

      return { parent, child };
    }
    async function boundaries(): Promise<Row[]> {
      return (await readFile(join(fixture.diagnosticsDirectory, 'unified-provider-boundaries.jsonl'), 'utf8').catch(() => ''))
        .trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Row);
    }
    function canonicalRows(...ids: string[]): Row[] {
      assert(ids.every(id => /^[a-f0-9-]{36}$/.test(id)));
      const db = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

      try {
        return db.prepare(`SELECT * FROM messages WHERE "conversationId" IN (${ids.map(id => `'${id}'`).join(',')}) ORDER BY id`).all() as Row[];
      }
      finally {
        db.close();
      }
    }
    function authenticationSessions(): Row[] {
      const db = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

      try {
        return db.prepare('SELECT id, "userId", "clientId", "authSessionVersion", "createdAt", "absoluteExpiresAt", "lastRefreshedAt", "revokedAt" FROM auth_sessions ORDER BY id').all() as Row[];
      }
      finally {
        db.close();
      }
    }
    function assertAuthentication() {
      assert(browser && session);
      const sessions = authenticationSessions();

      assert.deepEqual(sessions.map(value => String(value.id)).sort(), sessionIds, 'Refresh must renew the existing session without logging in again');
      const current = sessions.find(value => value.id === session!.id);

      assert(current);

      for (const key of ['id', 'userId', 'clientId', 'authSessionVersion', 'createdAt', 'absoluteExpiresAt'])
        assert.equal(current[key], session[key], `Normal session renewal must preserve ${key}`);

      assert.equal(current.revokedAt, null);
      evidence.authentication = {
        sessionId: current.id,
        userId: current.userId,
        clientId: current.clientId,
        refreshCount: browser.refreshCount(),
        createdAt: current.createdAt,
        absoluteExpiresAt: current.absoluteExpiresAt,
        lastRefreshedAt: current.lastRefreshedAt
      };
    }
    async function save() {
      await writeFile(join(fixture.diagnosticsDirectory, 'unified-endurance-evidence.json'), JSON.stringify({ ...evidence, observations }, null, 2));
    }
  });
});

function terminal(run: Row): boolean {
  return ['completed', 'failed', 'cancelled'].includes(String(run.status));
}
function digest(row: Row): string {
  return createHash('sha256').update(JSON.stringify(row)).digest('hex');
}
async function poll<T>(read: () => Promise<T>, ready: (value: T) => boolean): Promise<T> {
  const deadline = performance.now() + 180000;

  while (performance.now() < deadline) {
    const value = await read();

    if (ready(value)) return value;

    await delay(250);
  }

  throw new Error('Actual endurance transition did not reach its required state');
}
