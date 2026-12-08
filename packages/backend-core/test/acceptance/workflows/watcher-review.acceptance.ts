import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import knex from 'knex';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { createReviewWatcher, watcherReviewMapping } from './GitHubWatcherFixture.ts';
import { fixtureFile, fixtureFinding, pullRef, receiptFile } from './GitHubReviewFixture.ts';
import { finishReviewFixture } from './TemporalFixtureClosure.ts';
import type { WorkflowExecution, WorkflowStep } from '../../../src/modules/workflows/domain/Workflow.js';

type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
async function api<T>(fixture: Fixture, path: string, body?: object): Promise<T> {
  const response = await fixture.request(path, body, body === undefined ? 'GET' : 'POST', {
    'Idempotency-Key': randomUUID(),
  });
  assert(
    response.status >= 200 && response.status < 300,
    path + ' ' + response.status + ' ' + JSON.stringify(response.value).slice(0, 450),
  );
  return response.value as T;
}
async function eventually<T>(fn: () => Promise<T | undefined>, description: string): Promise<T> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== undefined) return value;
    await pause(350);
  }
  assert.fail('Timeout waiting for ' + description);
}
async function version(f: Fixture) {
  const draft = JSON.parse(
    await readFile(
      new URL('../../../../../docs/static/examples/github-pull-request-review.workflow.json', import.meta.url),
      'utf8',
    ),
  );
  const { workflow } = await api<{ workflow: { id: string; revision: number; userId: string } }>(f, '/workflows', {
    name: 'Canonical review from two sources',
    draft,
  });
  const { version } = await api<{ version: { version: number; definition: unknown } }>(
    f,
    '/workflows/' + workflow.id + '/versions',
    { revision: workflow.revision },
  );
  assert.equal(version.version, 1);
  return workflow;
}
async function requireReview(f: Fixture, execution: WorkflowExecution, n: number) {
  const root = '/workflow-executions/' + execution.id;
  const step = await eventually(async () => {
    const { steps } = await api<{ steps: WorkflowStep[] }>(f, root + '/steps');
    const { execution: current } = await api<{ execution: WorkflowExecution }>(f, root);
    assert(
      !['failed', 'needs_attention', 'cancelled'].includes(current.status),
      JSON.stringify({ current, steps }).slice(-2500),
    );
    return steps.find((s) => s.nodeId === 'comment' && s.reference);
  }, 'real GitHub comment review for PR ' + n);
  const { steps } = await api<{ steps: WorkflowStep[] }>(f, root + '/steps');
  const review = steps.find((s) => s.nodeId === 'review')?.output as {
    runId: string;
    conversationId: string;
    messageId: string;
    data: unknown;
  };
  assert(review.runId && review.conversationId && review.messageId);
  assert.deepEqual(review.data, fixtureFinding);
  const run = await api<{ status: string; conversationId: string }>(f, '/runs/' + review.runId);
  assert.equal(run.status, 'completed');
  assert.equal(run.conversationId, review.conversationId);
  const operation = '/tool-operations/' + step.operationId + '/approval';
  const { approval } = await api<{
    approval: {
      requestHash: string;
      argumentsPreview: unknown;
      status: string;
      target?: { grantFingerprint?: string; accountId?: string };
    };
  }>(f, operation);
  assert.equal(approval.target?.accountId, '7');
  assert.match(approval.target?.grantFingerprint ?? '', /^[a-f0-9]{64}$/);
  assert.equal(approval.status, 'pending');
  const args =
    typeof approval.argumentsPreview === 'string' ? JSON.parse(approval.argumentsPreview) : approval.argumentsPreview;
  assert.deepEqual(args, { ...pullRef(n), path: fixtureFile, line: 8, side: 'RIGHT', body: fixtureFinding.body });
  const decision = { decision: 'approve', requestHash: approval.requestHash };
  await api(f, operation + '/decisions', decision);
  await api(f, operation + '/decisions', decision);
  const result = await eventually(async () => {
    const { execution: cur } = await api<{ execution: WorkflowExecution }>(f, root);
    assert(!['failed', 'cancelled', 'needs_attention'].includes(cur.status), cur.reason ?? cur.status);
    return cur.status === 'completed' ? cur : undefined;
  }, 'terminal receipt for PR ' + n);
  assert.deepEqual(result.output, {
    id: String(2000 + n),
    url: 'https://github.example.test/warehouse/inventory/pull/' + n + '#discussion_r' + (2000 + n),
    headSha: pullRef(n).headSha,
    repositoryId: '19',
    number: n,
  });
  return {
    execution: execution.id,
    run: review.runId,
    conversation: review.conversationId,
    message: review.messageId,
    comment: String(2000 + n),
  };
}
const enabled = process.env.GAIA_WORKFLOW_REVIEW_ACCEPTANCE === '1';
(enabled ? describe : describe.skip)('Published PR review from manual and settled Watcher admissions', function () {
  this.timeout(360_000);
  it('preserves observed identities, maps only qualifying additions, reviews exact evidence and emits one approved receipt per Run', async () => {
    const runtimeProfile = process.env.GAIA_WORKFLOW_REVIEW_PROFILE ?? 'native';
    assert(
      runtimeProfile === 'native' || runtimeProfile === 'temporal-self-hosted' || runtimeProfile === 'temporal-cloud',
    );
    const fixture = await startSubagentBackendFixture({
      workflowReviewQualification: true,
      workflowReviewProfile: runtimeProfile,
    });
    const dir = fixture.diagnosticsDirectory;
    const db = knex({
      client: 'better-sqlite3',
      connection: { filename: join(dir, 'candidate.sqlite') },
      useNullAsDefault: true,
    });
    let succeeded = false;
    try {
      const { functions } = await api<{ functions: { name: string }[] }>(fixture, '/workflow-capabilities');
      for (const name of ['get_pinned_pull_request_review', 'create_pinned_pull_request_review_comment']) {
        assert(
          functions.some((item) => item.name === name),
          'Missing registered GitHub fixture function ' + name + ' in ' + functions.map((item) => item.name).join(', '),
        );
      }
      const w = await version(fixture);
      const path = '/workflows/' + w.id;
      const list = async () =>
        (await api<{ executions: WorkflowExecution[] }>(fixture, path + '/executions')).executions;
      const { execution: manual } = await api<{ execution: WorkflowExecution }>(fixture, path + '/executions', {
        version: 1,
        input: pullRef(10),
        runtimeProfile,
      });
      const watcher = await createReviewWatcher(db, w.userId);
      const { binding } = await api<{ binding: { id: string } }>(fixture, path + '/bindings', {
        version: 1,
        runtimeProfile,
        source: { kind: 'watcher', id: watcher.id, mode: 'per-item' },
        mapping: watcherReviewMapping,
      });
      const baseline = { number: 11, title: 'Review stock' };
      await watcher.observe([baseline]);
      const rename = { ...baseline, title: 'Edited title' };
      await watcher.observe([rename]);
      assert.equal((await db('watcher_match_facts').where({ watcherId: watcher.id })).length, 0);
      assert.deepEqual(
        (await list()).map((e) => e.id),
        [manual.id],
      );
      const changes = [
        rename,
        { number: 12, title: 'Review stock' },
        { number: 13, title: 'Unrelated' },
        { number: 14, title: 'Review stock' },
      ];
      await watcher.observe(changes);
      const facts = await db('watcher_match_facts').where({ watcherId: watcher.id });
      assert.equal(facts.length, 1);
      assert.deepEqual(
        JSON.parse(facts[0].payloadJson).items.map((item: { reviewTarget: unknown }) => item.reviewTarget),
        [pullRef(12), pullRef(14)],
      );
      const admitted = await eventually(async () => {
        const all = await list();
        return all.length === 3 ? all : undefined;
      }, 'two distinct settled Watcher admissions');
      const exact = await api<{ check: { id: string; watcherId: string } }>(
        fixture,
        '/watchers/' + watcher.id + '/checks/' + facts[0].checkId,
      );
      assert.equal(exact.check.id, facts[0].checkId);
      assert.equal(exact.check.watcherId, watcher.id);
      const absent = await fixture.request('/watchers/' + watcher.id + '/checks/' + randomUUID(), undefined, 'GET');
      assert.equal(absent.status, 404);
      const malformed = await fixture.request('/watchers/' + watcher.id + '/checks/missing');
      assert.equal(malformed.status, 404);

      const children = admitted.filter((e) => e.id !== manual.id);
      assert.deepEqual(
        children.map((e) => (e.input as { number: number }).number).sort((a, b) => a - b),
        [12, 14],
      );
      assert.equal(new Set(children.map((e) => e.binding?.eventId)).size, 2);
      for (const ex of children) {
        assert.equal(ex.workflowId, w.id);
        assert.equal(ex.version, 1);
        assert.equal(ex.binding?.id, binding.id);
        assert.equal(ex.binding?.watcherCheckId, facts[0].checkId);
        assert.deepEqual(ex.input, pullRef((ex.input as { number: number }).number));
      }
      await watcher.observe(changes);
      await db('workflow_bindings')
        .where({ id: binding.id })
        .update({ cursor: 0, readyAt: new Date(0).toISOString() });
      await eventually(
        async () =>
          Number((await db('workflow_bindings').where({ id: binding.id }).first('cursor')).cursor) === 1
            ? true
            : undefined,
        'redelivery',
      );
      const sortedExecutionIds = (executions: { id: string }[]) =>
        executions.map(({ id }) => id).sort((a, b) => a.localeCompare(b));
      assert.deepEqual(sortedExecutionIds(await list()), sortedExecutionIds(admitted));
      assert.equal((await db('watcher_match_facts').where({ watcherId: watcher.id })).length, 1);
      await assert.rejects(readFile(join(dir, receiptFile)), { code: 'ENOENT' });
      const traces = [];
      for (const ex of admitted) traces.push(await requireReview(fixture, ex, (ex.input as { number: number }).number));
      const posted = (await readFile(join(dir, receiptFile), 'utf8'))
        .trim()
        .split('\n')
        .map((row) => JSON.parse(row));
      assert.deepEqual(
        posted.map((row) => row.number).sort((a, b) => a - b),
        [10, 12, 14],
      );
      assert.equal(new Set(traces.map((t) => t.run)).size, 3);
      console.log('Canonical review receipts', { workflow: w.id, watcher: watcher.id, version: 1, traces });
      succeeded = true;
    } finally {
      try {
        if (runtimeProfile !== 'native') {
          const prefix = runtimeProfile === 'temporal-cloud' ? 'WORKFLOWS_TEMPORAL_CLOUD_' : 'WORKFLOWS_TEMPORAL_';
          const value = (key: string) => process.env[prefix + key];
          await finishReviewFixture(
            db,
            {
              id: runtimeProfile,
              address: value('ADDRESS')!,
              namespace: value('NAMESPACE')!,
              taskQueue: fixture.workflowReviewTaskQueue!,
              tls: value('TLS') === 'true' || runtimeProfile === 'temporal-cloud',
              apiKey: value('API_KEY'),
              certificateFile: value('CERT_FILE'),
              privateKeyFile: value('KEY_FILE'),
            },
            succeeded,
          );
        }
      } finally {
        await db.destroy();
        await fixture.close();
      }
    }
  });
});
