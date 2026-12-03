import type { Knex } from 'knex';
import { isDeepStrictEqual } from 'node:util';
import type { RunApprovalCheckpoint, RunApprovalRequest, RunApprovalVoiceChildAuthority } from '../../../../domain/models/runs/RunApproval.js';
import type { VoiceDelegationRecord, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { VoiceTaskControl } from '../../../../domain/models/voice/VoiceTaskControl.js';
import type { StartRunInput } from '../../../../domain/services/runs/RunEngine.js';

type StoredRow = Record<string, unknown>;
const valid = (condition: unknown): void => {
  if (!condition) throw new Error('Voice child approval authority changed');
};
function decoded<T>(value: unknown): T {
  try {
    return (typeof value === 'string' ? JSON.parse(value) : value) as T;
  }
  catch {
    throw new Error('Voice child approval authority changed');
  }
}
async function lockRow(trx: Knex.Transaction, table: string, identity: Record<string, string | number>): Promise<StoredRow> {
  let query = trx(table).where(identity);

  if (!String(trx.client.config.client).includes('sqlite')) query = query.forUpdate();

  const row = await query.first<StoredRow>();

  valid(row);

  return row!;
}
function liveRun(run: StoredRow, userId: string): void {
  valid(run.userId === userId && ['queued', 'running'].includes(String(run.status)) && !run.cancelRequestedAt);
}
function expectedTarget(authority: RunApprovalVoiceChildAuthority) {
  return {
    runId: authority.childRunId,
    parentRunId: authority.parentRunId,
    rootRunId: authority.rootRunId,
    subagentId: authority.subagentId,
    conversationId: authority.childConversationId,
    admissionSequence: authority.admissionSequence
  };
}
async function currentSession(trx: Knex.Transaction, userId: string, authority: RunApprovalVoiceChildAuthority): Promise<void> {
  const row = await lockRow(trx, 'voice_sessions', {
    sessionId: authority.sessionId,
    userId,
    epoch: authority.epoch,
    generation: authority.generation
  });
  const session = decoded<VoiceSessionRecord>(row.state);

  valid(row.status === 'active' && row.conversationId === authority.conversationId
    && Number(row.leaseExpiresAt) > Date.now());
  valid(session?.status === 'active' && session.supportsSubagents === true
    && session.contextRevision === authority.contextRevision && session.conversationId === authority.conversationId);
  const taskRow = await lockRow(trx, 'voice_task_controls', { sessionId: authority.sessionId, userId, taskId: authority.taskId });
  const task = decoded<VoiceTaskControl>(taskRow.state);

  valid(task?.runId === authority.parentRunId && task.taskRevision === authority.taskRevision
    && task.state === 'active' && !task.hold && !task.holds?.length);
}
async function currentParent(trx: Knex.Transaction, userId: string, authority: RunApprovalVoiceChildAuthority): Promise<void> {
  // Decisions keep request -> checkpoint, then session -> task -> parent -> worker -> admission -> child.
  const parent = await lockRow(trx, 'runs', { id: authority.parentRunId });

  liveRun(parent, userId);
  valid(parent.conversationId === authority.conversationId && !parent.subagentId
    && (parent.rootRunId ?? parent.id) === authority.rootRunId);
  // Voice binding is immutable; execution-policy updates may independently replace this payload.
  const row = await trx('run_execution_snapshots').where({ runId: authority.parentRunId }).first<StoredRow>();
  const input = decoded<StartRunInput>(row?.payload);

  valid(input?.runId === authority.parentRunId && input.userId === userId && input.subagentCoordination
    && input.voice?.sessionId === authority.sessionId && input.voice.taskId === authority.taskId
    && (input.voice.taskRevision ?? 1) === authority.taskRevision);
}
async function currentAssignment(trx: Knex.Transaction, userId: string, authority: RunApprovalVoiceChildAuthority): Promise<void> {
  // Settlement and dispatch lock the worker before updating its admission or child Run.
  const worker = await lockRow(trx, 'subagents', { id: authority.subagentId, userId });

  valid(worker.lifecycle === 'open' && worker.currentRunId === authority.childRunId
    && worker.conversationId === authority.childConversationId);
  const admission = await lockRow(trx, 'subagent_admissions', { runId: authority.childRunId, userId });

  valid(admission.parentRunId === authority.parentRunId && admission.rootRunId === authority.rootRunId
    && admission.subagentId === authority.subagentId && admission.state === 'running'
    && Number(admission.sequence) === authority.admissionSequence);
  const child = await lockRow(trx, 'runs', { id: authority.childRunId });

  liveRun(child, userId);
  valid(child.parentRunId === authority.parentRunId && child.rootRunId === authority.rootRunId
    && child.subagentId === authority.subagentId && child.conversationId === authority.childConversationId);
}
function exactCalls(request: RunApprovalRequest, checkpoint: RunApprovalCheckpoint) {
  const requested = request.gatedToolCalls.map(call => ({
    providerCallId: call.providerCallId,
    toolName: call.toolName,
    toolArgumentsHash: call.toolArgumentsHash
  }));
  const gated = checkpoint.toolCalls.filter(call => call.approvalRequired).map(call => ({
    providerCallId: call.providerCallId,
    toolName: call.toolName,
    toolArgumentsHash: call.toolArgumentsHash
  }));

  valid(requested.length > 0 && requested.every(call => !!call.toolArgumentsHash) && isDeepStrictEqual(requested, gated));

  return requested;
}
async function currentOffer(trx: Knex.Transaction, authority: RunApprovalVoiceChildAuthority,
  request: RunApprovalRequest, checkpoint: RunApprovalCheckpoint, status: 'approved' | 'rejected'): Promise<void> {
  const row = await lockRow(trx, 'voice_delegations', { id: authority.parentDelegationId, sessionId: authority.sessionId });
  const parent = decoded<VoiceDelegationRecord>(row.delegation);

  valid(parent?.status === 'dispatched' && parent.runAdmitted === true && !parent.tentative
    && parent.runId === authority.parentRunId && (parent.taskId ?? parent.id) === authority.taskId
    && (parent.taskRevision ?? 1) === authority.taskRevision);
  const offer = parent.childApprovalOffers?.[request.id];

  valid(offer?.accepted === true && offer.voiceEligible === true && offer.requestId === request.id
    && offer.checkpointId === checkpoint.id && offer.fingerprint === authority.fingerprint);
  valid(offer?.epoch === authority.epoch && offer.generation === authority.generation
    && offer.contextRevision < authority.contextRevision && isDeepStrictEqual(offer.target, expectedTarget(authority))
    && isDeepStrictEqual(offer.toolCalls, exactCalls(request, checkpoint)));
  const decisionRow = await lockRow(trx, 'voice_delegations', { id: authority.decisionDelegationId, sessionId: authority.sessionId });
  const record = decoded<VoiceDelegationRecord>(decisionRow.delegation), decision = record?.approvalDecision;

  valid(record?.resolvedInput?.messageId === authority.messageId && record.resolvedInput.contextRevision === authority.contextRevision);
  valid(decision?.state === 'sent' && decision.requestId === request.id && decision.runId === authority.childRunId
    && decision.fingerprint === authority.fingerprint && decision.messageId === authority.messageId
    && decision.contextRevision === authority.contextRevision && decision.epoch === authority.epoch);
  valid(decision?.action === (status === 'approved' ? 'approve' : 'reject')
    && decision.parentTask?.taskId === authority.taskId && decision.parentTask.taskRevision === authority.taskRevision
    && isDeepStrictEqual(decision.childTarget, expectedTarget(authority)));
}

/** Read-only checks inside the canonical decision transaction; no voice metadata becomes audit payload. */
export async function assertVoiceChildApprovalAuthority(trx: Knex.Transaction, userId: string,
  authority: RunApprovalVoiceChildAuthority, request: RunApprovalRequest, checkpoint: RunApprovalCheckpoint,
  status: 'approved' | 'rejected'): Promise<void> {
  valid(request.runId === authority.childRunId && request.userId === userId
    && request.checkpointId === authority.checkpointId && checkpoint.id === authority.checkpointId
    && checkpoint.runId === request.runId && checkpoint.approvalRequestId === request.id && checkpoint.status !== 'consumed');
  await currentSession(trx, userId, authority);
  await currentParent(trx, userId, authority);
  await currentAssignment(trx, userId, authority);
  await currentOffer(trx, authority, request, checkpoint, status);
}
