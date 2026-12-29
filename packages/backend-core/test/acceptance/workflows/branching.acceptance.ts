import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type {
  Workflow,
  WorkflowDefinition,
  WorkflowEvent,
  WorkflowExecution,
  WorkflowStep,
  WorkflowVersion,
} from '../../../src/modules/workflows/domain/Workflow.js';
import type { WorkflowTarget } from '../../../src/modules/workflows/domain/WorkflowChildren.js';
import * as examples from './BranchingExamples.fixture.js';
import { dispatchCases, dispatchGraph, dispatchInput, dispatchName } from './DispatchTree.fixture.js';
import {
  loginWorkflowTestOwner,
  type WorkflowCapabilitiesResponse,
  type WorkflowEventsResponse,
  type WorkflowRequest,
  type WorkflowSignalsResponse,
  type WorkflowValidationResponse,
} from './WorkflowTestHttp.ts';

const command = () => ({ 'Idempotency-Key': randomUUID() });
const route = (id: string) => 'workflow-executions/' + id;

async function publish(request: WorkflowRequest, name: string, draft: WorkflowDefinition): Promise<WorkflowTarget> {
  const matches: Workflow[] = (await request<{ workflows: Workflow[] }>('workflows?status=active&limit=100&search=' + encodeURIComponent(name)))
    .workflows;
  const exact = matches.filter((workflow) => workflow.name === name && !workflow.projectId);
  assert.ok(exact.length < 2, 'Choose a unique GAIA_WORKFLOW_EXAMPLE_PREFIX for ' + name);

  const existing = exact[0];
  const workflow: Workflow = existing ?? (await request<{ workflow: Workflow }>('workflows', 'POST', { name, draft })).workflow;
  const path = 'workflows/' + workflow.id;
  if (workflow.publishedVersion) {
    const version: WorkflowVersion = (await request<{ version: WorkflowVersion }>(path + '/versions/' + workflow.publishedVersion)).version;
    assert.deepEqual(
      version.definition,
      draft,
      'Existing published example differs. Choose a new example prefix: ' + name,
    );
    return { workflowId: workflow.id, version: version.version };
  }
  assert.deepEqual(workflow.draft, draft, 'Existing draft differs: ' + name);

  const validation = await request<WorkflowValidationResponse>(path + '/validations', 'POST', { draft });
  assert.ok(validation.valid, JSON.stringify(validation.diagnostics));

  const { version } = await request<{ version: WorkflowVersion }>(path + '/versions', 'POST', { revision: workflow.revision }, command());
  return { workflowId: workflow.id, version: version.version };
}

export async function publishBranchingExamples(request: WorkflowRequest, prefix = '') {
  const make = (name: keyof typeof examples.names, draft: WorkflowDefinition) =>
    publish(request, prefix + examples.names[name], draft);
  const [reference, budget, quote, standby] = await Promise.all([
    make('reference', examples.reference),
    make('budget', examples.budget),
    make('quote', examples.quote),
    make('standby', examples.standby),
  ]);
  const references = await make('references', examples.references(reference));
  const [grant, shipment, dispatch] = await Promise.all([
    make('grant', examples.grant(references, budget)),
    make('shipment', examples.shipment(quote, standby)),
    publish(request, prefix + dispatchName, dispatchGraph()),
  ]);
  return { grant, shipment, dispatch, references, reference, budget, quote, standby };
}

