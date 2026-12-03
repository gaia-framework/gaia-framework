import type { Message } from '../../../../domain/models/messages/Message.js';
import type { Run } from '../../../../domain/models/runs/Run.js';
import type { PendingRunApproval } from '../../../../domain/models/runs/RunApproval.js';
import type { VoiceDelegationRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceTaskControl, VoiceTaskHold } from '../../../../domain/models/voice/VoiceTaskControl.js';
import type { VoiceDelegationSession } from '../tasks/VoiceDelegationSession.js';
import type { VoiceChildPendingApproval } from '../tasks/VoiceTaskApprovalTargets.js';

export interface VoiceReviewTask {
  taskId: string;
  taskRevision: number;
  hold?: VoiceTaskHold;
  holds?: VoiceTaskHold[];
  controlState?: VoiceTaskControl['state'];
  run: Run | null;
  result?: string;
  pendingApproval?: PendingRunApproval;
  childPendingApprovals?: VoiceChildPendingApproval[];
  childApprovalsOmitted?: boolean;
  input: string;
}

/** Request IDs select one exact authority under the existing parent task. */
export function selectVoiceApproval(task: Pick<VoiceReviewTask, 'pendingApproval' | 'childPendingApprovals'> | undefined, requestId?: string): {
  approval: PendingRunApproval;
  child?: VoiceChildPendingApproval;
} | undefined {
  const candidates = [
    ...(task?.pendingApproval ? [{ approval: task.pendingApproval }] : []),
    ...(task?.childPendingApprovals ?? []).map(child => ({ approval: child.approval, child }))
  ].filter(candidate => candidate.approval.approvalRequestId === requestId);

  return candidates.length === 1 ? candidates[0] : undefined;
}

export interface VoicePreparedReview {
  liveSession: VoiceDelegationSession;
  session: VoiceDelegationSession;
  revision: number;
  capturedEntries: VoiceTranscriptEntry[];
  trigger: Message;
  records: VoiceDelegationRecord[];
  taskRecords: VoiceDelegationRecord[];
  tasks: VoiceReviewTask[];
  input: string;
  record: VoiceDelegationRecord;
}

export interface VoiceReviewPreparationContext {
  session: VoiceDelegationSession;
  reviewLeaseOwner?: string;
  latestTypedInput?: { messageId: string; revision: number };
  recovering: boolean;
}

/** Narrow orchestration operations; preparation cannot access connection or timer state. */
export interface VoiceReviewPreparationActions {
  releaseReviewHolds(record: VoiceDelegationRecord): Promise<void>;
  associateResolvedInput(
    session: VoiceDelegationSession,
    record: VoiceDelegationRecord,
    records: VoiceDelegationRecord[],
    messageId: string,
    revision: number
  ): Promise<boolean>;
  currentTaskRecords(records: VoiceDelegationRecord[]): VoiceDelegationRecord[];
}

export type VoiceReviewPreparationResult =
  | { kind: 'ready'; review: VoicePreparedReview }
  | { kind: 'handled' }
  | { kind: 'not_ready' };
