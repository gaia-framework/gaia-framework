import type {
  VoiceDelegationRecord, VoiceIdentity, VoiceRecordingSegment, VoiceSessionRecord,
  VoiceTranscriptEntry, VoiceTranscriptFragment, VoiceTranscriptUpdate, VoiceChildApprovalOffer
} from '../../../models/voice/VoiceSession.js';
import type { VoiceTaskControl, VoiceTaskHold } from '../../../models/voice/VoiceTaskControl.js';

export interface VoiceSessionRepository {
  hasActiveCall?(userId: string, now: number, exceptSession?: string): Promise<boolean>;
  /** Atomically consume source evidence and persist the canonical request/dispatch intent. */
  applyRequestReview(
    identity: VoiceIdentity,
    review: VoiceDelegationRecord,
    request: VoiceDelegationRecord
  ): Promise<void>;
  /** Commit request evidence and advance dispatched tasks to the same reviewed revision. */
  applyRequestReviewAndAdvance?(
    identity: VoiceIdentity,
    review: VoiceDelegationRecord,
    request: VoiceDelegationRecord,
    reviewedContextRevision: number
  ): Promise<void>;
  commitRequestCommand(
    identity: VoiceIdentity,
    requestId: string,
    command: VoiceDelegationRecord
  ): Promise<VoiceDelegationRecord>;
  leaseReview(identity: VoiceIdentity, owner: string, now: number): Promise<boolean>;
  renewReview(identity: VoiceIdentity, owner: string, now: number): Promise<boolean>;
  releaseReview(sessionId: string, owner: string): Promise<void>;
  cancelTaskRun(sessionId: string, userId: string, taskId: string, runId: string): Promise<void>;
  taskControl(sessionId: string, userId: string, taskId: string): Promise<VoiceTaskControl | undefined>;
  setTaskHold(
    identity: VoiceIdentity,
    taskId: string,
    taskRevision: number,
    hold: VoiceTaskHold | null,
    expectedHoldId?: string,
    reviewedCaption?: VoiceDelegationRecord
  ): Promise<void>;
  create(record: VoiceSessionRecord): Promise<void>;
  find(sessionId: string, userId: string): Promise<VoiceSessionRecord | undefined>;
  listByConversation(conversationId: string, userId: string, before?: string, pendingOnly?: boolean): Promise<VoiceSessionRecord[]>;
  wasDeleted(sessionId: string): Promise<boolean>;
  update(record: VoiceSessionRecord): Promise<boolean>;
  replace(sessionId: string, userId: string, ownerId: string, now: number): Promise<VoiceSessionRecord | undefined>;
  saveEpoch(identity: VoiceIdentity, providerSessionId: string): Promise<void>;
  appendFragment(
    identity: VoiceIdentity,
    fragment: VoiceTranscriptFragment,
    entry: VoiceTranscriptEntry
  ): Promise<boolean>;
  appendFragments(identity: VoiceIdentity, updates: VoiceTranscriptUpdate[]): Promise<boolean>;
  entries(sessionId: string, userId: string, options?: { includeMessageSequence?: boolean }): Promise<VoiceTranscriptEntry[]>;
  recordings(sessionId: string, userId: string): Promise<VoiceRecordingSegment[]>;
  mediaFinalizationOwned(sessionId: string, generation: number, now: number): Promise<boolean>;
  saveRecording(identity: VoiceIdentity, segment: VoiceRecordingSegment): Promise<void>;
  claimDelegation(identity: VoiceIdentity, delegation: VoiceDelegationRecord): Promise<boolean>;
  claimImageReceipt(
    identity: VoiceIdentity,
    delegationId: string,
    receipt: NonNullable<VoiceDelegationRecord['imageReceipt']>
  ): Promise<boolean>;
  /** Protocol receipts and review progress merge into current persisted records under the session fence. */
  acknowledgeDelegation(identity: VoiceIdentity, commandId: string): Promise<void>;
  advanceDelegationReview(identity: VoiceIdentity, contextRevision: number): Promise<void>;
  claimApprovalOffer(
    identity: VoiceIdentity,
    delegation: VoiceDelegationRecord,
    offer: NonNullable<VoiceDelegationRecord['approvalOffer']>
  ): Promise<boolean>;
  claimChildApprovalOffer(identity: VoiceIdentity, parent: VoiceDelegationRecord, offer: VoiceChildApprovalOffer): Promise<boolean>;
  /** Claims sent intent under the current parent task and exact acknowledged child offer. */
  claimChildApprovalDecision(identity: VoiceIdentity, parent: VoiceDelegationRecord,
    review: VoiceDelegationRecord, offer: VoiceChildApprovalOffer): Promise<boolean>;
  /** Semantic compare-and-swap; preserves concurrent protocol receipts and monotonic review progress. */
  updateDelegation(
    identity: VoiceIdentity,
    delegation: VoiceDelegationRecord,
    options?: { requireCurrentTask?: boolean }
  ): Promise<void>;
  delegations(sessionId: string, userId: string): Promise<VoiceDelegationRecord[]>;
  expire(now: number): Promise<number>;
  recoveryCandidates(now: number, afterSessionId: string, limit: number): Promise<VoiceSessionRecord[]>;
}
