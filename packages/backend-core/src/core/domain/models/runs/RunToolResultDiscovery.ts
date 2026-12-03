import type { RunToolCallCheckpoint, RunToolCallExecutionResult } from './RunApproval.js';

export const RUN_TOOL_RESULT_CHECKPOINT_SCAN_LIMIT = 20;
export const RUN_TOOL_RESULT_CALL_SCAN_LIMIT = 200;

export interface RunToolResultListOptions {
  cursor?: string;
  limit?: number;
}

export interface RunToolResultListPosition {
  checkpointId: string;
  callOffset: number;
  /** Fixed upper bound so listing calls cannot extend their own pagination. */
  throughCheckpointId: string;
}

export interface RunToolResultCheckpointPage {
  throughCheckpointId: string | null;
  checkpoints: Array<{
    checkpointId: string;
    callOffset: number;
    callCount: number;
    calls: Array<Pick<RunToolCallCheckpoint, 'providerCallId' | 'toolName' | 'executionStatus'>>;
  }>;
}

export interface RunToolResultListPage {
  results: Array<{
    runId: string;
    checkpointId: string;
    providerCallId: string;
    toolName: string;
    executionStatus: RunToolCallExecutionResult['executionStatus'];
  }>;
  /** Continue even after an empty page; absence means this bounded listing is complete. */
  nextCursor?: string;
}
