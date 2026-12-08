const timestamp = '2026-12-06T18:00:00.000Z';
export const graph = {
  schemaVersion: 1,
  entry: 'result',
  nodes: [{ id: 'result', kind: 'output', label: 'Return the input', value: { from: 'input' } }],
  edges: [],
};
export const workflow = {
  id: 'workflow-readiness',
  userId: 'owner-1',
  projectId: null,
  name: 'Readiness check',
  draft: graph,
  revision: 1,
  publishedVersion: 1,
  status: 'active',
  createdAt: timestamp,
  updatedAt: timestamp,
};
export const version = {
  id: 'version-1',
  workflowId: workflow.id,
  version: 1,
  definition: graph,
  semanticHash: '0218c779ae38b92bf59b9844b7ecff255af55a513b449bcb95da2a0c9bc898a1',
  createdAt: timestamp,
};
export const execution = {
  id: 'execution-1',
  workflowId: workflow.id,
  userId: workflow.userId,
  projectId: null,
  conversationId: null,
  version: 1,
  runtimeProfile: 'native',
  runtimeKind: 'native',
  runtimeDeploymentId: null,
  interpreterVersion: 1,
  input: { ready: true },
  output: { ready: true },
  status: 'completed',
  reason: null,
  currentNodeId: null,
  cancelRequested: false,
  createdAt: timestamp,
  updatedAt: timestamp,
  deadline: '2026-12-07T18:00:00.000Z',
  sequence: 3,
  contextScope: { version: 1, projectId: null, mode: 'default' },
};
const admitted = { ...execution, status: 'pending', output: null, sequence: 1, currentNodeId: 'result' };
export const step = {
  id: 'step-1',
  executionId: execution.id,
  nodeId: 'result',
  kind: 'output',
  status: 'completed',
  output: { ready: true },
  operationId: 'operation-1',
  effectPhase: 'settled',
  attempts: 1,
  reference: null,
  dueAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
};
export const event = {
  executionId: execution.id,
  sequence: 3,
  type: 'execution.completed',
  stepId: step.id,
  payload: {},
  createdAt: timestamp,
};
export const history = { events: [event], nextCursor: event.sequence, highWater: execution.sequence };
const source = { kind: 'watcher', id: 'watcher-1', mode: 'per-item' };
export const binding = {
  id: 'binding-1',
  workflowId: workflow.id,
  userId: workflow.userId,
  version: 1,
  source,
  mapping: { itemId: ['item', 'id'] },
  runtimeProfile: 'native',
  generation: 1,
  status: 'active',
  cursor: 0,
  readyAt: null,
  createdAt: timestamp,
  updatedAt: timestamp,
  lastError: null,
};
export const approval = {
  id: 'operation-mail',
  workflowRunId: execution.id,
  stepId: 'step-send',
  status: 'pending',
  name: 'send_email',
  argumentsPreview: { subject: 'Readiness report' },
  requestHash: '656b88bbd1ab82116ffee4009404052fb43081b881639843638724a1ed2e9274',
};
export const template = {
  format: 'gaia.workflow.template',
  formatVersion: 1,
  name: workflow.name,
  definition: graph,
  slots: [],
};
const signal = { stepId: 'step-review', decision: 'approve' };
const resolution = {
  stepId: 'step-send',
  outcome: 'completed',
  evidence: 'The mail provider confirmed delivery for request 103.',
};
const capabilities = {
  schemaVersions: [1],
  nodeKinds: [
    'output',
    'condition',
    'timer',
    'decision',
    'agent',
    'tool',
    'device',
    'notification',
    'transform',
    'parallel',
    'forEach',
    'subworkflow',
  ],
  defaultProfile: 'native',
  runtimeProfiles: [
    { id: 'native', engine: 'native' },
    { id: 'temporal-self-hosted', engine: 'temporal' },
  ],
  functions: [
    {
      name: 'get_current_weather',
      description: 'Read current weather.',
      parameters: { type: 'object', properties: { location: { type: 'string' } } },
    },
  ],
};
function command(kind: 'cancel' | 'signal' | 'resolve', payload: unknown, status: string) {
  return {
    command: { id: 'command-1', executionId: admitted.id, kind, payload, createdAt: timestamp },
    execution: { ...admitted, status, cancelRequested: kind === 'cancel' },
  };
}

export const requests: Record<string, unknown> = {
  updateWorkflow: { name: 'Weekly readiness check' },
  createWorkflowBinding: { version: 1, source, mapping: binding.mapping, runtimeProfile: 'native' },
  setWorkflowBindingState: { status: 'paused' },
  deliverWorkflowWebhook: { ready: true, delivery: 'build-103' },
  signalWorkflowExecution: signal,
  resolveWorkflowStep: resolution,
  decideToolOperationApproval: { decision: 'approve', requestHash: approval.requestHash },
};

export const responses = {
  exportWorkflowTemplate: { template },
  importWorkflowTemplate: { workflow: { ...workflow, publishedVersion: null } },
  listWorkflows: { workflows: [workflow], nextCursor: null },
  createWorkflow: { workflow: { ...workflow, publishedVersion: null } },
  getWorkflow: { workflow },
  updateWorkflow: { workflow: { ...workflow, name: 'Weekly readiness check', revision: 2 } },
  getWorkflowDraft: { draft: graph, revision: 1 },
  replaceWorkflowDraft: { workflow: { ...workflow, revision: 2 } },
  validateWorkflow: { valid: true, diagnostics: [] },
  listWorkflowVersions: { versions: [version] },
  publishWorkflow: { version },
  getWorkflowVersion: { version },
  listWorkflowBindings: { bindings: [binding] },
  createWorkflowBinding: { binding },
  getWorkflowBinding: { binding },
  setWorkflowBindingState: { binding: { ...binding, status: 'paused' } },
  deliverWorkflowWebhook: { execution: admitted },
  listExecutionsForWorkflow: { executions: [execution], nextCursor: null },
  startWorkflowExecution: { execution: admitted },
  rerunWorkflowExecution: { execution: { ...admitted, rerunOfExecutionId: execution.id } },
  listWorkflowExecutions: { executions: [execution], nextCursor: null },
  getWorkflowExecution: { execution },
  listWorkflowSteps: { steps: [step] },
  listWorkflowEvents: history,
  cancelWorkflowExecution: command('cancel', {}, 'cancelling'),
  signalWorkflowExecution: command('signal', signal, 'waiting'),
  resolveWorkflowStep: command('resolve', resolution, 'needs_attention'),
  getWorkflowCapabilities: capabilities,
  getToolOperationApproval: { approval },
  decideToolOperationApproval: { approval: { ...approval, status: 'approved' } },
};
