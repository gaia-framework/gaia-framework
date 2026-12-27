import type { ContextBudgetSnapshot, RunContextAdapter } from '../../ports/ai/llm/RunContextAdapter.js';
import type { RunApprovalProvider } from '../../models/runs/RunApproval.js';
import type { RunExecutionAuthority } from '../../models/runs/RunExecutionSettings.js';
import type { ToolRoundBudget } from './ToolRoundBudget.js';

export interface RunExecutionBinding {
  provider: RunApprovalProvider;
  model: string;
  codecVersion: number;
  transportIdentity?: string;
}

export interface RunExecutionInputBoundary {
  checkpointId: string;
  fingerprint: string;
}

/** Transient owner of a durable Run; never serialize this object into a snapshot. */
export interface RunExecutionSession {
  listMedia?(after?: string): Promise<unknown>;
  readMedia?(reference: string, pages?: readonly number[]): Promise<unknown>;
  /** One persisted changed-input recovery per rejected model round; no tool replay. */
  recoverRejectedContext?(): Promise<readonly unknown[]>;
  /** Register only canonical results after persistence, never model-supplied references. */
  retainToolResults?(results: readonly import('./RunToolResultContext.js').RetainedRunToolResult[]): void;
  /** Prepare the canonical input for an application provider before entering its adapter. */
  prepareExternalTurn<T>(binding: RunExecutionBinding, messages: T[], resuming: boolean): Promise<T[]>;
  getPreparedInput(): readonly unknown[];
  /** Captures a local admission failure even if a provider translates it into a generic error event. */
  readonly workspaceAdmissionError?: Error;
  /** Current outcome of an older queued start, verified against this Run's durable workspace. */
  readonly workspaceAdmissionNotice?: string;
  declinedWorkspaceStart?(checkpointId: string, providerCallId: string): string | undefined;
  readonly authority: RunExecutionAuthority;
  readonly toolRoundBudget: ToolRoundBudget;
  /** Identify canonical input rebuilt from a persisted subagent join observation. */
  setInputBoundary?(boundary: RunExecutionInputBoundary): void;
  /** Verify continuation ownership before replaying provider-bound tool approvals. */
  assertBinding?(binding: RunExecutionBinding): Promise<void>;

  prepareRequest<T>(
    binding: RunExecutionBinding,
    input: readonly T[],
    adapter?: RunContextAdapter<T>,
  ): Promise<T[]>;
}

export interface RunExecutionSessionFactory {
  create(input: {
    /** Set only by the execution engine for the isolated coding tool scope. */
    steeringConversation?: string;
    onContextUsage?: (usage: ContextBudgetSnapshot | null) => Promise<void>;
    onCompaction?: (state: 'compacting' | 'compacted' | 'skipped') => Promise<void>;
    authority: RunExecutionAuthority;
    userId: string;
    settings: import('../../models/runs/RunExecutionSettings.js').ResolvedRunExecutionSettings;
    signal: AbortSignal;
  }): Promise<RunExecutionSession>;
}