type Targets = Awaited<ReturnType<typeof publishBranchingExamples>>;
const grantInput = {
  caseNumber: 'GR-204',
  complete: true,
  amount: 12000,
  score: 92,
  references: [
    { reviewer: 'West library', verified: true },
    { reviewer: 'Art studio', verified: false },
    { reviewer: 'Town museum', verified: true },
  ],
  missingMaterials: ['Letter of support'],
  award: { amount: 12000, currency: 'USD' },
};
const shipmentInput = {
  international: true,
  customsReady: true,
  express: true,
  destination: 'Halifax',
  expressRate: { carrier: 'Published express', days: 2 },
  manualRate: { carrier: 'Dispatcher estimate', days: 3 },
  standardRate: { carrier: 'Standard service', days: 6 },
};
export interface Scenario {
  title: string;
  workflow: 'grant' | 'shipment' | 'dispatch';
  input: object;
  decision?: 'approve' | 'reject';
  expected: unknown;
  path: string[];
}
export const scenarios: Scenario[] = [
  {
    title: 'Panel awards grant',
    workflow: 'grant',
    input: grantInput,
    decision: 'approve',
    expected: grantInput.award,
    path: ['intake', 'complete', 'large', 'diligence', 'panel', 'offer', 'awarded'],
  },
  {
    title: 'Panel requests follow-up',
    workflow: 'grant',
    input: { ...grantInput, amount: 65000 },
    decision: 'reject',
    expected: grantInput.caseNumber,
    path: ['intake', 'complete', 'large', 'diligence', 'panel', 'defer', 'held'],
  },
  {
    title: 'Fast-track award',
    workflow: 'grant',
    input: { ...grantInput, amount: 3000, award: { amount: 3000, currency: 'USD' } },
    expected: { amount: 3000, currency: 'USD' },
    path: ['intake', 'complete', 'large', 'merit', 'fast', 'offer', 'awarded'],
  },
  {
    title: 'Below merit threshold',
    workflow: 'grant',
    input: { ...grantInput, amount: 3000, score: 60 },
    expected: grantInput.caseNumber,
    path: ['intake', 'complete', 'large', 'merit', 'defer', 'held'],
  },
  {
    title: 'Incomplete application',
    workflow: 'grant',
    input: { ...grantInput, complete: false },
    expected: grantInput.caseNumber,
    path: ['intake', 'complete', 'missing', 'defer', 'held'],
  },
  {
    title: 'Express customs clearance',
    workflow: 'shipment',
    input: shipmentInput,
    expected: shipmentInput.expressRate,
    path: ['order', 'export', 'documents', 'cleared', 'priority', 'race', 'express'],
  },
  {
    title: 'Domestic standard dispatch',
    workflow: 'shipment',
    input: { ...shipmentInput, express: false, international: false },
    expected: shipmentInput.standardRate,
    path: ['order', 'export', 'domestic', 'priority', 'window', 'standard'],
  },
  {
    title: 'Customs paperwork missing',
    workflow: 'shipment',
    input: { ...shipmentInput, customsReady: false },
    expected: 'awaiting customs paperwork',
    path: ['order', 'export', 'documents', 'hold'],
  },
  ...dispatchCases.map(({ title, flags, expected }): Scenario => {
    const path = ['intake'];
    let index = 1;

    for (const bit of flags) {
      path.push('gate-' + index);
      index = index * 2 + Number(bit);
    }

    path.push('route-' + (expected.route - 1));
    return { title, workflow: 'dispatch', input: dispatchInput(flags), expected, path };
  }),
];

async function signal(request: WorkflowRequest, id: string, decision: 'approve' | 'reject') {
  const { steps } = await request<{ steps: WorkflowStep[] }>(route(id) + '/steps');
  const occurrence = steps.find((s) => s.nodeId === 'panel' && s.status === 'waiting');
  assert.ok(occurrence, 'Expected a persisted panel wait');

  const key = command();
  const body = { stepId: occurrence.id, decision };
  const accepted = await request<WorkflowSignalsResponse>(route(id) + '/signals', 'POST', body, key);
  const replay = await request<WorkflowSignalsResponse>(route(id) + '/signals', 'POST', body, key);
  assert.ok(accepted.command.id);
  assert.equal(replay.command.id, accepted.command.id);
}

async function finish(request: WorkflowRequest, id: string, scenario: Scenario) {
  const deadline = Date.now() + 8 * 60_000;
  let signalled = false;

  while (Date.now() < deadline) {
    const execution: WorkflowExecution = (await request<{ execution: WorkflowExecution }>(route(id))).execution;
    if (execution.status === 'completed') {
      assert.equal(signalled, !!scenario.decision, 'Human wait was bypassed');
      return execution;
    }
    assert.ok(
      ['running', 'waiting', 'pending'].includes(execution.status),
      JSON.stringify({ id, status: execution.status, reason: execution.reason }),
    );
    if (scenario.decision && !signalled && execution.status === 'waiting' && execution.currentNodeId === 'panel') {
      await signal(request, id, scenario.decision);
      signalled = true;
    }
    await delay(450);
  }

  throw new Error('Timed out waiting for ' + scenario.title + ' ' + id);
}

async function childExecutions(
  request: WorkflowRequest,
  root: WorkflowExecution,
  parent: WorkflowExecution,
  occurrence: WorkflowStep,
) {
  const result = await request<{ executions: WorkflowExecution[]; nextCursor: string | null }>('workflow-executions?limit=100&parentExecutionId=' + parent.id);
  assert.equal(result.nextCursor, null);

  const rows: WorkflowExecution[] = result.executions;

  for (const child of rows) {
    assert.equal(child.parentExecutionId, parent.id);
    assert.equal(child.rootExecutionId, root.id);
    assert.equal(child.parentStepId, occurrence.id);
    assert.equal(child.runtimeProfile, root.runtimeProfile);
    assert.equal(child.depth, (parent.depth ?? 0) + 1);
  }

  return rows;
}

