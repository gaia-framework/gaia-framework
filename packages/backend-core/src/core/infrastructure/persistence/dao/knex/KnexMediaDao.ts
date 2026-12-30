import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { MediaDao } from '../MediaDao.js';
import { Media } from '../../../../domain/models/media/Media.js';
import CoreTypes from '../../../di/types.js';
import {
  MediaInUseError,
  type MediaDeletionOptions,
  type MediaListQuery,
  type MediaPage,
  type MediaOrphanDeletionClaim,
  type MediaUploadClaimInput,
  type MediaUploadClaimResult,
  type MediaUploadFailureCategory,
} from '../../../../domain/ports/repositories/media/MediaRepository.js';

@injectable()
export class KnexMediaDao implements MediaDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async createOrClaimMediaUpload(input: MediaUploadClaimInput): Promise<MediaUploadClaimResult> {
    return this.knexClient.transaction(async trx => {
      const leaseExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);
      await trx('media')
        .insert(this.toRow({
          ...input.media,
          status: 'upload_pending',
          uploadLeaseToken: input.leaseToken,
          uploadLeaseExpiresAt: leaseExpiresAt,
          uploadAttempts: 1,
          lastUploadError: null,
          updatedAt: input.now,
        }))
        .onConflict(['bucket', 'key'])
        .ignore();

      let query = trx('media')
        .where({ bucket: input.media.bucket, key: input.media.key })
        .first();
      if (!this.isSqlite(trx)) query = query.forUpdate();
      let row = await query;
      if (!row) throw new Error('Media upload intent could not be created');
      this.assertMatchingUploadIntent(row, input.media);

      if (row.status === 'ready') return { state: 'ready', media: this.fromRow(row) };
      if (row.status === 'deletion_pending') {
        return { state: 'deletion_pending', media: this.fromRow(row) };
      }
      if (row.uploadLeaseToken === input.leaseToken) {
        return { state: 'claimed', media: this.fromRow(row), leaseToken: input.leaseToken };
      }

      let claim = trx('media')
        .where({ id: row.id, status: 'upload_pending' })
        .andWhere(builder => {
          builder.whereNull('uploadLeaseToken').orWhereNull('uploadLeaseExpiresAt');
          this.orWhereExpired(builder, input.now, trx);
        });
      const claimedRows = await claim.update({
        uploadLeaseToken: input.leaseToken,
        uploadLeaseExpiresAt: leaseExpiresAt,
        uploadAttempts: trx.raw('?? + 1', ['uploadAttempts']),
        lastUploadError: null,
        updatedAt: input.now,
      }).returning('*');
      if (claimedRows[0]) {
        return {
          state: 'claimed',
          media: this.fromRow(claimedRows[0]),
          leaseToken: input.leaseToken,
        };
      }

      row = await trx('media').where({ id: row.id }).first();
      if (!row) throw new Error('Media upload intent disappeared while claiming');
      if (row.status === 'ready') return { state: 'ready', media: this.fromRow(row) };
      if (row.status === 'deletion_pending') {
        return { state: 'deletion_pending', media: this.fromRow(row) };
      }
      return {
        state: 'busy',
        media: this.fromRow(row),
        retryAt: row.uploadLeaseExpiresAt ? new Date(row.uploadLeaseExpiresAt) : input.now,
      };
    });
  }

  async renewMediaUploadLease(id: string, leaseToken: string, leaseExpiresAt: Date): Promise<boolean> {
    const count = await this.knexClient('media')
      .where({ id, status: 'upload_pending', uploadLeaseToken: leaseToken })
      .update({ uploadLeaseExpiresAt: leaseExpiresAt, updatedAt: new Date() });
    return count === 1;
  }

  async completeMediaUpload(id: string, leaseToken: string): Promise<Media | null> {
    const rows = await this.knexClient('media')
      .where({ id, status: 'upload_pending', uploadLeaseToken: leaseToken })
      .update({
        status: 'ready',
        uploadLeaseToken: null,
        uploadLeaseExpiresAt: null,
        lastUploadError: null,
        updatedAt: new Date(),
      })
      .returning('*');
    return rows[0] ? this.fromRow(rows[0]) : null;
  }

  async recordMediaUploadFailure(
    id: string,
    leaseToken: string,
    errorCategory: MediaUploadFailureCategory,
  ): Promise<boolean> {
    const count = await this.knexClient('media')
      .where({ id, status: 'upload_pending', uploadLeaseToken: leaseToken })
      .update({
        uploadLeaseToken: null,
        uploadLeaseExpiresAt: null,
        lastUploadError: errorCategory.slice(0, 120),
        updatedAt: new Date(),
      });
    return count === 1;
  }

  async getAllMedia(): Promise<Media[]> {
    const rows = await this.knexClient('media').select();
    return rows.map(row => this.fromRow(row));
  }

  async getMedia(id: string): Promise<Media | null> {
    const media = await this.knexClient('media').where({ id }).first();
    return media ? this.fromRow(media) : null;
  }

  async getMediaByIds(ids: string[]): Promise<Media[]> {
    if (ids.length === 0) return [];
    const rows = await this.knexClient('media')
      .where({ status: 'ready' })
      .whereIn('id', [...new Set(ids)]);
    return rows.map(row => this.fromRow(row));
  }

  async getMediaForUser(id: string, userId: string): Promise<Media | null> {
    const row = await this.knexClient('media').where({ id, userId }).first();
    return row ? this.fromRow(row) : null;
  }

  async getMediaByIdsForUser(ids: string[], userId: string): Promise<Media[]> {
    if (ids.length === 0) return [];
    const rows = await this.knexClient('media')
      .where({ userId, status: 'ready' })
      .whereIn('id', [...new Set(ids)]);
    return rows.map(row => this.fromRow(row));
  }

  async getMediaByUserId(userId: string): Promise<Media[]> {
    const rows = await this.knexClient('media').where({ userId });
    return rows.map(row => this.fromRow(row));
  }

  async listMedia(query: MediaListQuery): Promise<MediaPage> {
    const limit = Math.max(1, Math.min(200, query.limit));
    let builder = this.knexClient('media')
      .where({ userId: query.userId, status: 'ready' });
    if (query.listedOnly !== false) builder = builder.whereNotNull('listedAt');
    if (query.type) builder = builder.andWhere({ type: query.type });
    if (query.origin) builder = builder.andWhere({ origin: query.origin });
    if (query.query?.trim()) {
      const term = query.query.trim().toLowerCase().replace(/[!%_]/g, '!$&');
      builder = builder.andWhere(nested => {
        for (const field of ['fileName', 'prompt', 'generationModel', 'mimeType', 'type', 'origin']) {
          const fieldTerm = field === 'origin' ? term.replaceAll(' ', '!_') : term;
          nested.orWhereRaw("LOWER(??) LIKE ? ESCAPE '!'", [field, `%${fieldTerm}%`]);
        }
      });
    }
    const direction = query.sort === 'oldest' ? 'asc' : 'desc';
    if (query.cursor) {
      builder = builder.andWhere(nested => {
        const comparator = direction === 'asc' ? '>' : '<';
        nested
          .where('createdAt', comparator, query.cursor!.createdAt)
          .orWhere(inner => inner
            .where('createdAt', query.cursor!.createdAt)
            .andWhere('id', comparator, query.cursor!.id));
      });
    }
    const rows = await builder
      .orderBy('createdAt', direction)
      .orderBy('id', direction)
      .limit(limit + 1);
    return {
      items: rows.slice(0, limit).map(row => this.fromRow(row)),
      hasMore: rows.length > limit,
    };
  }

  async updateMediaGenerationDetails(
    id: string,
    details: Pick<Media, 'prompt' | 'generationModel'>,
  ): Promise<Media> {
    const rows = await this.knexClient('media')
      .where({ id, status: 'ready' })
      .update({
        prompt: details.prompt,
        generationModel: details.generationModel,
        updatedAt: new Date(),
      })
      .returning('*');
    if (!rows[0]) throw new Error(`Ready media with ID ${id} not found for generation update.`);
    return this.fromRow(rows[0]);
  }

  async setMediaListed(id: string, userId: string, listed: boolean): Promise<Media | null> {
    const rows = await this.knexClient('media')
      .where({ id, userId, status: 'ready' })
      .update({ listedAt: listed ? new Date() : null, updatedAt: new Date() })
      .returning('*');
    return rows[0] ? this.fromRow(rows[0]) : null;
  }

  async activateStagedConnectedDeviceMedia(id: string, userId: string, listed = true): Promise<Media | null> {
    const now = new Date();
    const rows = await this.knexClient('media')
      .where({
        id,
        userId,
        status: 'ready',
        referenceState: 'pending_reference',
      })
      .whereIn('origin', ['connected_device', 'tool_output'])
      .whereNull('listedAt')
      .update({
        referenceState: listed ? 'independent' : 'referenced',
        listedAt: listed ? now : null,
        updatedAt: now,
      })
      .returning('*');
    if (rows[0]) return this.fromRow(rows[0]);
    const existing = await this.knexClient('media')
      .where({ id, userId, status: 'ready' })
      .whereIn('origin', ['connected_device', 'tool_output'])
      .first();
    const expectedReferenceState = listed ? 'independent' : 'referenced';
    const expectedListing = listed ? Boolean(existing?.listedAt) : !existing?.listedAt;
    return existing?.referenceState === expectedReferenceState && expectedListing ? this.fromRow(existing) : null;
  }

  async claimMediaDeletion(id: string, userId: string, options?: MediaDeletionOptions): Promise<Media | null> {
    return this.knexClient.transaction(async trx => {
      // A library save and cleanup compete on the same ready row. Apply the
      // listing condition to both the lock and the actual deletion claim.
      const candidate = trx('media').where({ id, userId });
      if (options?.unlistedOnly) candidate.whereNull('listedAt');
      let mediaQuery = candidate.clone().first();
      if (!String(trx.client.config.client).includes('sqlite')) mediaQuery = mediaQuery.forUpdate();
      const media = await mediaQuery;
      if (!media) return null;
      if (media.status === 'deletion_pending') return this.fromRow(media);
      const rows = await candidate
        .where({ status: 'ready' })
        .whereNotExists(trx('media_references').select(trx.raw('1')).where({ mediaId: id }))
        .update({ status: 'deletion_pending', listedAt: null, updatedAt: new Date() })
        .returning('*');
      if (rows[0]) return this.fromRow(rows[0]);
      const reference = await trx('media_references')
        .where({ mediaId: id })
        .count<{ count: string | number }>({ count: '*' })
        .first();
      if (Number(reference?.count ?? 0) > 0) throw new MediaInUseError(id);
      const authoritative = await trx('media').where({ id, userId }).first();
      return authoritative?.status === 'deletion_pending' ? this.fromRow(authoritative) : null;
    });
  }

  async claimOrphanMediaDeletions(olderThan: Date, limit: number): Promise<MediaOrphanDeletionClaim[]> {
    return this.knexClient.transaction(async trx => {
      const isSqlite = String(trx.client.config.client).includes('sqlite');
      let candidates = trx('media as candidate')
        .select('candidate.id', 'candidate.status')
        .whereNotExists(trx('media_references as reference')
          .select(trx.raw('1'))
          .whereRaw('?? = ??', ['reference.mediaId', 'candidate.id']))
        .andWhere(builder => builder
          .where(nested => nested
            .where('candidate.status', 'ready')
            .andWhere(ready => ready
              .where('candidate.referenceState', 'pending_reference')
              .orWhere(internal => internal
                .where('candidate.referenceState', 'referenced')
                .whereIn('candidate.origin', ['tool_output', 'realtime_audio'])
                .whereNull('candidate.listedAt'))))
          .orWhere(nested => {
            nested.where('candidate.status', 'upload_pending')
              .andWhere(lease => {
                lease.whereNull('candidate.uploadLeaseToken')
                  .orWhereNull('candidate.uploadLeaseExpiresAt');
                if (isSqlite) {
                  lease.orWhereRaw(
                    `case
                      when typeof(candidate.uploadLeaseExpiresAt) in ('integer', 'real')
                        then candidate.uploadLeaseExpiresAt <= ?
                      else datetime(candidate.uploadLeaseExpiresAt) <= datetime(?)
                    end`,
                    [Date.now(), new Date().toISOString()],
                  );
                } else {
                  lease.orWhere('candidate.uploadLeaseExpiresAt', '<=', new Date());
                }
              });
          }))
        .orderBy('candidate.updatedAt', 'asc')
        .limit(Math.max(1, Math.min(500, limit)));
      candidates = isSqlite
        ? candidates.andWhereRaw(
          `case
            when typeof(candidate.updatedAt) in ('integer', 'real')
              then candidate.updatedAt < ?
            else datetime(candidate.updatedAt) < datetime(?)
          end`,
          [olderThan.getTime(), olderThan.toISOString()],
        )
        : candidates.andWhere('candidate.updatedAt', '<', olderThan);
      if (!isSqlite) {
        candidates = candidates.forUpdate().skipLocked();
      }
      const rows = await candidates;
      const ids = rows.map(row => String(row.id));
      const originalStatus = new Map(rows.map(row => [String(row.id), String(row.status)]));
      if (ids.length === 0) return [];
      const now = new Date();
      let claim = trx('media')
        .whereIn('id', ids)
        .whereNotExists(trx('media_references as reference')
          .select(trx.raw('1'))
          .whereRaw('?? = ??', ['reference.mediaId', 'media.id']))
        .andWhere(builder => builder
          .where(nested => nested
            .where('status', 'ready')
            .andWhere(ready => ready
              .where('referenceState', 'pending_reference')
              .orWhere(internal => internal
                .where('referenceState', 'referenced')
                .whereIn('origin', ['tool_output', 'realtime_audio'])
                .whereNull('listedAt'))))
          .orWhere(nested => {
            nested.where('status', 'upload_pending')
              .andWhere(lease => {
                lease.whereNull('uploadLeaseToken').orWhereNull('uploadLeaseExpiresAt');
                if (isSqlite) {
                  lease.orWhereRaw(
                    `case
                      when typeof(uploadLeaseExpiresAt) in ('integer', 'real')
                        then uploadLeaseExpiresAt <= ?
                      else datetime(uploadLeaseExpiresAt) <= datetime(?)
                    end`,
                    [now.getTime(), now.toISOString()],
                  );
                } else {
                  lease.orWhere('uploadLeaseExpiresAt', '<=', now);
                }
              });
          }));
      claim = isSqlite
        ? claim.andWhereRaw(
          `case
            when typeof(updatedAt) in ('integer', 'real')
              then updatedAt < ?
            else datetime(updatedAt) < datetime(?)
          end`,
          [olderThan.getTime(), olderThan.toISOString()],
        )
        : claim.andWhere('updatedAt', '<', olderThan);
      const claimed = await claim
        .update({
          status: 'deletion_pending',
          listedAt: null,
          uploadLeaseToken: null,
          uploadLeaseExpiresAt: null,
          updatedAt: now,
        })
        .returning('*');
      return claimed.map(row => ({
        media: this.fromRow(row),
        reason: originalStatus.get(String(row.id)) === 'upload_pending'
          ? 'abandoned_upload'
          : 'unreferenced_ready',
      }));
    });
  }

  async getDeletionPendingMedia(limit: number): Promise<Media[]> {
    const rows = await this.knexClient('media')
      .where({ status: 'deletion_pending' })
      .orderBy('updatedAt', 'asc')
      .limit(Math.max(1, Math.min(500, limit)));
    return rows.map(row => this.fromRow(row));
  }

  async completeMediaDeletion(id: string): Promise<void> {
    await this.knexClient('media').where({ id, status: 'deletion_pending' }).del();
  }

  async countMediaReferences(id: string): Promise<number> {
    const row = await this.knexClient('media_references')
      .where({ mediaId: id })
      .count<{ count: string | number }>({ count: '*' })
      .first();
    return Number(row?.count ?? 0);
  }

  private toRow(media: Media): Record<string, unknown> {
    return {
      ...media,
      metadata: media.metadata ? JSON.stringify(media.metadata) : null,
      resolution: media.resolution ? JSON.stringify(media.resolution) : null,
    };
  }

  private fromRow(row: Record<string, any>): Media {
    return {
      ...row,
      fileSize: Number(row.fileSize),
      metadata: this.parseJson(row.metadata),
      resolution: this.parseJson(row.resolution),
      duration: row.duration === null || row.duration === undefined ? null : Number(row.duration),
      listedAt: row.listedAt ? new Date(row.listedAt) : null,
      uploadLeaseToken: row.uploadLeaseToken ?? null,
      uploadLeaseExpiresAt: row.uploadLeaseExpiresAt ? new Date(row.uploadLeaseExpiresAt) : null,
      uploadAttempts: Number(row.uploadAttempts ?? 0),
      lastUploadError: row.lastUploadError ?? null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    } as Media;
  }

  private parseJson<T>(value: T | string | null | undefined): T | null {
    if (value === null || value === undefined) return null;
    return typeof value === 'string' ? JSON.parse(value) as T : value;
  }

  private assertMatchingUploadIntent(row: Record<string, any>, expected: Media): void {
    const immutableFields: Array<keyof Media> = [
      'userId',
      'type',
      'mimeType',
      'fileName',
      'contentHash',
      'fileSize',
      'origin',
    ];
    if (immutableFields.some(field => String(row[field]) !== String(expected[field]))) {
      throw new Error('Media storage location conflicts with an existing upload intent');
    }
  }

  private isSqlite(client: Knex): boolean {
    return String(client.client.config.client).includes('sqlite');
  }

  private orWhereExpired(builder: Knex.QueryBuilder, now: Date, client: Knex): void {
    if (this.isSqlite(client)) {
      builder.orWhereRaw(
        `case
          when typeof(uploadLeaseExpiresAt) in ('integer', 'real')
            then uploadLeaseExpiresAt <= ?
          else datetime(uploadLeaseExpiresAt) <= datetime(?)
        end`,
        [now.getTime(), now.toISOString()],
      );
      return;
    }
    builder.orWhere('uploadLeaseExpiresAt', '<=', now);
  }
}
