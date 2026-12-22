import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../di/types.js';
import type { ImageEditOperation, ImageEditOperationRepository } from '../../../../domain/ports/repositories/media/ImageEditOperationRepository.js';
import type { ImageEditResult } from '../../../../domain/models/images/ImageEditing.js';
import type { MediaReferenceRecorder } from './KnexMediaReferenceRecorder.js';

@injectable()
export class KnexImageEditOperationRepository implements ImageEditOperationRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MediaReferenceRecorder) private readonly references: MediaReferenceRecorder) {}

  async find(id: string, userId: string): Promise<ImageEditOperation | undefined> {
    const row = await this.db('image_edit_operations').where({ id, userId }).first();
    return row ? fromRow(row) : undefined;
  }

  async claim(input: Parameters<ImageEditOperationRepository['claim']>[0]) {
    return this.db.transaction(async trx => {
      const inserted = await trx('image_edit_operations').insert({ id: input.id, userId: input.userId,
        fingerprint: input.fingerprint, status: 'processing', expiresAt: input.expiresAt })
        .onConflict('id').ignore().returning('id');
      const claimed = inserted.length === 1;
      if (claimed) {
        await this.references.addReferences(trx, 'image_edit', input.id,
          input.sourceIds.map(mediaId => ({ type: 'image', mediaId })));
      }
      const row = await trx('image_edit_operations').where({ id: input.id, userId: input.userId }).first();
      if (!row) throw new Error('Image edit operation identity conflict');
      return { claimed, operation: fromRow(row) };
    });
  }

  async complete(id: string, userId: string, result: ImageEditResult): Promise<boolean> {
    return this.db.transaction(async trx => {
      const updated = await trx('image_edit_operations').where({ id, userId, status: 'processing' })
        .where('expiresAt', '>', Date.now()).update({ status: 'completed', result: JSON.stringify(result) });
      if (!updated) return false;
      if (result.layerDocumentId) {
        // Layer extraction retains the source's existing visibility and ownership.
        await this.references.deleteReferences(trx, 'image_edit', id);
        return true;
      }
      // Completed edit results are independently owned Library images, not permanent operation pins.
      const published = await trx('media').where({ userId, status: 'ready' }).whereIn('id', result.images.map(image => image.mediaId))
        .update({ listedAt: new Date(), referenceState: 'independent', updatedAt: new Date() });
      if (published !== result.images.length) throw new Error('Image edit outputs are unavailable for publication');
      await this.references.deleteReferences(trx, 'image_edit', id);
      return true;
    });
  }

  async fail(id: string, userId: string, status: 'failed' | 'unknown') {
    await this.db.transaction(async trx => {
      if (await trx('image_edit_operations').where({ id, userId, status: 'processing' }).update({ status })) {
        await this.references.deleteReferences(trx, 'image_edit', id);
      }
    });
  }

  async recoverExpired() {
    await this.db.transaction(async trx => {
      const rows = await trx('image_edit_operations').where({ status: 'processing' }).where('expiresAt', '<=', Date.now())
        .update({ status: 'unknown' }).returning('id');
      for (const row of rows) await this.references.deleteReferences(trx, 'image_edit', row.id);
      // User deletion cascades operation rows; remove any now-ownerless transient pins.
      await trx('media_references').where({ ownerType: 'image_edit' }).whereNotIn('ownerId', trx('image_edit_operations').select('id')).del();
    });
  }
}

function fromRow(row: Record<string, unknown>): ImageEditOperation {
  return { id: String(row.id), userId: String(row.userId), fingerprint: String(row.fingerprint),
    status: row.status as ImageEditOperation['status'],
    result: typeof row.result === 'string' ? JSON.parse(row.result) as ImageEditResult : row.result as ImageEditResult | undefined };
}