function verifyChild(
  children: WorkflowExecution[],
  key: string,
  target: WorkflowTarget,
  status: WorkflowExecution['status'],
) {
  const child = children.find((row) => row.branchKey === key);
  assert.ok(child, 'Missing child ' + key);
  assert.equal(child.workflowId, target.workflowId);
  assert.equal(child.version, target.version);
  assert.equal(child.status, status);
  return child;
}

async function verifyPanel(
  request: WorkflowRequest,
  root: WorkflowExecution,
  occurrence: WorkflowStep,
  targets: Targets,
) {
  const children = await childExecutions(request, root, root, occurrence);
  assert.equal(children.length, 2);

  const review = verifyChild(children, 'references', targets.references, 'completed');
  const budget = verifyChild(children, 'budget', targets.budget, 'completed');
  const ordered = ['West library', 'follow-up', 'Town museum'];
  const budgetLabel = (root.input as typeof grantInput).amount > 50000 ? 'exception' : 'within ceiling';
  assert.deepEqual(review.output, ordered);
  assert.equal(budget.output, budgetLabel);
  assert.deepEqual(occurrence.output, [ordered, budgetLabel]);

  const steps: WorkflowStep[] = (await request<{ steps: WorkflowStep[] }>(route(review.id) + '/steps')).steps;
  const collection = steps.find((s) => s.nodeId === 'collect');
  assert.ok(collection);

  const items = await childExecutions(request, root, review, collection);
  assert.equal(items.length, ordered.length);

  for (const [index, expected] of ordered.entries()) {
    const item = verifyChild(items, String(index), targets.reference, 'completed');
    assert.equal(item.output, expected);
  }

  return [...children, ...items].map((row) => ({
    id: row.id,
    key: row.branchKey,
    status: row.status,
    parent: row.parentExecutionId,
  }));
}

async function verifyRace(
  request: WorkflowRequest,
  root: WorkflowExecution,
  occurrence: WorkflowStep,
  targets: Targets,
) {
  const children = await childExecutions(request, root, root, occurrence);
  assert.equal(children.length, 2);
  verifyChild(children, 'published', targets.quote, 'completed');
  const standby = verifyChild(children, 'dispatcher', targets.standby, 'cancelled');
  const history: WorkflowEvent[] = (await request<WorkflowEventsResponse>(route(standby.id) + '/events')).events;
  const cancel = history.filter((event) => event.type === 'command.cancel');
  assert.equal(cancel.length, 1, 'The parent must publish one cancel command for the losing estimate');
  assert.ok(history.some((event) => event.type === 'execution.cancelled' && event.sequence > cancel[0].sequence));
  assert.deepEqual(occurrence.output, { branchId: 'published', output: shipmentInput.expressRate });
  return children.map((row) => ({ id: row.id, key: row.branchKey, status: row.status, parent: row.parentExecutionId }));
}

