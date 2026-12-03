import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { ArchivedRunMedia, RunMediaArchiveRepository } from '../../../../domain/ports/repositories/runs/RunMediaArchiveRepository.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { assertRunExecutionFence } from '../../dao/knex/RunExecutionFence.js';
import type { MediaReferenceRecorder } from '../media/KnexMediaReferenceRecorder.js';
import CoreTypes from '../../../di/types.js';

const recordSchema = z.object({
  runId: z.string().min(1), id: z.string().regex(/^[a-f0-9]{64}$/), format: z.string().min(1),
  media: z.object({ type: z.enum(['image', 'audio', 'video', 'document', 'file']), mediaId: z.string().min(1) }),
  protectedTemplate: z.array(z.unknown()).min(1),
});

@injectable()
export class KnexRunMediaArchiveRepository implements RunMediaArchiveRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MediaReferenceRecorder) private readonly media: MediaReferenceRecorder,
  ) {}

  async get(runId: string, id: string): Promise<ArchivedRunMedia | null> {
    const row = await this.db('run_context_media').where({ runId, id }).first();

    return row ? parse(row) : null;
  }

  async list(runId: string, after?: string, limit = 20): Promise<ArchivedRunMedia[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new RangeError('Invalid media page size');

    const query = this.db('run_context_media').where({ runId }).orderBy('id').limit(limit);

    if (after) query.andWhere('id', '>', after);

    return (await query).map(parse);
  }

  async put(value: ArchivedRunMedia, authority: RunExecutionAuthority): Promise<void> {
    if (value.runId !== authority.runId) throw new RunRecoveryRequiredError();

    recordSchema.parse(value);

    await this.db.transaction(async trx => {
      await assertRunExecutionFence(trx, authority);

      const previous = await trx('run_context_media').where({ runId: value.runId, id: value.id }).first();

      if (previous) return;

      await trx('run_context_media').insert({ runId: value.runId, id: value.id, record: JSON.stringify(value) });
      // Run deletion already releases this owner. The media remains pinned even
      // after its reference leaves the current continuation and delivery URLs expire.
      await this.media.addReferences(trx, 'run_continuation', value.runId, { archivedMedia: { [value.id]: value.media } });
    });
  }
}

function parse(row: { runId: string; id: string; record: string }): ArchivedRunMedia {
  try {
    const value = recordSchema.parse(JSON.parse(row.record));

    if (value.runId !== row.runId || value.id !== row.id) throw new Error('Invalid binding');

    return value as ArchivedRunMedia;
  } catch {
    throw new RunRecoveryRequiredError();
  }
}
