export type WorkflowExpression =
  | { literal: unknown }
  | { from: 'input' | 'step'; nodeId?: string; path?: string[] }
  | { op: 'eq' | 'lt' | 'gt' | 'and' | 'or' | 'not'; args: WorkflowExpression[] };

interface NodeIdentity {
  id: string;
  label?: string;
  retry?: { maxAttempts: number; initialDelayMs: number; maxDelayMs?: number };
}
type Arguments = Record<string, WorkflowExpression>;
export type WorkflowNode = NodeIdentity &
  (
    | { kind: 'output'; value?: WorkflowExpression }
    | { kind: 'transform'; value: WorkflowExpression }
    | { kind: 'subworkflow'; workflowId: string; version: number; input: WorkflowExpression }
    | { kind: 'forEach'; workflowId: string; version: number; items: WorkflowExpression; maxConcurrency: number }
    | {
        kind: 'parallel';
        branches: { id: string; workflowId: string; version: number; input: WorkflowExpression }[];
        join: 'all' | 'any';
        maxConcurrency: number;
      }
    | { kind: 'condition'; when: WorkflowExpression }
    | { kind: 'decision'; prompt: string; timeoutMs?: number }
    | { kind: 'timer'; delayMs: number }
    | { kind: 'notification'; title: WorkflowExpression; body: WorkflowExpression }
    | {
        kind: 'tool';
        function: { kind: 'registered'; name: string };
        arguments: Arguments;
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
    | { kind: 'device'; deviceId: string; action: string; arguments: Arguments }
  );
export type WorkflowResourceBindings = Record<string, { kind: 'account' | 'device'; resourceId: string }>;
export interface WorkflowDefinition {
  schemaVersion: 1;
  entry: string;
  nodes: WorkflowNode[];
  edges: { id: string; from: string; outcome: string; to: string }[];
  groups?: Array<{ id: string; label: string; nodeIds: string[]; collapsed?: boolean }>;
  layout?: Record<string, { x: number; y: number }>;
  inputSchema?: WorkflowValueSchema;
  outputSchema?: WorkflowValueSchema;
}
export interface WorkflowValueSchema {
  type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
  properties?: Record<string, WorkflowValueSchema>;
  required?: string[];
  items?: WorkflowValueSchema;
}
export interface Workflow {
  id: string;
  userId: string;
  projectId: string | null;
  name: string;
  draft: WorkflowDefinition;
  resourceBindings?: WorkflowResourceBindings;
  revision: number;
  publishedVersion: number | null;
  status: 'active' | 'archived';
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
export type WorkflowStatus =
  'pending' | 'running' | 'waiting' | 'cancelling' | 'needs_attention' | 'completed' | 'failed' | 'cancelled';
export type WorkflowContextScope = import('../../../core/domain/models/projects/ContextScope.js').ContextScope;
export interface WorkflowBindingOrigin {
  watcherCheckId?: string;
  id: string;
  generation: number;
  sourceId: string;
  eventId: string;
}
export interface WorkflowExecution {
  rerunOfExecutionId?: string | null;
  binding?: WorkflowBindingOrigin;
  parentExecutionId?: string | null;
  parentStepId?: string | null;
  branchKey?: string | null;
  rootExecutionId?: string | null;
  depth?: number;
  id: string;
  workflowId: string;
  userId: string;
  projectId: string | null;
  conversationId: string | null;
  version: number;
  runtimeProfile: string;
  runtimeKind: 'native' | 'temporal';
  runtimeDeploymentId: string | null;
  runtimeHold?: boolean;
  historyPrunedAt?: string | null;
  firstAvailableSequence?: number;
  interpreterVersion: 1;
  input: unknown;
  output: unknown;
  status: WorkflowStatus;
  reason: string | null;
  currentNodeId: string | null;
  cancelRequested: boolean;
  createdAt: string;
  updatedAt: string;
  deadline: string;
  sequence: number;
  contextScope: WorkflowContextScope;
}
export type WorkflowStepStatus =
  'ready' | 'running' | 'waiting' | 'needs_attention' | 'completed' | 'failed' | 'cancelled';
export interface WorkflowStep {
  occurrence?: number;
  supersedesOccurrenceId?: string | null;
  supersededByOccurrenceId?: string | null;
  mappedInput?: unknown;
  id: string;
  executionId: string;
  nodeId: string;
  kind: WorkflowNode['kind'];
  status: WorkflowStepStatus;
  output: unknown;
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
  stepId: string | null;
  payload: unknown;
  createdAt: string;
}
export interface WorkflowDiagnostic {
  path: string;
  nodeId?: string;
  message: string;
}
export class WorkflowError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export const emptyDefinition = (): WorkflowDefinition => ({ schemaVersion: 1, entry: '', nodes: [], edges: [] });
export function nextNode(definition: WorkflowDefinition, nodeId: string, outcome: string): string | null {
  return definition.edges.find((edge) => edge.from === nodeId && edge.outcome === outcome)?.to ?? null;
}
