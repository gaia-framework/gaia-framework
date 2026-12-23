import type { RunDiagnosticSink } from '../../../../domain/ports/services/runs/RunDiagnosticSink.js';
import { mayCaptureIdentity } from '../identity/IdentityCapturePolicy.js';
import type { ConfigService } from '@gaia-framework/config';
import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { admitSpokenSession, finishSpokenEntries, stageSpokenEntries } from '../memory/MemorySourceAdmission.js';
import { announceMemoryWork } from '../memory/MemoryWorkNotification.js';
import { inject, injectable, optional } from 'inversify';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type {
  VoiceDelegationRecord, VoiceIdentity, VoiceRecordingSegment, VoiceSessionRecord,
  VoiceTranscriptEntry, VoiceTranscriptFragment, VoiceTranscriptUpdate, VoiceChildApprovalOffer
} from '../../../../domain/models/voice/VoiceSession.js';
import type { MediaReferenceRecorder } from '../media/KnexMediaReferenceRecorder.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';
import { VoiceRequestConflictError } from '../../../../domain/errors/VoiceRequestConflictError.js';
import type { VoicePendingRequest } from '../../../../domain/models/voice/VoiceRequestContext.js';
import type { VoiceTaskControl, VoiceTaskHold } from '../../../../domain/models/voice/VoiceTaskControl.js';
import { lockVoiceTask, saveVoiceTask, synchronizeVoiceTask } from './VoiceTaskControlPersistence.js';

function json<T>(value: T | string): T {
  return typeof value === 'string' ? JSON.parse(value) as T : value;
}

