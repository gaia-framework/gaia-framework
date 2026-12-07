import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { workflowModel, stockGraph, fixtureSKU } from './WorkflowAuthoringFixture.ts';

const enabled = process.env.GAIA_WORKFLOW_AGENT_ACCEPTANCE === '1';
type Fixture = Awaited<ReturnType<typeof startSubagentBackendFixture>>;
async function waitForRun(fixture: Fixture, id: string, expected: string) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const r = await fixture.request('/runs/' + id);
    assert.equal(r.status, 200);
    if (r.value.status === expected || r.value.statusDetail === expected) return;
    if (['completed', 'failed', 'cancelled'].includes(String(r.value.status))) {
      const trace = await fixture.readEvents(id);
      const failures = trace
        .split('\n')
        .filter((line) => /failed|error|unavailable/i.test(line))
        .slice(-5);
      assert.fail(
        'Run ended ' +
          String(r.value.status) +
          ' before ' +
          expected +
          ' ' +
          failures.join(' ').slice(-1800) +
          ' ' +
          fixture
            .diagnostics()
            .split('\n')
            .filter((line) => /error|failed|invalid|expected|unavailable/i.test(line))
            .slice(-8)
            .join(' ')
            .slice(-2600),
      );
    }
    await pause(200);
  }
  assert.fail('Run did not reach ' + expected);
}
async function startRun(fixture: Fixture, conversationId: string, text: string) {
  const r = await fixture.request('/runs', {
    conversationId,
    model: workflowModel,
    tools: [{ name: text.startsWith('Publish workflow ') ? 'publish_workflow' : 'create_workflow' }],
    providerStreamingEnabled: true,
    content: [{ type: 'text', text }],
  });
  assert.ok([200, 202].includes(r.status), JSON.stringify(r.value));
  return String(r.value.runId ?? r.value.id);
}
async function otherOwnerRequest(fixture: Fixture, email: string, password: string) {
  const origin = fixture.base;
  const base = new URL('/api/v1/', origin);
  const headers = { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web', origin };
  const login = await fetch(new URL('auth/login', base), {
    method: 'POST',
    headers,
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers
    .getSetCookie()
    .map((v) => v.split(';')[0])
    .join('; ');
  const { csrfToken } = (await login.json()) as { csrfToken: string };
  return (route: string, body?: unknown) =>
    fetch(new URL(route, base), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, cookie, 'x-gaia-csrf': csrfToken },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}
(enabled ? describe : describe.skip)('Workflow authorship through GAIA chat', function () {
  this.timeout(240_000);
  it('creates a private draft through the registered tool, requires owner publication and runs a registered inventory extension', async () => {
    const other = {
      id: randomUUID(),
      email: 'other-workflow@example.test',
      password: 'Qa-' + randomBytes(22).toString('hex'),
    };
    const fixture = await startSubagentBackendFixture({
      workflowAuthoringQualification: true,
      additionalUsers: [other],
    });
    try {
      const catalog = (await fixture.request('/workflow-capabilities')).value.functions as {
        name: string;
        outputSchema?: { properties?: Record<string, { type: string }> };
      }[];
      const inventory = catalog.find((entry) => entry.name === 'lookup_fixture_inventory');
      assert.equal(inventory?.outputSchema?.properties?.quantity.type, 'number');
      assert.ok(
        !catalog.some((entry) => ['create_workflow', 'publish_workflow'].includes(entry.name)),
        'Authoring tools cannot execute recursively as workflow activities',
      );
      const otherRequest = await otherOwnerRequest(fixture, other.email, other.password);
      const chat = await fixture.request('/conversations', { title: 'Warehouse workflow', model: workflowModel });
      assert.equal(chat.status, 200, JSON.stringify(chat.value));
      const conversation = String(chat.value.id);
      const draft = await startRun(
        fixture,
        conversation,
        'Create a workflow to look up stock for a SKU at the warehouse.',
      );
      await waitForRun(fixture, draft, 'completed');
      const draftEvents = await fixture.readEvents(draft);
      assert.ok(draftEvents.includes('create_workflow'));
      const listed = await fixture.request('/workflows');
      const [workflow] = listed.value.workflows as {
        id: string;
        revision: number;
        publishedVersion: number | null;
        draft: unknown;
      }[];
      assert.ok(workflow, 'expected a workflow created by the registered tool');
      assert.deepEqual(workflow.draft, stockGraph);
      assert.equal(workflow.publishedVersion, null);
      const root = '/workflows/' + workflow.id;
      assert.equal((await otherRequest(root.slice(1))).status, 404);
      const command = 'Publish workflow ' + workflow.id + ' at revision ' + workflow.revision + '.';
      const rejected = await startRun(fixture, conversation, command);
      const rejectedId = await pendingApproval(fixture, rejected);
      assert.equal(
        (await fixture.request('/runs/' + rejected + '/approvals/' + rejectedId + '/reject', {})).status,
        202,
      );
      await waitForRun(fixture, rejected, 'completed');
      assert.equal(((await fixture.request(root + '/versions')).value.versions as unknown[]).length, 0);
      const published = await startRun(fixture, conversation, command);
      const approval = await pendingApproval(fixture, published);
      const decision = '/runs/' + published + '/approvals/' + approval + '/approve';
      const denied = await otherRequest(decision.slice(1), {});
      assert.equal(denied.status, 400);
      assert.deepEqual(await denied.json(), { error: 'Run not found' });
      assert.equal(await pendingApproval(fixture, published), approval);
      assert.equal(((await fixture.request(root + '/versions')).value.versions as unknown[]).length, 0);
      assert.equal((await fixture.request(decision, {})).status, 202);
      await waitForRun(fixture, published, 'completed');
      const versions = (await fixture.request(root + '/versions')).value.versions as { version: number }[];
      assert.deepEqual(
        versions.map((v) => v.version),
        [1],
      );
      const start = await fixture.request(
        root + '/executions',
        { version: 1, runtimeProfile: 'native', input: { sku: fixtureSKU } },
        'POST',
        { 'Idempotency-Key': randomUUID() },
      );
      assert.ok([200, 201, 202].includes(start.status), JSON.stringify(start.value));
      const id = (start.value.execution as { id: string }).id;
      await verifyStock(fixture, id);
      console.log('Workflow authoring receipt', {
        conversation,
        draftRunId: draft,
        rejectedRunId: rejected,
        publishedRunId: published,
        workflowId: workflow.id,
        executionId: id,
      });
    } finally {
      await fixture.close();
    }
  });
});
async function pendingApproval(fixture: Fixture, id: string) {
  await waitForRun(fixture, id, 'waiting_for_approval');
  const recovery = (await fixture.request('/runs/' + id + '/recovery')).value;
  assert.ok(recovery.pendingApproval, 'missing durable publication approval');
  const pending = recovery.pendingApproval as { approvalRequestId: string };
  assert.equal(typeof pending.approvalRequestId, 'string');
  return pending.approvalRequestId;
}
async function verifyStock(fixture: Fixture, id: string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const r = await fixture.request('/workflow-executions/' + id);
    const ex = r.value.execution as { status: string; output: unknown; reason?: string };
    if (ex.status === 'completed') {
      assert.deepEqual(ex.output, { sku: fixtureSKU, warehouse: 'North', quantity: 17 });
      return;
    }
    assert(!['cancelled', 'needs_attention', 'failed'].includes(ex.status), JSON.stringify(ex));
    await pause(300);
  }
  assert.fail('Warehouse workflow did not finish');
}
