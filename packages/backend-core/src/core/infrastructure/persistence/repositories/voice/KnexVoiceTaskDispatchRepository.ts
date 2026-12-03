import { voiceCaptionGroup } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import type { VoiceTaskDispatchLease, VoiceTaskDispatchRepository } from '../../../../domain/ports/repositories/voice/VoiceTaskDispatchRepository.js';
import type { VoiceDelegationRecord, VoiceIdentity, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import { lockVoiceTask } from './VoiceTaskControlPersistence.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';

function decode<T>(value: string | T): T {
  return typeof value === 'string' ? JSON.parse(value) as T : value;
}

const leaseMs = 60_000;

@injectable()
export class KnexVoiceTaskDispatchRepository implements VoiceTaskDispatchRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  async claim(
    identity: VoiceIdentity,
    delegationId: string,
    token: string,
    now: number
  ): Promise<VoiceTaskDispatchLease | undefined> {
    return this.db.transaction(async trx => {
      const session = await this.lockSession(trx, identity);

      if (!session)
        return undefined;

      let query = trx('voice_task_dispatches as dispatch').join('voice_delegations as task', 'task.id', 'dispatch.delegationId')
        .where({
          'dispatch.delegationId': delegationId,
          'task.status': 'claimed',
          'task.sessionId': identity.sessionId
        })
        .whereIn('dispatch.state', ['pending', 'leased']).where('dispatch.leaseExpiresAt', '<=', now)
        .where('dispatch.nextAttemptAt', '<=', now);

      if (!String(trx.client.config.client).includes('sqlite'))
        query = query.forUpdate();

      const row = await query.first('task.delegation', 'dispatch.attempts');

      if (!row)
        return undefined;

      const updated = await trx('voice_task_dispatches').where({ delegationId })
        .where('leaseExpiresAt', '<=', now).update({
          state: 'leased',
          leaseToken: token,
          leaseExpiresAt: now + leaseMs,
          attempts: Number(row.attempts) + 1
        });

      if (!updated)
        return undefined;

      return {
        token,
        identity: session,
        tools: session.tools,
        delegation: decode<VoiceDelegationRecord>(row.delegation),
        attempts: Number(row.attempts) + 1
      };
    });
  }

  async withdrawChangedCaption(lease: VoiceTaskDispatchLease): Promise<VoiceDelegationRecord | undefined> {
    return this.db.transaction(async trx => {
      const session = await this.lockSession(trx, lease.identity);
      if (!session) return undefined;

      const row = await trx('voice_delegations').where({
        id: lease.delegation.id, sessionId: session.sessionId, status: 'claimed'
      }).first('delegation', 'revision');
      if (!row) return undefined;

      const previous = decode<VoiceDelegationRecord>(row.delegation);
      if (!previous.firstToolProposal || previous.runAdmitted || previous.runId !== lease.delegation.runId
        || !previous.triggerMessageId) return undefined;

      // Removing the owned outbox row lets a newly reviewed request enqueue the same reserved Run ID.
      const removed = await trx('voice_task_dispatches').where({
        delegationId: previous.id, leaseToken: lease.token, state: 'leased'
      }).del();
      if (!removed) return undefined;

      const reviewable = session.status === 'active' && session.epoch === previous.epoch;
      const record: VoiceDelegationRecord = {
        id: previous.id, sessionId: session.sessionId, epoch: previous.epoch, runId: previous.runId,
        taskId: previous.taskId, taskRevision: previous.taskRevision, createdAt: previous.createdAt,
        providerDelegationId: previous.providerDelegationId, offsetMs: previous.offsetMs,
        triggerMessageId: previous.triggerMessageId, changedCaptionMessageId: previous.triggerMessageId,
        changedCaptionGroup: voiceCaptionGroup(previous.firstToolProposal),
        status: reviewable ? 'awaiting_context' : 'completed', reviewScope: 'delegated_request',
        revision: Number(row.revision) + 1, contextRevision: session.contextRevision,
        runAdmitted: false, resultDelivered: !reviewable,
        requestContext: previous.requestContext && {
          id: previous.id, revision: previous.requestContext.revision + 1, state: 'resolved',
          summary: 'The caption changed before the task started.', evidence: [],
          originMessageId: previous.triggerMessageId, lastReviewedInputRevision: previous.contextRevision
        }
      };

      const changed = await trx('voice_delegations').where({ id: record.id, status: 'claimed', revision: row.revision })
        .update({ status: record.status, revision: record.revision, requestState: record.requestContext?.state ?? null,
          requestReviewPending: false, delegation: JSON.stringify(record) });
      if (!changed) throw new VoiceStateConflictError('task_revision');

      // Only the untouched control created by this admission can be retired.
      const taskId = previous.taskId ?? previous.id;
      const task = await lockVoiceTask(trx, session.sessionId, taskId, session.userId);
      if (task?.runId === previous.runId && task.revision === 0)
        await trx('voice_task_controls').where({ sessionId: session.sessionId, userId: session.userId, taskId, revision: 0 }).del();

      return record;
    });
  }

  async renew(lease: VoiceTaskDispatchLease, now: number): Promise<boolean> {
    return (await this.db('voice_task_dispatches').where({
      delegationId: lease.delegation.id,
      leaseToken: lease.token,
      state: 'leased'
    }).where('leaseExpiresAt', '>', now).update({ leaseExpiresAt: now + leaseMs })) === 1;
  }

  async complete(
    lease: VoiceTaskDispatchLease,
    status: 'dispatched' | 'completed' | 'failed'
  ): Promise<VoiceDelegationRecord | undefined> {
    return this.db.transaction(async trx => {
      if (!await this.lockSession(trx, lease.identity))
        return undefined;

      const updated = await trx('voice_task_dispatches').where({
        delegationId: lease.delegation.id,
        leaseToken: lease.token,
        state: 'leased'
      }).update({
        state: 'done',
        leaseToken: null,
        leaseExpiresAt: 0,
        lastErrorCode: null
      });

      if (!updated)
        return undefined;

      const row = await trx('voice_delegations').where({ id: lease.delegation.id }).first();

      if (!row || row.status !== 'claimed')
        return undefined;

      const record = {
        ...decode<VoiceDelegationRecord>(row.delegation),
        status,
        runAdmitted: true,
        revision: Number(row.revision) + 1
      };

      if (record.requestContext)
        record.requestContext = { ...record.requestContext, state: 'admitted', revision: record.requestContext.revision + 1 };

      const changed = await trx('voice_delegations').where({ id: row.id, revision: row.revision, status: 'claimed' })
        .update({
          status,
          revision: record.revision,
          requestState: record.requestContext?.state ?? null,
          delegation: JSON.stringify(record)
        });

      if (!changed)
        throw new VoiceStateConflictError('task_revision');

      return record;
    });
  }

  async fail(lease: VoiceTaskDispatchLease, code: string, retryAt: number, terminal: boolean): Promise<void> {
    await this.db.transaction(async trx => {
      if (!await this.lockSession(trx, lease.identity))
        return;

      const updated = await trx('voice_task_dispatches').where({
        delegationId: lease.delegation.id,
        leaseToken: lease.token,
        state: 'leased'
      }).update({
        state: terminal ? 'failed' : 'pending',
        leaseToken: null,
        leaseExpiresAt: 0,
        nextAttemptAt: retryAt,
        lastErrorCode: code
      });

      if (!updated || !terminal)
        return;

      const row = await trx('voice_delegations').where({ id: lease.delegation.id, status: 'claimed' }).first();

      if (!row)
        return;

      const record = {
        ...decode<VoiceDelegationRecord>(row.delegation),
        status: 'failed',
        dispatchErrorCode: code,
        revision: Number(row.revision) + 1
      };

      if (record.requestContext)
        record.requestContext = {
          ...record.requestContext,
          state: 'needs_attention',
          revision: record.requestContext.revision + 1,
          summary: 'This task could not be started. Review its details before requesting another attempt.'
        };

      await trx('voice_delegations').where({ id: row.id, revision: row.revision, status: 'claimed' })
        .update({
          status: 'failed',
          revision: record.revision,
          requestState: record.requestContext?.state ?? null,
          delegation: JSON.stringify(record)
        });
    });
  }

  private async lockSession(trx: Knex.Transaction, identity: VoiceIdentity): Promise<VoiceSessionRecord | undefined> {
    let query = trx('voice_sessions').where({ sessionId: identity.sessionId, userId: identity.userId });

    if (!String(trx.client.config.client).includes('sqlite'))
      query = query.forUpdate();

    const row = await query.first('state');

    return row ? decode<VoiceSessionRecord>(row.state) : undefined;
  }
}
