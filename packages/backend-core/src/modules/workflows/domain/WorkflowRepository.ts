import type {
  Workflow,
  WorkflowVersion,
  WorkflowExecution,
  WorkflowEvent,
  WorkflowStep,
  WorkflowStatus,
} from './Workflow.js';
export interface WorkflowAdmission {
  run: WorkflowExecution;
  key: string;
  hash: string;
}

export interface BindingCheckpoint {
  id: string;
  userId: string;
  workflowId: string;
  generation: number;
  cursor: number;
  nextCursor: number;
  readyAt: string;
}

export interface WorkflowCommand {
  id: string;
  executionId: string;
  kind: 'cancel' | 'signal' | 'resolve';
  payload: Record<string, unknown>;
  createdAt: string;
}
export interface WorkflowClaim {
  traceParent?: string | null;
  mappedInput?: unknown;
  token: string;
  execution: WorkflowExecution;
  version: WorkflowVersion;
  step: WorkflowStep;
  effectInput: Record<string, unknown> | null;
  outputs: Record<string, unknown>;
  command: WorkflowCommand | null;
}
export type Settlement =
  | { kind: 'retry'; readyAt: string; reason: string }
  | { kind: 'wait'; readyAt: string; dueAt?: string; reference?: string }
  | { kind: 'needs_attention' | 'failed'; reason: string }
  | { kind: 'cancelled' }
  | { kind: 'complete'; output: unknown }
  | { kind: 'advance'; next: string; output: unknown; outcome: string };
import type { WorkflowPage, WorkflowPageQuery, ExecutionPageQuery } from './WorkflowPaging.js';
export interface WorkflowRepository {
  listPage(owner: string, options: WorkflowPageQuery): Promise<WorkflowPage<Workflow>>;
  executionPage(owner: string, options: ExecutionPageQuery): Promise<WorkflowPage<WorkflowExecution>>;
  pruneHistory(cutoff: string, limit?: number): Promise<number>;
  insert(workflow: Workflow): Promise<void>;
  get(owner: string, id: string): Promise<Workflow | undefined>;
  list(owner: string): Promise<Workflow[]>;
  edit(
    owner: string,
    id: string,
    revision: number,
    patch: Partial<Pick<Workflow, 'draft' | 'name' | 'status' | 'resourceBindings'>>,
    publishedVersion?: number,
  ): Promise<Workflow>;
  publish(owner: string, id: string, revision: number, key: string): Promise<WorkflowVersion>;
  versions(owner: string, id: string): Promise<WorkflowVersion[]>;
  version(owner: string, id: string, version: number): Promise<WorkflowVersion | undefined>;
  admit(run: WorkflowExecution, key: string, hash: string): Promise<WorkflowExecution>;
  admitBatch(checkpoint: BindingCheckpoint, admissions: WorkflowAdmission[]): Promise<WorkflowExecution[]>;
  rerunReceipt(
    owner: string,
    workflowId: string,
    sourceId: string,
    key: string,
  ): Promise<WorkflowExecution | undefined>;
  admission(owner: string, id: string, key: string, hash: string): Promise<WorkflowExecution | undefined>;
  execution(owner: string, id: string): Promise<WorkflowExecution | undefined>;
  executions(owner: string, id?: string): Promise<WorkflowExecution[]>;
  steps(owner: string, id: string): Promise<WorkflowStep[]>;
  events(owner: string, id: string, after: number, limit: number): Promise<WorkflowEvent[]>;
  command(
    owner: string,
    id: string,
    key: string,
    kind: WorkflowCommand['kind'],
    payload: Record<string, unknown>,
  ): Promise<WorkflowCommand>;
  runtimeSnapshot(
    id: string,
    kind: 'native' | 'temporal',
  ): Promise<{ execution: WorkflowExecution; version: WorkflowVersion } | null>;
  runtimeStep(id: string, nodeId: string): Promise<{ step: WorkflowStep; outcome: string | null } | null>;
  claim(kind: 'native' | 'temporal', id?: string, nodeId?: string): Promise<WorkflowClaim | null>;
  beginEffect(claim: WorkflowClaim, input: Record<string, unknown>): Promise<boolean>;
  settle(claim: WorkflowClaim, transition: Settlement): Promise<boolean>;
  renew(claim: WorkflowClaim): Promise<boolean>;
  terminalReceipt(id: string): Promise<import('./WorkflowRecovery.js').WorkflowTerminalReceipt | null>;
  repairTerminal(receipt: import('./WorkflowRecovery.js').WorkflowTerminalReceipt): Promise<boolean>;
  setRuntimeAttention(id: string, reason: string): Promise<boolean>;
  syncChildren(
    claim: WorkflowClaim,
    plan: import('./WorkflowChildren.js').ChildPlan,
    cancelling: boolean,
  ): Promise<import('./WorkflowChildren.js').ChildProgress>;
}
export const terminal = (status: WorkflowStatus) => ['completed', 'failed', 'cancelled'].includes(status);