// Lock task IDs in the same UTF-16 order on every worker, regardless of its locale.
function compareTaskIds(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function fence(identity: VoiceIdentity) {
  return {
    sessionId: identity.sessionId,
    userId: identity.userId,
    epoch: identity.epoch,
    generation: identity.generation
  };
}

function row(record: VoiceSessionRecord) {
  return {
    ...fence(record),
    conversationId: record.conversationId,
    ownerId: record.ownerId,
    leaseExpiresAt: record.leaseExpiresAt,
    status: record.status,
    state: JSON.stringify(record)
  };
}

function requestProjection(record: VoiceDelegationRecord): VoicePendingRequest | undefined {
  const request = record.requestContext;

  return request ? {
    id: request.id,
    revision: request.revision,
    state: request.state,
    summary: request.summary,
    question: request.question,
    ...(request.originMessageId ? { originMessageId: request.originMessageId } : {}),
    ...(request.displayName ? { displayName: request.displayName } : {}),
    ...(record.runAdmitted === true ? { runId: record.runId } : {})
  } : undefined;
}

/** Revision fences for each task whose result a consecutive readback correction depends on. */
function readbackLineage(records: VoiceDelegationRecord[], source: VoiceDelegationRecord, revision?: number) {
  const revisions = new Map<string, number>();
  const byId = new Map(records.map(record => [record.id, record]));
  while (source.runAdmitted && revision !== undefined) {
    const id = source.taskId ?? source.id;
    if (revisions.has(id)) break;
    revisions.set(id, revision);
    if (source.reviewScope === 'delegated_request') return revisions;

    const parent = source.continuation && byId.get(source.continuation.delegationId);
    if (!parent || source.requestContext?.followUpTaskId !== (parent.taskId ?? parent.id)) break;

    revision = source.continuation?.taskRevision;
    source = parent;
  }
  throw new VoiceStateConflictError('task_revision');
}

@injectable()
export class KnexVoiceSessionRepository implements VoiceSessionRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MediaReferenceRecorder) private readonly references: MediaReferenceRecorder,
    @inject(CoreTypes.ConfigService) @optional() private readonly config?: ConfigService,
    @inject(CoreTypes.RunDiagnosticSink) @optional() private readonly diagnostics?: RunDiagnosticSink,
  ) { }

  private get learnSpeech(): boolean {
    return !!(this.config?.getOptionalBoolean('memory.consolidation.enabled') || this.config?.getOptionalBoolean('adaptiveIdentity.enabled'));
  }

  async taskControl(sessionId: string, userId: string, taskId: string): Promise<VoiceTaskControl | undefined> {
    const found = await this.db('voice_task_controls').where({ sessionId, userId, taskId }).first('state');

    return found ? json<VoiceTaskControl>(found.state) : undefined;
  }

  async leaseReview(identity: VoiceIdentity, owner: string, now: number): Promise<boolean> {
    return this.mutate(identity, async trx => {
      const lease = {
        sessionId: identity.sessionId,
        generation: identity.generation,
        owner,
        expiresAt: now + 30_000
      };

      const claimed = await trx('voice_review_leases').insert(lease).onConflict('sessionId').merge()
        .where('voice_review_leases.owner', owner)
        .orWhereNot('voice_review_leases.generation', identity.generation)
        .orWhere('voice_review_leases.expiresAt', '<=', now)
        .returning('sessionId');

      return claimed.length === 1;
    });
  }

  async renewReview(identity: VoiceIdentity, owner: string, now: number): Promise<boolean> {
    // A delayed heartbeat must never recreate a released lease or reclaim an expired one.
    return this.mutate(identity, async trx => Boolean(await trx('voice_review_leases')
      .where({ sessionId: identity.sessionId, generation: identity.generation, owner })
      .andWhere('expiresAt', '>', now).update({ expiresAt: now + 30_000 })));
  }

  async releaseReview(sessionId: string, owner: string): Promise<void> {
    await this.db('voice_review_leases').where({ sessionId, owner }).delete();
  }

  async cancelTaskRun(sessionId: string, userId: string, taskId: string, runId: string): Promise<void> {
    await this.db.transaction(async trx => {
      const task = await lockVoiceTask(trx, sessionId, taskId, userId);

      // Cancelling an older Run must never cancel its replacement.
      if (task?.runId === runId && task.state !== 'cancelled')
        await saveVoiceTask(trx, { ...task, state: 'cancelled' });
    });
  }

  async setTaskHold(
    identity: VoiceIdentity,
    taskId: string,
    taskRevision: number,
    hold: VoiceTaskHold | null,
    expectedHoldId?: string,
    reviewedCaption?: VoiceDelegationRecord
  ): Promise<void> {
    const savedReview = await this.mutate(identity, async trx => {
      const task = await lockVoiceTask(trx, identity.sessionId, taskId, identity.userId);
      const holds = task?.holds ?? (task?.hold ? [task.hold] : []);

      if (!task || task.taskRevision !== taskRevision || task.state !== 'active'
        || !hold && (!expectedHoldId || !holds.some(item => item.id === expectedHoldId)))
        throw new VoiceStateConflictError('task_revision');

      const next = hold ? [...holds.filter(item => item.id !== hold.id), hold]
        : holds.filter(item => item.id !== expectedHoldId);

      await saveVoiceTask(trx, { ...task, holds: next, hold: next[0] });
      if (reviewedCaption) {
        if (hold || !reviewedCaption.changedCaptionMessageId || expectedHoldId !== 'review:' + reviewedCaption.id
          || !holds.some(item => item.id === expectedHoldId && item.evidenceId === reviewedCaption.id))
          throw new VoiceStateConflictError('task_revision');

        return this.saveDelegationRecord(trx, identity, reviewedCaption);
      }
    });
    if (savedReview && reviewedCaption) Object.assign(reviewedCaption, savedReview);
  }

  async create(record: VoiceSessionRecord): Promise<void> {
    await this.db.transaction(async trx => {
      // Serialize admission with project moves before any conversation context is loaded.
      const conversation = await trx('conversations').where({ id: record.conversationId, userId: record.userId }).forUpdate().first('id');
      if (!conversation) throw new Error('Conversation not found');

      await trx('realtime_sessions').insert({
        id: record.sessionId,
        conversationId: record.conversationId,
        userId: record.userId,
        provider: record.modelId.split(':', 1)[0],
        model: record.modelId,
        voice: record.voice,
        status: record.status,
        startedAt: new Date(record.startedAt)
      });
      await trx('voice_sessions').insert(row(record));
      if (this.learnSpeech) await admitSpokenSession(trx, record);
    });
  }

  async find(sessionId: string, userId: string): Promise<VoiceSessionRecord | undefined> {
    const found = await this.db('voice_sessions').where({ sessionId, userId }).first('state');

    return found ? json<VoiceSessionRecord>(found.state) : undefined;
  }

  async wasDeleted(sessionId: string): Promise<boolean> {
    return Boolean(await this.db('voice_session_deletions').where({ sessionId }).first('sessionId'));
  }

  async hasActiveCall(userId: string, now: number, exceptSession?: string) {
    const active = this.db('voice_sessions').where({ userId, status: 'active' }).where('leaseExpiresAt', '>', now);
    if (exceptSession) active.whereNot('sessionId', exceptSession);
    return Boolean(await active.first('sessionId'));
  }

  async listByConversation(conversationId: string, userId: string, before?: string, pendingOnly?: boolean): Promise<VoiceSessionRecord[]> {
    const query = this.db('voice_sessions as voice').join('realtime_sessions as call', 'call.id', 'voice.sessionId')
      .where({ 'voice.conversationId': conversationId, 'voice.userId': userId });

    // A call can stop needing attention between pages. Resolve its position within the owner's chat first.
    if (before) {
      const cursor = await query.clone().where('voice.sessionId', before).first('call.startedAt');

      if (!cursor)
        return [];

      query.where(builder => builder.where('call.startedAt', '<', cursor.startedAt)
        .orWhere(tie => tie.where('call.startedAt', cursor.startedAt).where('voice.sessionId', '<', before)));
    }

    if (pendingOnly) {
      query.whereExists(this.db('voice_delegations as task')
        .select('task.id')
        .whereRaw('?? = ??', ['task.sessionId', 'voice.sessionId'])
        .whereIn('task.requestState', ['awaiting_clarification', 'needs_attention']));
    }

    const rows = await query.orderBy([{ column: 'call.startedAt', order: 'desc' }, { column: 'voice.sessionId', order: 'desc' }])
      .limit(26).select('voice.state');

    return rows.map(row => json<VoiceSessionRecord>(row.state));
  }

  async update(record: VoiceSessionRecord): Promise<boolean> {
    const terminal = ['closed', 'disconnected', 'failed'].includes(record.status) && this.learnSpeech;
    let queued = false;
    const result = await this.db.transaction(async trx => {
      if (terminal) await trx('conversations').where({id:record.conversationId, userId:record.userId}).forShare().first('id');
      const updated = await trx('voice_sessions').where(fence(record)).update(row(record));

      if (!updated)
        return false;

      await trx('realtime_sessions').where({ id: record.sessionId }).update({
        status: record.status,
        lastEventAt: new Date(record.updatedAt),
        updatedAt: new Date(record.updatedAt),
        ...(record.status === 'closed' ? { endedAt: new Date(record.updatedAt) } : {})
      });

      if (terminal) queued = await finishSpokenEntries(trx, record, await mayCaptureIdentity(trx, this.config, record.userId));
      return true;
    });
    if (queued) announceMemoryWork(this.db);
    return result;
  }

  async replace(sessionId: string, userId: string, ownerId: string, now: number): Promise<VoiceSessionRecord | undefined> {
    return this.db.transaction(async trx => {
      const candidate = await trx('voice_sessions').where({ sessionId, userId }).first();
      if (!candidate) return undefined;

      // Match initial admission and project moves: conversation first, then session.
      const conversation = await trx('conversations').where({ id: candidate.conversationId, userId }).forUpdate().first('id');
      if (!conversation) return undefined;

      const found = await trx('voice_sessions').where(fence(candidate)).forUpdate().first();

      if (!found || found.status === 'closed' || Number(found.leaseExpiresAt) > now)
        return undefined;

      const previous = json<VoiceSessionRecord>(found.state);
      const record: VoiceSessionRecord = {
        ...previous,
        ownerId,
        status: 'connecting',
        epoch: previous.epoch + 1,
        generation: previous.generation + 1,
        leaseExpiresAt: now + 30_000,
        updatedAt: now,
        usageByEpoch: { ...previous.usageByEpoch, [previous.epoch + 1]: { seconds: 0, complete: false } },
        recordingStatus: 'off',
        usageComplete: false
      };
      const updated = await trx('voice_sessions').where(fence(previous)).whereNot('status', 'closed')
        .where('leaseExpiresAt', '<=', now).update(row(record));

      if (updated && this.learnSpeech) {
        await finishSpokenEntries(trx, previous, await mayCaptureIdentity(trx, this.config, previous.userId));
        await admitSpokenSession(trx, record);
      }
      return updated ? record : undefined;
    });
  }

  async saveEpoch(identity: VoiceIdentity, providerSessionId: string): Promise<void> {
    await this.mutate(identity, async trx => {
      await trx('voice_epochs').insert({ sessionId: identity.sessionId, epoch: identity.epoch, providerSessionId })
        .onConflict(['sessionId', 'epoch']).ignore();
    });
  }

  async appendFragment(
    identity: VoiceIdentity,
    fragment: VoiceTranscriptFragment,
    entry: VoiceTranscriptEntry
  ): Promise<boolean> {
    return this.appendFragments(identity, [{ fragment, entry }]);
  }

  async appendFragments(identity: VoiceIdentity, updates: VoiceTranscriptUpdate[]): Promise<boolean> {
    if (!updates.length)
      return false;
    if (updates.length > 32 || updates.some(({ fragment, entry }) => fragment.sessionId !== identity.sessionId
      || entry.sessionId !== identity.sessionId || fragment.epoch !== identity.epoch || entry.epoch !== identity.epoch))
      throw new Error('Invalid voice transcript batch');

    return this.mutate(identity, async trx => {
      const inserted = await trx('voice_transcript_fragments').insert(updates.map(({ fragment, entry }) => ({
        sessionId: identity.sessionId,
        epoch: identity.epoch,
        eventId: fragment.id,
        entryId: entry.id,
        sequence: fragment.sequence,
        fragment: JSON.stringify(fragment)
      })))
        .onConflict(['sessionId', 'epoch', 'eventId']).ignore().returning('eventId');

      if (!inserted.length)
        return false;

      const accepted = new Set(inserted.map(row => row.eventId));
      const latest = new Map<string, VoiceTranscriptEntry>();

      for (const { fragment, entry } of updates)
        if (accepted.has(fragment.id)
          && entry.revision > (latest.get(entry.id)?.revision ?? 0))
          latest.set(entry.id, entry);

      const entries = [...latest.values()];

      await trx('realtime_entries').insert(entries.map(entry => ({
        id: entry.id,
        sessionId: identity.sessionId,
        conversationId: identity.conversationId,
        role: entry.speaker,
        status: 'open',
        entryIndex: entry.index,
        messageId: entry.messageId,
        content: JSON.stringify([{ type: 'text', text: entry.text }])
      }))).onConflict('id').merge(['content']);
      await trx('voice_entry_projections').insert(entries.map(entry => ({
        id: entry.id,
        sessionId: identity.sessionId,
        revision: entry.revision,
        entry: JSON.stringify(entry)
      }))).onConflict('id').merge(['revision', 'entry']);

      if (this.learnSpeech) await stageSpokenEntries(trx, identity, updates.filter(({ fragment }) => accepted.has(fragment.id)));
      return true;
    }, this.learnSpeech && updates.some(({ entry }) => entry.speaker === 'user' && entry.revision === 1));
  }

  async entries(sessionId: string, userId: string, options?: { includeMessageSequence?: boolean }): Promise<VoiceTranscriptEntry[]> {
    const rows = await this.ownedRows<VoiceTranscriptEntry>(
      sessionId, userId, 'voice_entry_projections', 'entry', [], options?.includeMessageSequence
    );
    const entries = rows.map(row => {
      const entry = json<VoiceTranscriptEntry>(row.payload);

      if (row.savedMessageId === entry.messageId && row.messageSequence != null)
        entry.messageSequence = Number(row.messageSequence);

      return entry;
    });

    return entries.sort((a, b) => a.index - b.index);
  }

  async recordings(sessionId: string, userId: string): Promise<VoiceRecordingSegment[]> {
    const rows = await this.ownedRows<VoiceRecordingSegment>(sessionId, userId, 'voice_recording_segments', 'segment', ['epoch', 'segmentIndex']);

    return rows.map(row => json<VoiceRecordingSegment>(row.payload));
  }

  private async ownedRows<T>(
    sessionId: string,
    userId: string,
    table: 'voice_entry_projections' | 'voice_recording_segments' | 'voice_delegations',
    column: 'entry' | 'segment' | 'delegation',
    order: string[] = [],
    includeMessageSequence = false
  ): Promise<Array<{ payload: T | string; savedMessageId?: string | null; messageSequence?: number | string | null }>> {
    // One snapshot and round trip, including empty sessions. Return the session
    // state once: repeating large voice instructions per caption regresses long calls.
    const ownerColumns = includeMessageSequence ? ['sessionId', 'conversationId', 'state'] : ['sessionId', 'state'];
    const ownerRow = this.db.with('owned_session', this.db('voice_sessions').where({ sessionId, userId }).select(ownerColumns))
      .from('owned_session').select(
        this.db.raw('0 as ??', ['recordKind']),
        'state as payload',
        ...order.map(name => this.db.raw('NULL as ??', [name]))
      );
    const records = this.db(`${table} as record`).join('owned_session', 'owned_session.sessionId', 'record.sessionId')
      .select(
        this.db.raw('1 as ??', ['recordKind']),
        `record.${column} as payload`,
        ...order.map(name => `record.${name}`)
      );

    if (includeMessageSequence) {
      ownerRow.select(this.db.raw('NULL as ??', ['savedMessageId']), this.db.raw('NULL as ??', ['messageSequence']));
      records.leftJoin('messages as saved', function () {
        this.on('saved.conversationId', 'owned_session.conversationId')
          .andOn('saved.realtimeSessionId', 'record.sessionId')
          .andOn('saved.realtimeEntryId', 'record.id');
      }).select('saved.id as savedMessageId', 'saved.sequence as messageSequence');
    }

    const rows = await ownerRow.unionAll(records).orderBy(order);
    const owner = rows.find(row => row.recordKind === 0);

    if (!owner || !json<VoiceSessionRecord>(owner.payload))
      return [];

    return rows.filter(row => row.recordKind === 1);
  }

  async mediaFinalizationOwned(sessionId: string, generation: number, now: number): Promise<boolean> {
    if (await this.db('voice_media_bindings').where({ sessionId, generation })
      .whereIn('status', ['active', 'finalizing']).where('leaseExpiresAt', '>', now).first('sessionId'))
      return true;

    // Only current caption revisions can publish playable audio. A superseded
    // extraction cannot hold unrelated replay behind its remaining lease.
    return Boolean(await this.db('voice_message_clips as clip')
      .join('voice_entry_projections as entry', function() {
        this.on('entry.id', 'clip.entryId').andOn('entry.revision', 'clip.revision')
          .andOn('entry.sessionId', 'clip.sessionId');
      })
      .where({ 'clip.sessionId': sessionId }).whereNotNull('clip.ownerId')
      .where('clip.leaseExpiresAt', '>', now).first('clip.id'));
  }

  async saveRecording(identity: VoiceIdentity, segment: VoiceRecordingSegment): Promise<void> {
    await this.db.transaction(async trx => {
      const owner = await trx('voice_sessions').where({ sessionId: identity.sessionId, userId: identity.userId }).first();

      if (!owner || segment.sessionId !== identity.sessionId || segment.epoch !== identity.epoch)
        throw new Error('Recording ownership mismatch');

      const existing = await trx('voice_recording_segments').where({ id: segment.id, sessionId: identity.sessionId }).first();

      if (owner.generation !== identity.generation || owner.epoch !== identity.epoch) {
        if (!existing || existing.epoch !== segment.epoch
          || !['finalizing', 'partial', 'failed'].includes(existing.status)) {
          throw new Error('Obsolete recording generation');
        }
      }

      const prior = existing ? json<VoiceRecordingSegment>(existing.segment) : undefined;

      if (prior?.mediaId && prior.mediaId !== segment.mediaId)
        throw new Error('Finalized recording media is immutable');

      await trx('voice_recording_segments').insert({
        id: segment.id,
        sessionId: identity.sessionId,
        epoch: segment.epoch,
        segmentIndex: segment.index,
        kind: segment.kind,
        status: segment.status,
        segment: JSON.stringify(segment)
      })
        .onConflict('id').merge(['status', 'segment']);

      if (segment.mediaId)
        await this.references.replaceReferences(trx, 'voice_recording', segment.id,
          [{ type: 'audio', mediaId: segment.mediaId }]);
    });
  }

  async claimDelegation(identity: VoiceIdentity, delegation: VoiceDelegationRecord): Promise<boolean> {
    return this.mutate(identity, async trx => {
      const inserted = await trx('voice_delegations').insert({
        id: delegation.id,
        sessionId: identity.sessionId,
        epoch: delegation.epoch,
        providerDelegationId: delegation.providerDelegationId,
        runId: delegation.runId,
        status: delegation.status,
        delegation: JSON.stringify(delegation),
        requestState: delegation.requestContext?.state ?? null,
        requestReviewPending: delegation.requestReviewPending ?? null
      })
        .onConflict(['sessionId', 'epoch', 'providerDelegationId']).ignore().returning('id');

      if (inserted.length === 1 && delegation.status === 'claimed')
        await trx('voice_task_dispatches').insert({ delegationId: delegation.id }).onConflict('delegationId').ignore();
      if (inserted.length === 1)
        await synchronizeVoiceTask(trx, identity, delegation);

      return inserted.length === 1;
    });
  }

  async claimImageReceipt(
    identity: VoiceIdentity,
    delegationId: string,
    receipt: NonNullable<VoiceDelegationRecord['imageReceipt']>
  ): Promise<boolean> {
    return this.mutate(identity, async trx => {
      const rows = await trx('voice_delegations').where({ sessionId: identity.sessionId });
      const records = rows.map(row => json<VoiceDelegationRecord>(row.delegation));

      if (receipt.epoch !== identity.epoch
        || records.some(record => record.imageReceipt?.messageId === receipt.messageId))
        return false;

      const current = records.find(record => record.id === delegationId);

      if (!current || current.triggerMessageId !== receipt.messageId || current.resultDelivered)
        return false;

      current.imageReceipt = receipt;

      await this.saveDelegationRecord(trx, identity, current, 'metadata');

      return true;
    });
  }

  async acknowledgeDelegation(identity: VoiceIdentity, commandId: string): Promise<void> {
    let acceptedRun: string | undefined;
    await this.mutate(identity, async trx => {
      const rows = await trx('voice_delegations').where({ sessionId: identity.sessionId });

      for (const row of rows) {
        const record = json<VoiceDelegationRecord>(row.delegation);

        if (record.imageReceipt?.commandId === commandId && record.imageReceipt.epoch === identity.epoch) {
          if (!record.imageReceipt.acknowledgedAt) {
            record.imageReceipt.acknowledgedAt = Date.now();

            await this.saveDelegationRecord(trx, identity, record, 'metadata');
          }

          return;
        }

        const offer = record.approvalOffer;
        const delivery = record.delivery;
        const childOffer = Object.values(record.childApprovalOffers ?? {}).find(item => item.commandId === commandId
          && item.epoch === identity.epoch && item.generation === identity.generation);

        if (childOffer) {
          if (!childOffer.accepted) {
            childOffer.accepted = true;
            await this.saveDelegationRecord(trx, identity, record, 'metadata');
          }

          return;
        }

        if (offer?.commandId === commandId && offer.epoch === identity.epoch) {
          if (!offer.accepted) {
            offer.accepted = true;

            await this.saveDelegationRecord(trx, identity, record, 'metadata');
          }

          return;
        }

        if (delivery?.commandId === commandId && delivery.epoch === identity.epoch && delivery.state === 'sent') {
          acceptedRun = record.runId;
          delivery.state = 'accepted';
          record.resultDelivered = true;

          await this.saveDelegationRecord(trx, identity, record, 'metadata');

          return;
        }
      }
    });

    if (acceptedRun) this.diagnostics?.voice(acceptedRun, 'accepted');
  }

  async advanceDelegationReview(identity: VoiceIdentity, contextRevision: number): Promise<void> {
    await this.mutate(identity, trx => this.advanceDispatchedReviews(trx, identity, contextRevision));
  }

  private async advanceDispatchedReviews(trx: Knex.Transaction, identity: VoiceIdentity, contextRevision: number): Promise<void> {
    const rows = await trx('voice_delegations').where({ sessionId: identity.sessionId, status: 'dispatched' }).select('delegation');

    for (const row of rows) {
      const record = json<VoiceDelegationRecord>(row.delegation);
      if ((record.reviewedContextRevision ?? -1) >= contextRevision) continue;

      record.reviewedContextRevision = contextRevision;
      await this.saveDelegationRecord(trx, identity, record, 'metadata');
    }
  }

  async claimApprovalOffer(
    identity: VoiceIdentity,
    delegation: VoiceDelegationRecord,
    offer: NonNullable<VoiceDelegationRecord['approvalOffer']>
  ): Promise<boolean> {
    return this.mutate(identity, async trx => {
      const row = await trx('voice_delegations').where({ id: delegation.id, sessionId: identity.sessionId }).first();

      if (!row)
        return false;

      const current = json<VoiceDelegationRecord>(row.delegation);

      if (current.status !== 'dispatched' || current.runId !== delegation.runId
        || (current.taskRevision ?? 1) !== (delegation.taskRevision ?? 1) || offer.epoch !== identity.epoch)
        return false;
      if (current.approvalOffer?.fingerprint === offer.fingerprint && current.approvalOffer.epoch === offer.epoch)
        return false;

      const task = await lockVoiceTask(trx, identity.sessionId, current.taskId ?? current.id, identity.userId);

      if (!task || task.state !== 'active' || task.runId !== current.runId
        || task.taskRevision !== (current.taskRevision ?? 1))
        return false;

      current.approvalOffer = { ...offer, accepted: false };

      await this.saveDelegationRecord(trx, identity, current, 'metadata');

      return true;
    });
  }

  async claimChildApprovalOffer(identity: VoiceIdentity, parent: VoiceDelegationRecord, offer: VoiceChildApprovalOffer): Promise<boolean> {
    return this.mutate(identity, async (trx, session) => {
      if (session.status !== 'active' || offer.epoch !== identity.epoch || offer.generation !== identity.generation) return false;

      const sessionRow = await trx('voice_sessions').where(fence(identity)).first('state');
      const saved = sessionRow?.state ? json<VoiceSessionRecord>(sessionRow.state) : undefined;

      if (!saved?.supportsSubagents || saved.contextRevision !== offer.contextRevision) return false;

      const current = await this.currentApprovalParent(trx, identity, parent, false);

      if (!current || !await this.childOfferCurrent(trx, identity, parent, offer)) return false;

      const previous = current.childApprovalOffers?.[offer.requestId];

      if (previous?.fingerprint === offer.fingerprint && previous.epoch === offer.epoch && previous.generation === offer.generation) return false;

      const retained: NonNullable<VoiceDelegationRecord['childApprovalOffers']> = {};
      const reviews = await trx('voice_delegations').where({ sessionId: identity.sessionId }).select('delegation');
      const inFlight = reviews.map(row => json<VoiceDelegationRecord>(row.delegation).approvalDecision)
        .filter(decision => decision?.state === 'sent');

      for (const [requestId, candidate] of Object.entries(current.childApprovalOffers ?? {}))
        if (inFlight.some(decision => decision?.requestId === requestId && decision.fingerprint === candidate.fingerprint
          && isDeepStrictEqual(decision.childTarget, candidate.target))
          || await this.childOfferCurrent(trx, identity, parent, candidate)) retained[requestId] = candidate;
      // Bound readback metadata, not task lifetime. Never evict another pending authority.
      if (!Object.hasOwn(retained, offer.requestId) && Object.keys(retained).length >= 32) return false;

      current.childApprovalOffers = { ...retained, [offer.requestId]: { ...offer, accepted: false } };
      await this.saveDelegationRecord(trx, identity, current, 'metadata');

      return true;
    });
  }

  async claimChildApprovalDecision(identity: VoiceIdentity, parent: VoiceDelegationRecord, review: VoiceDelegationRecord,
    offer: VoiceChildApprovalOffer): Promise<boolean> {
    return this.mutate(identity, async (trx, session) => {
      const current = await this.currentApprovalParent(trx, identity, parent, true);
      const pending = current?.childApprovalOffers?.[offer.requestId], decision = review.approvalDecision;

      if (session.status !== 'active' || !current || !pending?.accepted || !pending.voiceEligible || !decision
        || pending.epoch !== identity.epoch || pending.generation !== identity.generation
        || !isDeepStrictEqual(pending, offer) || !isDeepStrictEqual(decision.childTarget, offer.target)
        || !isDeepStrictEqual(decision.parentTask, { taskId: parent.taskId ?? parent.id, taskRevision: parent.taskRevision ?? 1 })
        || decision.requestId !== offer.requestId || decision.runId !== offer.target.runId || decision.fingerprint !== offer.fingerprint
        || decision.state !== 'sent' || decision.epoch !== identity.epoch
        || !review.resolvedInput || decision.messageId !== review.resolvedInput.messageId || decision.contextRevision !== review.resolvedInput.contextRevision
        || decision.contextRevision <= offer.contextRevision || !await this.childOfferCurrent(trx, identity, parent, offer)) return false;

      const sessionRow = await trx('voice_sessions').where(fence(identity)).first('state');
      const saved = sessionRow?.state ? json<VoiceSessionRecord>(sessionRow.state) : undefined;

      if (!saved?.supportsSubagents || saved.contextRevision !== decision.contextRevision) return false;

      const records = await trx('voice_delegations').where({ sessionId: identity.sessionId }).select('delegation');

      if (records.some(row => json<VoiceDelegationRecord>(row.delegation).approvalDecision?.requestId === offer.requestId)) return false;

      const persisted = await this.saveDelegationRecord(trx, identity, review);

      Object.assign(review, persisted);

      return true;
    });
  }

  private async currentApprovalParent(trx: Knex.Transaction, identity: VoiceIdentity, parent: VoiceDelegationRecord,
    withoutHolds: boolean): Promise<VoiceDelegationRecord | undefined> {
    const task = await lockVoiceTask(trx, identity.sessionId, parent.taskId ?? parent.id, identity.userId);

    if (!task || task.state !== 'active' || task.runId !== parent.runId || task.taskRevision !== (parent.taskRevision ?? 1)
      || withoutHolds && (task.holds?.length || task.hold)) return;

    const row = await trx('voice_delegations').where({ id: parent.id, sessionId: identity.sessionId }).first('delegation');
    const current = row ? json<VoiceDelegationRecord>(row.delegation) : undefined;

    if (!current || current.status !== 'dispatched' || current.runAdmitted !== true || current.runId !== parent.runId
      || (current.taskId ?? current.id) !== (parent.taskId ?? parent.id) || (current.taskRevision ?? 1) !== (parent.taskRevision ?? 1)) return;

    return current;
  }

  private async childOfferCurrent(trx: Knex.Transaction, identity: VoiceIdentity, parent: VoiceDelegationRecord,
    offer: VoiceChildApprovalOffer): Promise<boolean> {
    const target = offer.target;

    if (identity.supportsSubagents !== true) return false;

    const run = await trx('runs').where({ id: target.runId, userId: identity.userId }).first();
    const parentRun = await trx('runs').where({ id: parent.runId, userId: identity.userId }).first();
    const admission = await trx('subagent_admissions').where({ runId: target.runId, userId: identity.userId }).first();
    const worker = await trx('subagents').where({ id: target.subagentId, userId: identity.userId }).first();

    if (!run || !parentRun || parentRun.conversationId !== identity.conversationId || parentRun.cancelRequestedAt
      || !['queued', 'running'].includes(parentRun.status) || !['queued', 'running'].includes(run.status) || run.cancelRequestedAt
      || run.parentRunId !== parent.runId || run.rootRunId !== target.rootRunId || run.subagentId !== target.subagentId
      || run.conversationId !== target.conversationId || target.parentRunId !== parent.runId
      || target.rootRunId !== (parentRun.rootRunId ?? parentRun.id)
      || !admission || admission.parentRunId !== parent.runId || admission.rootRunId !== target.rootRunId
      || admission.subagentId !== target.subagentId || admission.sequence !== target.admissionSequence || admission.state !== 'running'
      || !worker || worker.lifecycle !== 'open' || worker.currentRunId !== target.runId || worker.conversationId !== target.conversationId) return false;

    const request = await trx('run_approval_requests').where({ id: offer.requestId, runId: target.runId, userId: identity.userId }).first();

    if (!request || request.status !== 'pending' || request.checkpointId !== offer.checkpointId) return false;

    const calls = json<Array<{ providerCallId: string; toolName: string; toolArgumentsHash: string }>>(request.gatedToolCalls);

    return calls.length > 0 && calls.every(call => typeof call.toolArgumentsHash === 'string' && !!call.toolArgumentsHash.trim())
      && isDeepStrictEqual(calls.map(call => ({
        providerCallId: call.providerCallId,
        toolName: call.toolName,
        toolArgumentsHash: call.toolArgumentsHash
      })), offer.toolCalls);
  }

  private async saveDelegationRecord(
    trx: Knex.Transaction,
    identity: VoiceIdentity,
    delegation: VoiceDelegationRecord,
    mode: 'state' | 'metadata' = 'state'
  ): Promise<VoiceDelegationRecord> {
    const revision = delegation.revision ?? 0;
    let persisted = { ...delegation, revision };

    if (mode === 'state') {
      const row = await trx('voice_delegations').where({ id: delegation.id, sessionId: identity.sessionId, revision }).first('delegation');

      if (!row)
        throw new VoiceStateConflictError('task_revision');

      const current = json<VoiceDelegationRecord>(row.delegation);
      // Protocol receipts and review watermarks do not change semantic authority.
      // Preserve their current values when a captured semantic write completes.
      const reviewed = Math.max(current.reviewedContextRevision ?? -1, delegation.reviewedContextRevision ?? -1);

      persisted = {
        ...delegation,
        revision: revision + 1,
        requestSourceResolution: current.requestSourceResolution?.applied ? current.requestSourceResolution : delegation.requestSourceResolution,
        imageReceipt: current.imageReceipt ?? delegation.imageReceipt,
        approvalOffer: current.approvalOffer ?? delegation.approvalOffer,
        childApprovalOffers: current.childApprovalOffers,
        reviewedContextRevision: reviewed < 0 ? undefined : reviewed,
        delivery: current.delivery?.commandId === delegation.delivery?.commandId
          && current.delivery?.state === 'accepted'
          ? current.delivery : delegation.delivery ?? current.delivery,
        resultDelivered: current.resultDelivered || delegation.resultDelivered
      };

      if (persisted.requestSourceResolution && !persisted.requestSourceResolution.applied)
        await this.resolveRequestSource(trx, identity, persisted);
    }

    const updated = await trx('voice_delegations').where({ id: delegation.id, sessionId: identity.sessionId, revision })
      .update({
        runId: persisted.runId,
        status: persisted.status,
        revision: persisted.revision,
        requestState: persisted.requestContext?.state ?? null,
        requestReviewPending: persisted.requestReviewPending ?? null,
        delegation: JSON.stringify(persisted)
      });

    if (!updated)
      throw new VoiceStateConflictError('task_revision');

    return persisted;
  }

  /** Commit source-context resolution with the review/decision claim, never with an external effect. */
  private async resolveRequestSource(
    trx: Knex.Transaction,
    identity: VoiceIdentity,
    review: VoiceDelegationRecord
  ): Promise<void> {
    const resolution = review.requestSourceResolution!;

    if (review.requestAnswerTarget || resolution.requestId === review.id
      || resolution.evidence.id !== review.id)
      throw new VoiceStateConflictError('task_revision');

    const row = await trx('voice_delegations').where({ id: resolution.requestId, sessionId: identity.sessionId }).first('delegation');
    const source = row && json<VoiceDelegationRecord>(row.delegation);
    const context = source?.requestContext;

    if (!source || !context || context.revision !== resolution.expectedRevision
      || !['collecting', 'awaiting_clarification', 'needs_attention'].includes(context.state))
      throw new VoiceStateConflictError('task_revision');

    const evidence = [...context.evidence, resolution.evidence];
    const selected = evidence.filter(item => resolution.supportingEvidenceIds.includes(item.id));

    if (review.approvalDecision && (review.approvalDecision.messageId !== resolution.evidence.messageId
      || selected.some(item => item.messageId !== resolution.evidence.messageId)))
      throw new VoiceStateConflictError('task_revision');
    if (!selected.some(item => item.id === review.id) || !selected.some(item => item.id !== review.id)
      || resolution.supportingEvidenceIds.some(id => !selected.some(item => item.id === id))
      || JSON.stringify([...new Set(selected.flatMap(item => item.mediaIds))].sort(compareOrdinalStrings))
        !== JSON.stringify([...(resolution.mediaIds ?? [])].sort(compareOrdinalStrings))
      || Math.min(...selected.map(item => item.contextRevision)) !== resolution.earliestContextRevision)
      throw new VoiceStateConflictError('task_revision');

    source.requestContext = {
      ...context,
      revision: context.revision + 1,
      state: 'resolved',
      question: undefined,
      evidence,
      supportingEvidenceIds: resolution.supportingEvidenceIds,
      lastReviewedInputRevision: resolution.evidence.contextRevision
    };
    source.status = 'completed';
    source.requestReviewPending = false;
    source.resultDelivered = true;

    await this.validateRequestEvidence(trx, identity, review, source, true);
    await this.saveDelegationRecord(trx, identity, source);

    resolution.applied = true;
  }

  async updateDelegation(
    identity: VoiceIdentity,
    delegation: VoiceDelegationRecord,
    options?: { requireCurrentTask?: boolean }
  ): Promise<void> {
    await this.mutate(identity, async trx => {
      if (options?.requireCurrentTask) {
        const current = await lockVoiceTask(trx, identity.sessionId, delegation.taskId ?? delegation.id, identity.userId);

        if (!current || current.taskRevision !== (delegation.taskRevision ?? 1) || current.runId !== delegation.runId
          || current.state !== 'active' || current.hold)
          throw new VoiceStateConflictError('task_revision');
      }

      const persisted = await this.saveDelegationRecord(trx, identity, delegation);

      await synchronizeVoiceTask(trx, identity, delegation);

      if (delegation.status === 'claimed')
        await trx('voice_task_dispatches').insert({ delegationId: delegation.id }).onConflict('delegationId').ignore();
      else if (['dispatched', 'completed', 'failed', 'superseded'].includes(delegation.status))
        await trx('voice_task_dispatches').where({ delegationId: delegation.id }).whereIn('state', ['pending', 'leased'])
          .update({ state: 'done', leaseToken: null, leaseExpiresAt: 0 });

      Object.assign(delegation, persisted);
    });
  }

  applyRequestReview(identity: VoiceIdentity, review: VoiceDelegationRecord, request: VoiceDelegationRecord): Promise<void> {
    return this.commitRequestReview(identity, review, request);
  }

  applyRequestReviewAndAdvance(
    identity: VoiceIdentity,
    review: VoiceDelegationRecord,
    request: VoiceDelegationRecord,
    revision: number
  ): Promise<void> {
    return this.commitRequestReview(identity, review, request, revision);
  }

  private async commitRequestReview(
    identity: VoiceIdentity,
    review: VoiceDelegationRecord,
    request: VoiceDelegationRecord,
    reviewedContextRevision?: number
  ): Promise<void> {
    const saved = await this.mutate(identity, async (trx, session) => {
      if ((request.requestContext?.id !== request.id) || review.sessionId !== identity.sessionId
        || request.sessionId !== identity.sessionId)
        throw new VoiceStateConflictError('task_revision');
      // End Call may race an in-flight model review. Only explicitly addressed answers can
      // accept new work after it ends; previously committed dispatches recover independently.
      if (!['active', 'connecting'].includes(session.status) && request.status === 'claimed'
        && !review.requestAnswerTarget)
        throw new VoiceStateConflictError('generation');

      if (request.firstToolProposal && request.firstToolProposal.contextRevision !== json<VoiceSessionRecord | null>(session.state)?.contextRevision)
        throw new VoiceStateConflictError('task_revision');

      await this.validateContinuationAdmission(trx, identity, review, request);
      await this.validateRequestEvidence(trx, identity, review, request);

      const canonical = await this.saveDelegationRecord(trx, identity, request);
      const consumption = review.id === request.id ? canonical : await this.saveDelegationRecord(trx, identity, review);

      await synchronizeVoiceTask(trx, identity, canonical);

      if (canonical.status === 'claimed')
        await trx('voice_task_dispatches').insert({ delegationId: canonical.id }).onConflict('delegationId').ignore();

      if (reviewedContextRevision !== undefined)
        await this.advanceDispatchedReviews(trx, identity, reviewedContextRevision);

      return { canonical, consumption };
    });
    Object.assign(request, saved.canonical);
    Object.assign(review, saved.consumption);
  }

  private async validateContinuationAdmission(
    trx: Knex.Transaction,
    identity: VoiceIdentity,
    review: VoiceDelegationRecord,
    request: VoiceDelegationRecord
  ): Promise<void> {
    if (!review.continuation || request.status !== 'claimed')
      return;

    const rows = await trx('voice_delegations').where({ sessionId: identity.sessionId }).select('delegation');
    const records = rows.map(row => json<VoiceDelegationRecord>(row.delegation));
    const root = records.find(record => record.id === review.continuation!.delegationId);

    if (review.continuation.readbackEntryId && root?.reviewScope === 'delegated_continuation') {
      // A second spoken correction targets the just-completed follow-up. Fence its
      // ancestors too, so a revision change or cancellation invalidates that lineage.
      if (root.status !== 'completed' || root.delivery?.state !== 'accepted'
        || request.requestContext?.followUpTaskId !== (root.taskId ?? root.id))
        throw new VoiceStateConflictError('task_revision');

      const revisions = readbackLineage(records, root, review.continuation.taskRevision);
      for (const id of [...revisions.keys()].sort(compareTaskIds)) {
        const control = await lockVoiceTask(trx, identity.sessionId, id, identity.userId);
        if (!control || control.state !== 'active' || control.taskRevision !== revisions.get(id))
          throw new VoiceStateConflictError('task_revision');
      }

      return;
    }

    if (!root?.runAdmitted || root.reviewScope !== 'delegated_request')
      throw new VoiceStateConflictError('task_revision');

    const ids = [
      ...new Set(records.filter(record => record.runAdmitted && (record.id === root.id
        || record.continuation?.delegationId === root.id)).map(record => record.taskId ?? record.id))
    ].sort(compareTaskIds);
    const target = request.requestContext?.followUpTaskId;

    if (!target || !ids.includes(target))
      throw new VoiceStateConflictError('task_revision');

    for (const id of ids) {
      const control = await lockVoiceTask(trx, identity.sessionId, id, identity.userId);

      if (!control || control.state === 'cancelled' || id === target
        && (control.state !== 'active' || control.taskRevision !== review.continuation.taskRevision))
        throw new VoiceStateConflictError('task_revision');
    }
  }

  private async validateRequestEvidence(
    trx: Knex.Transaction,
    identity: VoiceIdentity,
    review: VoiceDelegationRecord,
    request: VoiceDelegationRecord,
    includeSupporting = request.status === 'claimed'
  ): Promise<void> {
    const sources = request.requestContext?.evidence.filter(item => item.id === review.id
      || includeSupporting && request.requestContext?.supportingEvidenceIds?.includes(item.id)) ?? [];
    const spans = sources.flatMap(item => item.spans ?? []);

    if (!spans.length)
      return;

    const rows = await trx('voice_entry_projections').where({ sessionId: identity.sessionId }).whereIn('id', spans.map(span => span.entryId));
    const entries = rows.map(row => json<VoiceTranscriptEntry>(row.entry));

    if (spans.some(span => {
      const entry = entries.find(item => item.id === span.entryId);

      return !entry || !!request.firstToolProposal && entry.text !== span.text
        || entry.text.slice(span.start, span.start + span.text.length) !== span.text
        || createHash('sha256').update(entry.text.slice(0, span.start)).digest('hex') !== span.prefixHash;
    }))
      throw new VoiceStateConflictError('task_revision');
  }

  async commitRequestCommand(
    identity: VoiceIdentity,
    requestId: string,
    candidate: VoiceDelegationRecord
  ): Promise<VoiceDelegationRecord> {
    return this.mutate(identity, async trx => {
      const command = candidate.requestCommand!;
      const rows = await trx('voice_delegations').where({ sessionId: identity.sessionId });
      const records = rows.map(row => json<VoiceDelegationRecord>(row.delegation));
      const duplicate = records.find(record => record.requestCommand?.commandId === command.commandId);

      if (duplicate) {
        const prior = duplicate.requestCommand!;

        if (duplicate.requestId !== requestId || prior.kind !== command.kind
          || prior.expectedRevision !== command.expectedRevision
          || prior.text !== command.text || prior.questionId !== command.questionId)
          throw new VoiceRequestConflictError();

        return duplicate;
      }

      const request = records.find(record => record.id === requestId);
      const current = request && requestProjection(request);

      if ((!request?.requestContext) || !current
        || current.revision !== command.expectedRevision || ['cancelled', 'resolved'].includes(current.state))
        throw new VoiceRequestConflictError(current);
      if (command.kind === 'clarification' && (!['collecting', 'awaiting_clarification', 'needs_attention'].includes(current.state)
        || current.question?.id !== command.questionId))
        throw new VoiceRequestConflictError(current);

      const revision = current.revision + 1;
      request.requestContext = {
        ...request.requestContext,
        revision,
        ...(command.kind === 'cancel' ? { state: 'cancelled' as const, question: undefined } : {})
      };
      const record = {
        ...candidate,
        requestId,

        requestReviewPending: true,
        requestCommand: { ...command, outcome: requestProjection(request)! }
      };

      if (command.kind === 'clarification')
        record.requestAnswerTarget = { requestId, expectedRevision: revision, questionId: command.questionId! };
      else if (['accepted_for_dispatch', 'admitted'].includes(current.state)) {
        const control = await lockVoiceTask(trx, identity.sessionId, request.taskId ?? request.id, identity.userId);
        const latest = records.find(item => item.runId === control?.runId
          && (item.taskId ?? item.id) === control?.taskId);

        if (!control || !latest)
          throw new VoiceRequestConflictError(current);

        record.transition = {
          action: 'cancel',
          previousDelegationId: latest.id,
          previousRunId: control.runId,
          taskId: control.taskId,
          taskRevision: control.taskRevision + 1,
          reconcilesRunIds: [...new Set([...control.reconcilesRunIds, control.runId])]
        };

        await synchronizeVoiceTask(trx, identity, record);
      } else {
        record.status = 'completed';
        record.resultDelivered = true;
        record.requestReviewPending = false;
      }

      await this.saveDelegationRecord(trx, identity, request);
      await trx('voice_delegations').insert({
        id: record.id,
        sessionId: identity.sessionId,
        epoch: record.epoch,
        providerDelegationId: record.providerDelegationId,
        runId: record.runId,
        status: record.status,
        delegation: JSON.stringify(record),
        requestReviewPending: record.requestReviewPending,
        requestState: null
      });

      return record;
    });
  }

  async delegations(sessionId: string, userId: string): Promise<VoiceDelegationRecord[]> {
    const rows = await this.ownedRows<VoiceDelegationRecord>(sessionId, userId, 'voice_delegations', 'delegation');

    return rows.map(row => json<VoiceDelegationRecord>(row.payload));
  }

  async expire(now: number): Promise<number> {
    const rows = await this.db('voice_sessions').whereIn('status', ['connecting', 'active', 'closing']).where('leaseExpiresAt', '<=', now);
    let count = 0;

    for (const found of rows) {
      const record = json<VoiceSessionRecord>(found.state);
      const replacement = {
        ...record,
        status: 'disconnected' as const,
        recordingStatus: record.recordingStatus === 'off'
          ? 'off' as const : 'partial' as const,
        updatedAt: now,
        usageComplete: false
      };
      count += await this.db('voice_sessions').where(fence(record)).where('leaseExpiresAt', '<=', now).update(row(replacement));
    }

    return count;
  }

  async recoveryCandidates(now: number, afterSessionId: string, limit: number): Promise<VoiceSessionRecord[]> {
    const rows = await this.db('voice_sessions as session').join('voice_delegations as task', 'task.sessionId', 'session.sessionId')
      .where(builder => builder.whereIn('task.status', ['claimed', 'dispatched'])
        .orWhere(nested => nested.where('task.status', 'awaiting_context').whereNull('task.requestReviewPending'))
        .orWhere('task.requestReviewPending', true))
      .where(builder => builder.whereIn('session.status', ['closed', 'disconnected']).orWhere('session.leaseExpiresAt', '<=', now)
        .orWhere('task.requestReviewPending', true))
      .where('session.sessionId', '>', afterSessionId).select('session.sessionId', 'session.state')
      .groupBy('session.sessionId', 'session.state').orderBy('session.sessionId').limit(Math.max(1, Math.min(limit, 50)));

    return rows.map(row => json<VoiceSessionRecord>(row.state));
  }

  private async mutate<T>(
    identity: VoiceIdentity,
    work: (trx: Knex.Transaction, session: { status: VoiceSessionRecord['status']; state: string | VoiceSessionRecord | null }) => Promise<T>,
    lockConversation = false,
  ): Promise<T> {
    return this.db.transaction(async trx => {
      if (lockConversation) await trx('conversations').where({id:identity.conversationId, userId:identity.userId}).forShare().first('id');
      let query = trx('voice_sessions').where(fence(identity));

      if (!String(trx.client.config.client).includes('sqlite'))
        query = query.forUpdate();

      const session = await query.first();

      if (!session)
        throw new VoiceStateConflictError('generation');
      if (identity.reviewLeaseOwner && !await trx('voice_review_leases').where({
        sessionId: identity.sessionId,
        generation: identity.generation,
        owner: identity.reviewLeaseOwner
      }).where('expiresAt', '>', Date.now()).first())
        throw new VoiceStateConflictError('generation');

      return work(trx, session);
    });
  }
}
