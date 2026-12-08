import type { WorkflowContextScope } from '../domain/Workflow.js';
export interface WorkflowEffectCommand {
  operationId: string;
  supersedesOccurrenceId?: string;
  workflowRunId: string;
  stepId: string;
  ownerId: string;
  projectId?: string;
  conversationId?: string;
  contextScope?: WorkflowContextScope;
  kind: 'agent' | 'device' | 'tool' | 'notification';
  input: Record<string, unknown>;
}
export type WorkflowEffectResult =
  | { status: 'completed'; output: unknown }
  | { status: 'waiting'; reference: string }
  | { status: 'retryable'; code: string; message: string }
  | { status: 'needs_attention' | 'failed'; code: string; message: string };
export interface WorkflowEffects {
  execute(command: WorkflowEffectCommand, signal?: AbortSignal): Promise<WorkflowEffectResult>;
  reconcile(command: WorkflowEffectCommand, signal?: AbortSignal): Promise<WorkflowEffectResult>;
  cancel?(command: WorkflowEffectCommand): Promise<void>;
  captureScope?(ownerId: string, projectId?: string, conversationId?: string): Promise<WorkflowContextScope>;
  validateNode?(
    ownerId: string,
    projectId: string | null,
    node: import('../domain/Workflow.js').WorkflowNode,
  ): Promise<void>;
}

export interface WorkflowExecutionTelemetry {
  step<T>(claim: import('../domain/WorkflowRepository.js').WorkflowClaim, execute: () => Promise<T>): Promise<T>;
  settled(
    claim: import('../domain/WorkflowRepository.js').WorkflowClaim,
    result: import('../domain/WorkflowRepository.js').Settlement,
    accepted: boolean,
  ): void;
}
