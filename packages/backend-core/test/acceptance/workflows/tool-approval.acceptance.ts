import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

const calculator = 'approval_required_calculator';
const args = { left: 24, right: 18, operation: 'add' };
const definition = {
  schemaVersion: 1,
  entry: 'calculate',
  nodes: [
    {
      id: 'calculate',
      kind: 'tool',
      function: { kind: 'registered', name: calculator },
      requireApproval: true,
      arguments: Object.fromEntries(Object.entries(args).map(([key, literal]) => [key, { literal }])),
    },
    { id: 'result', kind: 'output', value: { from: 'step', nodeId: 'calculate' } },
  ],
  edges: [{ id: 'done', from: 'calculate', outcome: 'success', to: 'result' }],
};

if (process.env.GAIA_WORKFLOW_TOOL_APPROVAL_ACCEPTANCE !== '1')
  throw new Error('Set GAIA_WORKFLOW_TOOL_APPROVAL_ACCEPTANCE=1 to run this opt-in fixture.');
const api = new URL(process.env.GAIA_WORKFLOW_TEST_API ?? 'http://localhost:3411/api/v1/');
assert(['127.0.0.1', 'localhost', '[::1]'].includes(api.hostname), 'Use a local QA API');
const origin = process.env.GAIA_WORKFLOW_TEST_ORIGIN ?? api.origin;
const email = process.env.GAIA_WORKFLOW_TEST_EMAIL,
  password = process.env.GAIA_WORKFLOW_TEST_PASSWORD;
assert(email && password, 'Set the disposable workflow test email and password');
const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-GAIA-Client': 'gaia-web', origin };
const login = await fetch(new URL('auth/login', api), {
  method: 'POST',
  headers,
  body: JSON.stringify({ email, password }),
  redirect: 'error',
});
assert.equal(login.status, 200);
headers.cookie = login.headers
  .getSetCookie()
  .map((v) => v.split(';')[0])
  .join('; ');
headers['X-GAIA-CSRF'] = ((await login.json()) as { csrfToken: string }).csrfToken;

interface Result {
  workflow?: { id: string; revision: number };
  execution?: { id: string; status: string; output: unknown; reason?: string };
  steps?: { operationId: string; reference?: string; nodeId: string }[];
  approval?: { id: string; requestHash: string; name: string; status: string; argumentsPreview: unknown };
  functions?: { name: string }[];
  runtimeProfiles?: { id: string }[];
}
async function request(path: string, body?: unknown, expectStatus?: number) {
  const response = await fetch(new URL(path, api), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...headers, 'Idempotency-Key': randomUUID() },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
    redirect: 'error',
  });
  if (expectStatus !== undefined) assert.equal(response.status, expectStatus, path);
  else assert.ok(response.ok, path + ' returned ' + response.status);
  return (await response.json()) as Result;
}
async function waitFor(path: string, expected: string) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const { execution } = await request(path);
    assert(execution);
    if (execution.status === expected) return execution;
    assert(
      !['failed', 'cancelled', 'completed', 'needs_attention'].includes(execution.status),
      JSON.stringify({ expected, status: execution.status, reason: execution.reason }),
    );
    await pause(300);
  }
  assert.fail('Expected ' + expected + ' for ' + path);
}
async function qualify(workflowId: string, profile: string, decision: 'approve' | 'reject') {
  const { execution } = await request('workflows/' + workflowId + '/executions', {
    version: 1,
    runtimeProfile: profile,
    input: {},
  });
  assert(execution);
  const path = 'workflow-executions/' + execution.id;
  await waitFor(path, 'waiting');
  const { steps } = await request(path + '/steps');
  const step = steps?.find((s) => s.nodeId === 'calculate');
  assert(step?.reference);
  const route = 'tool-operations/' + step.operationId + '/approval';
  const { approval } = await request(route);
  assert(approval);
  assert.equal(approval.name, calculator);
  assert.equal(approval.status, 'pending');

  const reviewed =
    typeof approval.argumentsPreview === 'string' ? JSON.parse(approval.argumentsPreview) : approval.argumentsPreview;
  assert.deepEqual(reviewed, args);
  await request(route + '/decisions', { decision, requestHash: 'outdated-' + randomUUID() }, 409);
  assert.equal((await request(route)).approval?.status, 'pending');
  await request(route + '/decisions', { decision, requestHash: approval.requestHash });
  await request(route + '/decisions', { decision, requestHash: approval.requestHash });
  if (decision === 'approve') assert.deepEqual((await waitFor(path, 'completed')).output, { result: 42 });
  else assert.equal((await waitFor(path, 'failed')).reason, 'workflow_effect_rejected');
  console.log(JSON.stringify({ profile, decision, executionId: execution.id }));
}
const capabilities = await request('workflow-capabilities');
assert(
  capabilities.functions?.some((f) => f.name === calculator),
  'Enable the deterministic approval-required calculator',
);
const profiles = (process.env.GAIA_WORKFLOW_TEST_PROFILES ?? 'native').split(',').map((s) => s.trim());
assert(
  profiles.every((p) => capabilities.runtimeProfiles?.some((r) => p === r.id)),
  'A requested profile is unavailable',
);
const { workflow } = await request('workflows', { name: 'Exact calculator approval acceptance', draft: definition });
assert(workflow);
await request('workflows/' + workflow.id + '/versions', { revision: workflow.revision });
for (const profile of profiles) {
  await qualify(workflow.id, profile, 'approve');
  await qualify(workflow.id, profile, 'reject');
}