async function verifyRun(request: WorkflowRequest, root: WorkflowExecution, scenario: Scenario, targets: Targets) {
  assert.deepEqual(root.output, scenario.expected, scenario.title);

  const steps: WorkflowStep[] = (await request<{ steps: WorkflowStep[] }>(route(root.id) + '/steps')).steps;
  assert.deepEqual(
    steps.map((s) => s.nodeId).sort((a, b) => a.localeCompare(b)),
    [...scenario.path].sort((a, b) => a.localeCompare(b)),
    'Exactly the selected path must run once',
  );
  assert.ok(steps.every((s) => s.status === 'completed'));
  if (scenario.workflow === 'dispatch') {
    const conditions = new Map(steps.filter((s) => s.kind === 'condition').map((s) => [s.nodeId, s.output]));
    assert.deepEqual(
      scenario.path.slice(1, -1).map((id) => conditions.get(id)),
      Object.values(scenario.input),
      'All seven dispatch decisions must match the requested service',
    );
  }
  const events: WorkflowEvent[] = (await request<WorkflowEventsResponse>(route(root.id) + '/events?limit=200')).events;
  assert.ok(events.length >= steps.length);

  const occurrences = new Map(steps.map((s) => [s.id, s.nodeId]));
  const transitions = events.filter((event) => event.type === 'step.advance' || event.type === 'execution.completed');
  assert.deepEqual(
    transitions.map((event) => occurrences.get(event.stepId!)),
    scenario.path,
    'Durable transitions must traverse the expected path in order',
  );
  if (scenario.decision) {
    const wait = steps.find((s) => s.nodeId === 'panel')!;
    assert.equal(events.filter((event) => event.type === 'command.signal' && event.stepId === wait.id).length, 1);
    assert.deepEqual(transitions.find((event) => event.stepId === wait.id)?.payload, { outcome: scenario.decision });
  }
  assert.ok(events.every((event, index) => index === 0 || event.sequence > events[index - 1].sequence));

  const diligence = steps.find((s) => s.nodeId === 'diligence');
  const race = steps.find((s) => s.nodeId === 'race');
  const timer = steps.find((s) => s.nodeId === 'window');
  if (timer) {
    assert.ok(timer.dueAt);
    assert.ok(Date.parse(timer.updatedAt) >= Date.parse(timer.dueAt), 'Standard dispatch finished before its timer');
  }
  if (diligence) return verifyPanel(request, root, diligence, targets);
  if (race) return verifyRace(request, root, race, targets);
  assert.equal((await request<{ executions: WorkflowExecution[]; nextCursor: string | null }>('workflow-executions?parentExecutionId=' + root.id)).executions.length, 0);
  return [];
}

export async function runScenario(request: WorkflowRequest, targets: Targets, profile: string, scenario: Scenario) {
  const target = targets[scenario.workflow];
  const { execution } = await request<{ execution: WorkflowExecution }>(
    'workflows/' + target.workflowId + '/executions',
    'POST',
    { version: target.version, runtimeProfile: profile, input: scenario.input },
    command(),
  );
  assert.equal(execution.runtimeProfile, profile);
  assert.equal(execution.version, target.version);

  const root = await finish(request, execution.id, scenario);
  const descendants = await verifyRun(request, root, scenario, targets);
  return {
    profile,
    scenario: scenario.title,
    workflowId: target.workflowId,
    executionId: root.id,
    output: root.output,
    path: scenario.path,
    descendants,
  };
}

export async function runBranchingAcceptance(request: WorkflowRequest, profiles: string[], prefix = '') {
  const targets = await publishBranchingExamples(request, prefix);
  console.log(JSON.stringify({ examples: targets }));
  await verifyGraphLimit(request, targets.dispatch);
  const { runtimeProfiles } = await request<WorkflowCapabilitiesResponse>('workflow-capabilities');

  for (const id of profiles)
    assert.ok(
      runtimeProfiles.some((profile: { id: string }) => profile.id === id),
      'Missing runtime ' + id,
    );

  await Promise.all(
    profiles.map(async (profile) => {
      for (const scenario of scenarios)
        console.log(JSON.stringify(await runScenario(request, targets, profile, scenario)));
    }),
  );
}

export async function verifyGraphLimit(request: WorkflowRequest, target: WorkflowTarget) {
  const path = 'workflows/' + target.workflowId;
  const { version } = await request<{ version: WorkflowVersion }>(path + '/versions/' + target.version);
  const graph: WorkflowDefinition = version.definition;
  assert.equal(graph.nodes.length, 256);

  const overflow: WorkflowDefinition = {
    ...graph,
    entry: 'extra',
    nodes: [{ id: 'extra', kind: 'transform', value: { from: 'input' } }, ...graph.nodes],
    edges: [{ id: 'extra-entry', from: 'extra', to: graph.entry, outcome: 'success' }, ...graph.edges],
  };
  const result = await request<WorkflowValidationResponse>(path + '/validations', 'POST', { draft: overflow });
  assert.equal(result.valid, false);
  assert.ok(
    result.diagnostics.some((d: { path: string; message: string }) => d.path === 'nodes' && d.message.includes('256')),
    JSON.stringify(result.diagnostics),
  );
  console.log(
    JSON.stringify({
      workflowId: target.workflowId,
      acceptedNodes: 256,
      rejectedNodes: 257,
      diagnostics: result.diagnostics,
    }),
  );
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  await using session = await loginWorkflowTestOwner();
  const { request } = session;
  const profiles = (process.env.GAIA_WORKFLOW_TEST_PROFILES ?? 'native,temporal-self-hosted,temporal-cloud').split(',');
  await runBranchingAcceptance(request, profiles, process.env.GAIA_WORKFLOW_EXAMPLE_PREFIX);
}
