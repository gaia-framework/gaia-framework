export type RunStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

/**
 * `status` is the coarse lifecycle state surfaced to clients.
 * `statusDetail` is optional transient detail for operators and recovery logic.
 */
export type RunStatusDetail = 'queued_backpressure' | 'queued_subagent' | 'cancelling' | 'waiting_for_approval' | 'waiting_for_voice_context' | 'waiting_for_subagents' | 'waiting_for_recovery' | 'waiting_for_workspace' | 'waiting_for_budget';

export interface Run {
  subagentId?: string;
  parentRunId?: string;
  rootRunId?: string;
  id: string;
  conversationId: string;
  projectId?: string | null;
  triggerMessageId: string;
  userId: string;
  origin?: 'interactive' | 'schedule' | 'device_rule' | 'watcher' | 'workflow';
  workflowRunId?: string;
  workflowStepId?: string;
  workflowOperationId?: string;
  watcherId?: string;
  watcherCheckId?: string;
  taskDefinitionId?: string;
  taskExecutionId?: string;
  deviceEventWatcherId?: string;
  deviceEventId?: string;
  status: RunStatus;
  statusDetail?: RunStatusDetail;
  cancelRequestedAt?: Date;
  engineType: 'native' | 'temporal';
  engineExecutionId?: string;
  resultMessageId?: string;
  errorMessage?: string;
  errorCode?: string;
  errorRetryable?: boolean;
  createdAt: Date;
  updatedAt: Date;
  completedAt?: Date;
}
