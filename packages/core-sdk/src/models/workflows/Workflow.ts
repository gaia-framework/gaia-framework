export type WorkflowValue = null | boolean | number | string | WorkflowValue[] | { [key: string]: WorkflowValue };

export type WorkflowExpression =
  | { literal: WorkflowValue }
  | { from: 'input'; path?: string[] }
  | { from: 'step'; nodeId: string; path?: string[] }
  | { op: 'eq' | 'gt' | 'lt' | 'and' | 'or' | 'not'; args: WorkflowExpression[] };

type WorkflowNodeConfiguration =
  | { kind: 'notification'; title: WorkflowExpression; body: WorkflowExpression }
  | { kind: 'subworkflow'; workflowId: string; version: number; input: WorkflowExpression }
  | {
      kind: 'parallel';
      branches: Array<{ id: string; workflowId: string; version: number; input: WorkflowExpression }>;
      join: 'all' | 'any';
      maxConcurrency: number;
    }
  | { kind: 'forEach'; items: WorkflowExpression; workflowId: string; version: number; maxConcurrency: number }
  | { kind: 'output'; value?: WorkflowExpression }
  | { kind: 'condition'; when: WorkflowExpression }
  | { kind: 'timer'; delayMs: number }
  | { kind: 'decision'; prompt: string; timeoutMs?: number }
  | { kind: 'transform'; value: WorkflowExpression }
  | {
      kind: 'tool';
      function: { kind: 'registered'; name: string };
      arguments: Record<string, WorkflowExpression>;
      accountSlot?: string;
      requireApproval?: boolean;
    }
  | {
      kind: 'agent';
      prompt: WorkflowExpression;
      resultSchema?: WorkflowValueSchema;
      model?: string;
      assistantId?: string;
      teamId?: string;
      teamRevision?: number;
      tools?: string[];
    }
  | { kind: 'device'; deviceId: string; action: string; arguments: Record<string, WorkflowExpression> };

export interface WorkflowRetry {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs?: number;
}

export type WorkflowNode = { id: string; label?: string; retry?: WorkflowRetry } & WorkflowNodeConfiguration;
export interface WorkflowEdge {
  id: string;
  from: string;
  outcome: string;
  to: string;
}
export type WorkflowDraftInput = Omit<WorkflowDefinition, 'nodes'> & {
  nodes: Array<WorkflowNode | ({ id: string; kind: string } & Record<string, unknown>)>;
};

export interface WorkflowPosition {
  x: number;
  y: number;
}
export interface WorkflowValueSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
  properties?: Record<string, WorkflowValueSchema>;
  required?: string[];
  items?: WorkflowValueSchema;
}

export type WorkflowResourceBindings = Record<string, { kind: 'account' | 'device'; resourceId: string }>;
export interface WorkflowDefinition {
  schemaVersion: 1;
  entry: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  groups?: Array<{ id: string; label: string; nodeIds: string[]; collapsed?: boolean }>;
  layout?: Record<string, WorkflowPosition>;
  inputSchema?: WorkflowValueSchema;
  outputSchema?: WorkflowValueSchema;
}

export interface Workflow {
  id: string;
  userId: string;
  name: string;
  projectId: string | null;
  draft: WorkflowDefinition;
  resourceBindings?: WorkflowResourceBindings;
  revision: number;
  publishedVersion: number | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowVersion {
  id: string;
  workflowId: string;
  version: number;
  definition: WorkflowDefinition;
  resourceBindings?: WorkflowResourceBindings;
  semanticHash: string;
  createdAt: string;
}

export interface WorkflowExecution {
  rerunOfExecutionId?: string | null;
  binding?: { id: string; generation: number; sourceId: string; eventId: string; watcherCheckId?: string };
  parentExecutionId?: string | null;
  parentStepId?: string | null;
  rootExecutionId?: string | null;
  branchKey?: string | null;
  depth?: number;
  id: string;
  workflowId: string;
  userId: string;
  projectId: string | null;
  conversationId: string | null;
  version: number;
  runtimeProfile: string;
  runtimeKind: 'native' | 'temporal';
  runtimeDeploymentId?: string | null;
  runtimeHold?: boolean;
  historyPrunedAt?: string | null;
  firstAvailableSequence?: number;
  interpreterVersion: number;
  input: WorkflowValue;
  output?: WorkflowValue;
  status: 'pending' | 'running' | 'waiting' | 'cancelling' | 'needs_attention' | 'completed' | 'failed' | 'cancelled';
  reason: string | null;
  sequence: number;
  deadline: string;
  cancelRequested: boolean;
  contextScope: { version: number; projectId: string | null; mode: 'default' | 'project-only' };
  currentNodeId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowStep {
  supersedesOccurrenceId?: string | null;
  supersededByOccurrenceId?: string | null;
  mappedInput?: WorkflowValue;
  id: string;
  executionId: string;
  nodeId: string;
  kind: string;
  status: string;
  output: WorkflowValue;
  operationId: string;
  effectPhase: 'unstarted' | 'dispatched' | 'settled';
  attempts: number;
  reference: string | null;
  dueAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowEvent {
  executionId: string;
  sequence: number;
  type: string;
  createdAt: string;
  stepId: string | null;
  payload: WorkflowValue;
}

export interface WorkflowDiagnostic {
  code?: string;
  message: string;
  nodeId?: string;
  path?: string;
}

export interface WorkflowValidation {
  valid: boolean;
  diagnostics: WorkflowDiagnostic[];
}

export interface WorkflowCapabilities {
  schemaVersions: number[];
  nodeKinds: string[];
  runtimeProfiles: Array<{ id: string; engine: 'native' | 'temporal'; acceptingNewExecutions?: boolean }>;
  defaultProfile: string;
  nextCursor?: string | null;
  discovery?: { devices: string; githubInstallations?: string; spotifyAccounts?: string; mcpConnections?: string };
  functions: Array<{
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
    outputSchema?: WorkflowValueSchema;
    accountSource?: 'github-installation' | 'spotify-account' | 'mcp-connection' | 'manual';
    registrationId?: string;
    approvalMode?: 'allow' | 'always' | 'conditional';
  }>;
}

export interface WorkflowBindingInput {
  version: number;
  source:
    | { kind: 'watcher'; id: string; mode?: 'per-match' | 'per-item' }
    | { kind: 'webhook'; id: string }
    | { kind: 'schedule'; recurrenceRule: string; timezone: string; catchUpLimit?: number }
    | {
        kind: 'github_webhook';
        installationId: string;
        repositoryId: string;
        repository: string;
        event: 'pull_request';
        action?: string;
      }
    | { kind: 'device_event'; id: string; event: string; streamKey?: string };
  mapping?: Record<string, string[]>;
  runtimeProfile?: string;
}

export interface WorkflowBinding extends WorkflowBindingInput {
  id: string;
  workflowId: string;
  generation: number;
  status: string;
}

export interface WorkflowToolApproval {
  expiresAt?: string | null;
  decisionReceiptId?: string | null;
  target?: { registrationId: string; accountId?: string; deviceId?: string; grantFingerprint?: string } | null;
  id: string;
  workflowRunId: string;
  stepId: string;
  status: string;
  name: string;
  argumentsPreview: WorkflowValue;
  requestHash: string;
}

export interface WorkflowTemplate {
  format: 'gaia.workflow.template';
  formatVersion: 1;
  name: string;
  definition: WorkflowDefinition;
  slots: Array<{ id: string; label: string; type: 'string' | 'number' | 'json'; path: string[] }>;
}
