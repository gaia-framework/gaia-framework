import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import type { VoiceClipRepository } from '../../../../domain/ports/repositories/voice/VoiceClipRepository.js';
import type { VoiceAudioSource, VoiceMessageClip } from '../../../../domain/models/voice/VoiceMessageClip.js';
import type { VoiceIdentity, VoiceTranscriptEntry, VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';
import type { MediaReferenceRecorder } from '../media/KnexMediaReferenceRecorder.js';

function json<T>(input: T | string): T {
  return typeof input === 'string' ? JSON.parse(input) as T : input;
}

export function voiceClipJobId(entry: Pick<VoiceTranscriptEntry, 'sessionId' | 'epoch' | 'id' | 'revision'>): string {
  return createHash('sha256').update(JSON.stringify([entry.sessionId, entry.epoch, entry.id, entry.revision])).digest('hex');
}

/** Clip associations are fenced by the durable caption revision, including after End Call. */
export class KnexVoiceClipRepository implements VoiceClipRepository {
  constructor(private readonly db: Knex, private readonly references: MediaReferenceRecorder) {}

  async saveSource(identity: VoiceIdentity, source: VoiceAudioSource): Promise<void | boolean> {
    return this.saveSources(identity, [source]);
  }

  async saveSources(identity: VoiceIdentity, sources: VoiceAudioSource[]): Promise<void | boolean> {
    if (!sources.length)
      return false;
    if (sources.length > 256
      || sources.some(source => source.sessionId !== identity.sessionId
        || source.epoch !== identity.epoch))
      throw new Error('Voice source identity mismatch or capacity exceeded');

    return this.db.transaction(async trx => {
      if (!await trx('voice_sessions').where({ sessionId: identity.sessionId, userId: identity.userId }).first('sessionId'))
        throw new Error('Voice source owner unavailable');

      await trx('voice_audio_sources').insert(sources.map(source => ({
        id: source.id,
        sessionId: source.sessionId,
        epoch: source.epoch,
        segmentId: source.segmentId,
        startSample: source.startSample,
        endSample: source.endSample,
        source: JSON.stringify(source)
      })))
        .onConflict('id').ignore();

      // New coverage can repair a partial clip. Conflicting evidence invalidates even a
      // previously available association; immutable media is never silently overwritten.
      const affected = await trx('voice_message_clips').where({ sessionId: identity.sessionId, epoch: identity.epoch })
        .where(query => {
          for (const source of sources)
            query.orWhere(range => range
              .where('endSample', '>', source.startSample).where('startSample', '<', source.endSample)
              .whereIn(
                'status',
                source.status === 'conflicting' ? ['available', 'preparing', 'partial', 'unavailable'] : ['partial', 'unavailable']
              ));
        })
        .select('id', 'clip');

      for (const row of affected) {
        const clip = json<VoiceMessageClip>(row.clip);
        const revised = {
          ...clip,
          status: 'preparing' as const,
          mediaId: undefined,
          finalized: undefined,
          reason: undefined
        };

        await trx('voice_message_clips').where({ id: row.id }).update({
          status: revised.status,
          mediaId: null,
          clip: JSON.stringify(revised),
          ownerId: null,
          leaseExpiresAt: 0,
          attempts: 0,
          retryAt: 0,
          updatedAt: Date.now()
        });
        await this.references.replaceReferences(trx, 'voice_recording', row.id, []);
      }

      return affected.length > 0;
    });
  }

  async sources(identity: VoiceIdentity, startSample: number, endSample: number): Promise<VoiceAudioSource[]> {
    const rows = await this.db('voice_audio_sources as source').join('voice_sessions as session', 'session.sessionId', 'source.sessionId')
      .where({ 'source.sessionId': identity.sessionId, 'session.userId': identity.userId, 'source.epoch': identity.epoch })
      .where('source.endSample', '>', startSample).where('source.startSample', '<', endSample)
      .orderBy('source.startSample').limit(10000).select('source.source');

    return rows.map(row => json<VoiceAudioSource>(row.source));
  }

  async sourceEndSample(identity: VoiceIdentity): Promise<number | undefined> {
    const row = await this.db('voice_audio_sources as source').join('voice_sessions as session', 'session.sessionId', 'source.sessionId')
      .where({ 'source.sessionId': identity.sessionId, 'session.userId': identity.userId, 'source.epoch': identity.epoch })
      .max({ endSample: 'source.endSample' }).first();
    const endSample = row?.endSample == null ? undefined : Number(row.endSample);

    return Number.isSafeInteger(endSample) && endSample! >= 0 ? endSample : undefined;
  }

  async claim(identity: VoiceIdentity, entry: VoiceTranscriptEntry, owner: string, now: number, finalizing = false): Promise<boolean> {
    if (entry.sessionId !== identity.sessionId || entry.epoch !== identity.epoch || entry.speaker !== 'assistant')
      return false;

    return this.db.transaction(async trx => {
      const current = await this.lockEntry(trx, identity, entry.id, entry.revision);

      if (!current)
        return false;

      const clip: VoiceMessageClip = {
        id: voiceClipJobId(entry),
        sessionId: entry.sessionId,
        epoch: entry.epoch,
        entryId: entry.id,
        revision: entry.revision,
        status: 'preparing',
        startSample: Math.round(entry.startMs * 24),
        endSample: Math.round(entry.endMs * 24),
        sources: [],
        gaps: []
      };

      await trx('voice_message_clips').insert({
        id: clip.id,
        sessionId: clip.sessionId,
        epoch: clip.epoch,
        entryId: clip.entryId,
        revision: clip.revision,
        status: clip.status,
        clip: JSON.stringify(clip),
        updatedAt: now
      })
        .onConflict(['sessionId', 'epoch', 'entryId', 'revision']).ignore();

      const existingQuery = trx('voice_message_clips').where({ id: clip.id }).first('clip');

      if (this.db.client.config.client === 'pg')
        existingQuery.forUpdate();

      const existing = await existingQuery;
      const claimedClip = { ...json<VoiceMessageClip>(existing.clip), finalized: undefined };

      return Boolean(await trx('voice_message_clips').where({ id: clip.id })
        .whereIn('status', finalizing ? ['preparing', 'partial', 'unavailable', 'available'] : ['preparing', 'partial', 'unavailable'])
        .where('attempts', '<', 6).where('retryAt', '<=', now)
        .where(query => query.whereNull('ownerId').orWhere('leaseExpiresAt', '<=', now))
        .update({
          ownerId: owner,
          clip: JSON.stringify(claimedClip),
          leaseExpiresAt: now + 30000,
          updatedAt: now,
          attempts: trx.raw('?? + 1', ['attempts'])
        }));
    });
  }

  async complete(identity: VoiceIdentity, clip: VoiceMessageClip, owner: string): Promise<boolean> {
    return this.db.transaction(async trx => {
      if (clip.sessionId !== identity.sessionId || clip.epoch !== identity.epoch
        || !await this.lockEntry(trx, identity, clip.entryId, clip.revision))
        return false;

      const updated = await trx('voice_message_clips').where({ id: clip.id, ownerId: owner })
        .where('leaseExpiresAt', '>', Date.now()).update({
          status: clip.status,
          mediaId: clip.mediaId ?? null,
          clip: JSON.stringify(clip),
          ownerId: null,
          leaseExpiresAt: 0,
          updatedAt: Date.now(),
          retryAt: Date.now() + 1000,
          startSample: clip.startSample,
          endSample: clip.endSample
        });

      if (!updated)
        return false;

      await this.references.replaceReferences(trx, 'voice_recording', clip.id, clip.mediaId ? [{ type: 'audio', mediaId: clip.mediaId }] : []);

      const obsolete = await trx('voice_message_clips').where({ sessionId: clip.sessionId, entryId: clip.entryId }).where('revision', '<', clip.revision).select('id');

      for (const row of obsolete)
        await this.references.replaceReferences(trx, 'voice_recording', row.id, []);

      return true;
    });
  }

  async current(sessionId: string, userId: string, entryId: string): Promise<VoiceMessageClip | undefined> {
    const row = await this.db('voice_message_clips as clip').join('voice_sessions as session', 'session.sessionId', 'clip.sessionId')
      .join('voice_entry_projections as entry', function() {
        this.on('entry.id', 'clip.entryId').andOn('entry.revision', 'clip.revision');
      })
      .where({ 'clip.sessionId': sessionId, 'session.userId': userId, 'clip.entryId': entryId }).first('clip.clip');

    return row ? json<VoiceMessageClip>(row.clip) : undefined;
  }

  async recoverable(
    now: number,
    limit: number
  ): Promise<Array<{ session: VoiceSessionRecord; entry: VoiceTranscriptEntry }>> {
    await this.expireExhaustedClaims(now);

    const rows = await this.db('voice_entry_projections as entry')
      .join('voice_sessions as session', 'session.sessionId', 'entry.sessionId')
      .join('realtime_entries as canonical', 'canonical.id', 'entry.id')
      .leftJoin('voice_message_clips as clip', function() {
        this.on('clip.entryId', 'entry.id').andOn('clip.revision', 'entry.revision');
      })
      .where('canonical.role', 'assistant')
      .whereExists(this.db('voice_media_bindings as media').select('media.sessionId').whereRaw('?? = ??', ['media.sessionId', 'session.sessionId']))
      .whereNotExists(this.db('voice_media_bindings as media').select('media.sessionId').whereRaw('?? = ??', ['media.sessionId', 'session.sessionId'])
        .whereIn('media.status', ['active', 'finalizing']).where('media.leaseExpiresAt', '>', now))
      .where(query => query.whereNull('clip.id').orWhere(retry => retry.whereIn('clip.status', ['preparing', 'partial', 'unavailable'])
        .where('clip.attempts', '<', 6).where('clip.retryAt', '<=', now)
        .where(lease => lease.whereNull('clip.ownerId').orWhere('clip.leaseExpiresAt', '<=', now))))
      .orderBy('clip.updatedAt').orderBy('entry.id').limit(Math.min(32, Math.max(1, limit))).select('session.state', 'entry.entry');

    return rows.map(row => ({ session: json<VoiceSessionRecord>(row.state), entry: json<VoiceTranscriptEntry>(row.entry) }));
  }

  private async expireExhaustedClaims(now: number): Promise<void> {
    const rows = await this.db('voice_message_clips').where({ status: 'preparing' }).where('attempts', '>=', 6)
      .where('leaseExpiresAt', '<=', now).limit(32).select('id', 'clip');

    for (const row of rows) {
      const clip = {
        ...json<VoiceMessageClip>(row.clip),
        status: 'unavailable',
        reason: 'storage_failed',
        mediaId: undefined
      };

      await this.db('voice_message_clips').where({ id: row.id, status: 'preparing' }).where('attempts', '>=', 6).where('leaseExpiresAt', '<=', now)
        .update({
          status: clip.status,
          clip: JSON.stringify(clip),
          ownerId: null,
          updatedAt: now
        });
    }
  }

  private async lockEntry(
    trx: Knex.Transaction,
    identity: VoiceIdentity,
    entryId: string,
    revision: number
  ): Promise<boolean> {
    let query = trx('voice_entry_projections as entry').join('voice_sessions as session', 'session.sessionId', 'entry.sessionId')
      .where({
        'entry.id': entryId,
        'entry.sessionId': identity.sessionId,
        'entry.revision': revision,
        'session.userId': identity.userId
      });

    if (!String(trx.client.config.client).includes('sqlite'))
      query = query.forUpdate('entry');

    const row = await query.first('entry.entry');

    return Boolean(row && json<VoiceTranscriptEntry>(row.entry).epoch === identity.epoch);
  }
}
