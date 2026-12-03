import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import type { VoiceToolOperation, VoiceToolOperationAuthority, VoiceToolOperationRepository } from '../../../../domain/ports/repositories/voice/VoiceToolOperationRepository.js';
import { randomUUID } from 'node:crypto';
import { voiceCaptionGroup, type VoiceFirstToolProposal } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { VoiceDelegationRecord } from '../../../../domain/models/voice/VoiceSession.js';
import { readVoiceProposalSource } from './VoiceProposalSource.js';
import { lockVoiceTask, saveVoiceTask } from './VoiceTaskControlPersistence.js';
import { VoiceContextSuspended } from '../../../../domain/errors/VoiceContextSuspended.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';

@injectable()
export class KnexVoiceToolOperationRepository implements VoiceToolOperationRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  private async reviewChangedSource(trx: Knex.Transaction,
    authority: VoiceToolOperationAuthority, proposal: VoiceFirstToolProposal) {
    const { current, session, revisionKey } = await readVoiceProposalSource(trx, authority.sessionId, authority.userId, proposal);
    if (current) return;

    const task = await lockVoiceTask(trx, authority.sessionId, authority.taskId, authority.userId);
    if (!session || session.status !== 'active' || !task || task.runId !== authority.runId || proposal.runId !== task.runId
      || task.taskRevision !== authority.taskRevision || task.state !== 'active')
      throw new AppError(409, 'The voice task has changed.', { code: 'voice_task_superseded' });

    const providerDelegationId = 'gaia-context:caption:' + proposal.runId + ':' + revisionKey;
    const key = { sessionId: session.sessionId, epoch: session.epoch, providerDelegationId };
    const previous = await trx('voice_delegations').where(key).first('id');

    if (previous) {
      // This review and its hold were inserted together. Only the fenced review or
      // a task transition can remove the hold. Redispatch can precede the final review write.
      const holds = task.holds ?? (task.hold ? [task.hold] : []);
      const hold = holds.find(item => item.id === 'review:' + previous.id && item.evidenceId === previous.id);
      return hold ? new VoiceContextSuspended(task.taskId, hold.id, hold.question) : undefined;
    }

    const id = randomUUID();
    const review: VoiceDelegationRecord = {
      ...key, id, runId: randomUUID(), offsetMs: 0, status: 'awaiting_context', resultDelivered: false,
      contextRevision: session.contextRevision, changedCaptionMessageId: proposal.messageId, triggerMessageId: proposal.messageId,
      changedCaptionGroup: voiceCaptionGroup(proposal),
      reviewScope: 'existing_work', requestReviewPending: true, createdAt: Date.now()
    };
    await trx('voice_delegations').insert({ ...key, id, runId: review.runId, status: review.status,
      requestReviewPending: true, delegation: JSON.stringify(review) });

    const hold = { id: 'review:' + id, evidenceId: id, kind: 'review_pending' as const, question: 'The spoken request changed before the tool ran.' };
    const holds = task.holds ?? (task.hold ? [task.hold] : []);
    await saveVoiceTask(trx, { ...task, holds: [...holds, hold], hold: task.hold ?? hold });

    return new VoiceContextSuspended(task.taskId, hold.id, hold.question);
  }

  async assertProposalCurrent(authority: VoiceToolOperationAuthority, proposal: VoiceFirstToolProposal): Promise<void> {
    const hold = await this.db.transaction(trx => this.reviewChangedSource(trx, authority, proposal));
    if (hold) throw hold;
  }

  async claim(operation: VoiceToolOperation, proposal?: VoiceFirstToolProposal): Promise<boolean> {
    const result = await this.db.transaction(async trx => {
      if (proposal) {
        const hold = await this.reviewChangedSource(trx, operation, proposal);
        if (hold) return hold;
      }
      const task = await lockVoiceTask(trx, operation.sessionId, operation.taskId, operation.userId);

      if (!task || task.taskRevision !== operation.taskRevision || task.runId !== operation.runId
        || task.state !== 'active')
        throw new AppError(409, 'The voice task has changed.', { code: 'voice_task_superseded' });
      if (task.hold)
        throw new VoiceContextSuspended(task.taskId, task.hold.id, task.hold.question);
      if (task.reconcilesRunIds.length && await trx('voice_tool_operations').where({ userId: operation.userId })
        .whereIn('runId', task.reconcilesRunIds).whereIn('state', ['started', 'uncertain']).first('id'))
        throw new AppError(409, 'An earlier operation needs reconciliation.', { code: 'voice_operation_recovery_required' });

      const inserted = await trx('voice_tool_operations').insert(operation)
        .onConflict(['runId', 'providerCallId']).ignore().returning('id');

      return inserted.length === 1;
    });
    // Commit the hold and its ordinary review before the engine parks the Run.
    if (result instanceof VoiceContextSuspended) throw result;
    return result;
  }

  async finish(id: string, state: 'completed' | 'uncertain' | 'not_executed'): Promise<void> {
    const updated = await this.db('voice_tool_operations').where({ id, state: 'started' })
      .update({ state, updatedAt: this.db.fn.now() });

    if (!updated)
      throw new Error('Voice operation claim no longer exists or is already finalized');
  }

  async list(runId: string, userId: string): Promise<VoiceToolOperation[]> {
    return this.db('voice_tool_operations').where({ runId, userId })
      .select('id', 'sessionId', 'userId', 'runId', 'taskId', 'taskRevision', 'providerCallId', 'functionName', 'state');
  }
}
