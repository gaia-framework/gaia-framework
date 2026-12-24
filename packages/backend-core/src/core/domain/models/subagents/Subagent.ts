import type { ContextScope } from '../projects/ContextScope.js';
import type { LLMSettings } from '../llms/LLMSettings.js';
import type { ContentItem, Message } from '../messages/Message.js';
import type { ToolReference } from '../tools/ToolReference.js';
import type { RunTraceIdentity } from '../../ports/services/runs/RunTraceContext.js';

export type SubagentLifecycle = 'open' | 'closing' | 'closed';

/** Authorized, immutable defaults, captured before the child Conversation is created. */
export interface SubagentConfiguration {
  contextScope?: ContextScope;
  traceContext?: RunTraceIdentity;
  model: string;
  settings?: LLMSettings;
  tools: ToolReference[];
  instructions: string;
  teamMessaging?: boolean;
  teamWorkspace?: boolean;
  teamClaimCount?: number;
  teamRequestLimit?: number;
  teamLeadRequestReserve?: number;
}

export interface Subagent {
  id: string;
  name: string;
  userId: string;
  /** Immutable originating Run; assignments carry their own current lineage. */
  parentRunId: string;
  parentConversationId?: string;
  rootRunId: string;
  conversationId: string;
  assistantId?: string;
  configuration: SubagentConfiguration;
  lifecycle: SubagentLifecycle;
  revision: number;
  currentRunId?: string;
  latestRunId?: string;
  createdAt: Date;
  updatedAt: Date;
  closedAt?: Date;
}

export type SubagentAdmissionState = 'queued' | 'dispatching' | 'running' | 'settled';

/** This durable FIFO is also the dispatch outbox. runId is stable across retries. */
export interface SubagentAdmission {
  runId: string;
  subagentId: string;
  userId: string;
  parentRunId?: string;
  rootRunId?: string;
  configuration?: SubagentConfiguration;
  sequence: number;
  content: ContentItem[];
  idempotencyKey: string;
  requestHash: string;
  state: SubagentAdmissionState;
  createdAt: Date;
  updatedAt: Date;
  settledAt?: Date;
}

export interface SubagentLimits {
  maxTotal: number | null;
  maxConcurrent: number;
  maxDepth: number;
  maxRequests?: number | null;
  maxReservedOutputTokens?: number | null;
  maxAdmissions?: number | null;
  maxTaskDurationMs?: number | null;
  deadlineAt?: number | null;
  maxReservedInputTokens?: number | null;
  maxReservedCostMicroUnits?: number | null;
}

export interface SubagentWait {
  userId: string;
  parentRunId: string;
  childRunIds: string[];
  reason?: 'tool_wait' | 'join';
  matchMode?: 'any' | 'all';
  checkpointId?: string;
  decisionRevision?: number;
  createdAt: Date;
  timeoutAt?: Date;
}

export interface SubagentCompletion {
  eventId: string;
  message: Message<ContentItem>;
}

export type SubagentFinalization =
  | { kind: 'join'; childRunIds: string[] }
  | { kind: 'needs_decision'; revision: number; observation: string }
  | { kind: 'sealed'; completion?: SubagentCompletion };

export type RecoverableSubagentFinalization =
  | { kind: 'needs_decision'; revision: number; observation: string; completion: SubagentCompletion }
  | { kind: 'sealed'; completion: SubagentCompletion };

export interface SubagentWaitRequest {
  userId: string;
  parentRunId: string;
  subagentIds: readonly string[];
  matchMode: 'any' | 'all';
  invocationId?: string;
}

/** Keep only delivery metadata here. The checkpoint owns the full canonical tool output. */
export interface SubagentWaitDelivery {
  childRunIds: string[];
  pendingChildRunIds: string[];
  observationIds: string[];
  hasMore: boolean;
  reports: boolean;
  boardRevision?: number;
}

export interface SubagentWaitSelection {
  childRunIds: string[];
  pendingChildRunIds: string[];
  settledChildRunIds: string[];
  hasMore: boolean;
  boardRevision?: number;
  delivery?: SubagentWaitDelivery;
}

export class SubagentStateError extends Error {
  constructor(public readonly code: 'not_found' | 'closed' | 'parent_closed' | 'idempotency_conflict' | 'total_limit' | 'depth_limit' | 'budget_exhausted' | 'budget_capacity_unknown' | 'budget_pricing_unknown' | 'budget_revision_conflict') {
    super(`Subagent operation rejected: ${code}`);
    this.name = 'SubagentStateError';
  }
}
