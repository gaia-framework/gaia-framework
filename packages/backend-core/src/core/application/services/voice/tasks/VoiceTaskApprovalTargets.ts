import { isDeepStrictEqual } from 'node:util';
import type { RunAppService } from '../../runs/RunAppService.js';
import type { SubagentRepository } from '../../../../domain/ports/repositories/subagents/SubagentRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceChildApprovalTarget, VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { PendingRunApproval } from '../../../../domain/models/runs/RunApproval.js';
import type { VoiceDelegationSession } from './VoiceDelegationSession.js';

export interface VoiceChildPendingApproval {
  target: VoiceChildApprovalTarget;
  workerName: string;
  approval: PendingRunApproval;
}

/** Projects current owned assignments only; it cannot admit work or record a decision. */
export class VoiceTaskApprovalTargets {
  constructor(
    private readonly repository: VoiceSessionRepository,
    private readonly runs: RunAppService,
    private readonly workers?: SubagentRepository
  ) { }

  async children(session: VoiceDelegationSession, parent: VoiceDelegationRecord): Promise<{
    approvals: VoiceChildPendingApproval[];
    omitted: boolean;
  }> {
    const approvals: VoiceChildPendingApproval[] = [];

    if (!this.workers || session.identity.supportsSubagents !== true || !await this.currentParent(session, parent))
      return { approvals, omitted: false };

    let cursor: string | undefined;
    const cursors = new Set<string>();
    // This bounds review context only, never task execution or admission.
    for (let page = 0; page < 4; page++) {
      const result = await this.workers.listAdmissionPage({
        userId: session.identity.userId,
        parentRunId: parent.runId,
        pendingOnly: true,
        limit: 100,
        ...(cursor ? { cursor } : {})
      });

      for (const admission of result.items) {
        if (admission.state !== 'running') continue;

        const candidate = await this.child(session, parent, admission.runId);

        if (candidate) approvals.push(candidate);

        if (approvals.length === 16) return { approvals, omitted: true };
      }

      if (!result.nextCursor) return { approvals, omitted: false };

      if (cursors.has(result.nextCursor)) return { approvals, omitted: true };

      cursor = result.nextCursor;
      cursors.add(cursor);
    }

    return { approvals, omitted: true };
  }

  async refresh(session: VoiceDelegationSession, parent: VoiceDelegationRecord, captured: VoiceChildPendingApproval): Promise<VoiceChildPendingApproval | undefined> {
    const fresh = await this.child(session, parent, captured.target.runId);

    return fresh && isDeepStrictEqual(fresh.target, captured.target) ? fresh : undefined;
  }

  async selectionCurrent(session: VoiceDelegationSession, parent: VoiceDelegationRecord, captured: {
    pendingApproval?: PendingRunApproval; childPendingApprovals?: VoiceChildPendingApproval[]; childApprovalsOmitted?: boolean;
  }): Promise<boolean> {
    const current = (await this.repository.delegations(session.identity.sessionId, session.identity.userId))
      .find(record => record.id === parent.id && record.runId === parent.runId
        && (record.taskId ?? record.id) === (parent.taskId ?? parent.id) && (record.taskRevision ?? 1) === (parent.taskRevision ?? 1));

    if (!current || captured.childApprovalsOmitted || !await this.currentParent(session, current)) return false;

    const [approval, children] = await Promise.all([
      this.runs.getPendingRunApproval(parent.runId, session.identity.userId), this.children(session, current)
    ]);
    const own = approval?.status === 'pending' ? approval : undefined;
    const known = captured.childPendingApprovals ?? [];

    if (children.omitted || children.approvals.length + (own ? 1 : 0) < 2
      || !isDeepStrictEqual(own, captured.pendingApproval) || children.approvals.length !== known.length) return false;

    if (!known.every(child => children.approvals.some(fresh => isDeepStrictEqual(fresh, child)))) return false;

    return await this.currentParent(session, current);
  }

  async currentParent(session: VoiceDelegationSession, parent: VoiceDelegationRecord, withoutHolds = false): Promise<boolean> {
    const [run, control] = await Promise.all([
      this.runs.getRun(parent.runId, session.identity.userId),
      this.repository.taskControl(session.identity.sessionId, session.identity.userId, parent.taskId ?? parent.id)
    ]);

    return parent.status === 'dispatched' && parent.runAdmitted === true && !parent.tentative
      && !!run && run.id === parent.runId && run.userId === session.identity.userId
      && run.conversationId === session.identity.conversationId && ['queued', 'running'].includes(run.status)
      && !run.cancelRequestedAt && !!control && control.state === 'active' && control.runId === run.id
      && control.taskRevision === (parent.taskRevision ?? 1)
      && (!withoutHolds || !(control.holds?.length || control.hold));
  }

  private async child(session: VoiceDelegationSession, parent: VoiceDelegationRecord, runId: string): Promise<VoiceChildPendingApproval | undefined> {
    if (!this.workers || session.identity.supportsSubagents !== true || !await this.currentParent(session, parent)) return;

    const userId = session.identity.userId;
    const [admission, run, root] = await Promise.all([
      this.workers.getAdmission(userId, runId), this.runs.getRun(runId, userId), this.runs.getRun(parent.runId, userId)
    ]);

    if (!admission || !run || !root || admission.runId !== run.id || admission.userId !== userId
      || admission.parentRunId !== parent.runId || admission.rootRunId !== (root.rootRunId ?? root.id)
      || admission.state !== 'running' || run.userId !== userId || !['queued', 'running'].includes(run.status)
      || run.cancelRequestedAt || run.parentRunId !== parent.runId || run.rootRunId !== admission.rootRunId
      || run.subagentId !== admission.subagentId) return;

    const worker = await this.workers.get(userId, admission.subagentId);

    if (!worker || worker.userId !== userId || worker.id !== admission.subagentId || worker.lifecycle !== 'open'
      || worker.currentRunId !== run.id || worker.conversationId !== run.conversationId) return;

    const approval = await this.runs.getPendingRunApproval(run.id, userId);

    if (!approval || approval.status !== 'pending') return;

    return {
      target: {
        runId: run.id,
        parentRunId: parent.runId,
        rootRunId: admission.rootRunId,
        subagentId: worker.id,
        conversationId: run.conversationId,
        admissionSequence: admission.sequence
      },
      workerName: worker.name,
      approval
    };
  }
}
