import { z } from 'zod';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { RunContinuationState } from '../../../../domain/models/runs/RunContinuationState.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import type { RunContinuationRepository } from '../../../../domain/ports/repositories/runs/RunContinuationRepository.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { contentMediaPath, WORKING_CONTEXT_SCOPE } from '../../../../domain/services/media/ContentMediaPath.js';
import { assertRunExecutionFence } from '../../dao/knex/RunExecutionFence.js';
import type { MediaReferenceRecorder } from '../media/KnexMediaReferenceRecorder.js';
import CoreTypes from '../../../di/types.js';

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const bindingSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  codecVersion: z.number().int().positive(),
  transportIdentity: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});

const continuationSchema = z.object({
  version: z.literal(1),
  revision: counter,
  runId: z.string().min(1),
  rounds: counter,
  compactions: counter,
  contextCountingSkips: counter.optional(),
  appliedMediaReads: z.array(z.string().min(1)).optional(),
  steeringSequence: counter.optional(),
  contextRecoveryBoundary: z.string().min(1).optional(),
  binding: bindingSchema.optional(),
  externalProviderBinding: bindingSchema.optional(),
  checkpointId: z.string().min(1).optional(),
  inputBoundary: z.object({ checkpointId: z.string().min(1), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  canonicalProviderInput: z.literal(true).optional(),
  workingContext: z.array(z.unknown()).optional(),
});

@injectable()
export class KnexRunContinuationRepository implements RunContinuationRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly db: Knex,
    @inject(CoreTypes.MediaReferenceRecorder) private readonly media: MediaReferenceRecorder,
  ) {}

  async get(runId: string): Promise<RunContinuationState | null> {
    const row = await this.db('run_continuations').where({ runId }).first();

    return row ? readState(row) : null;
  }

  async releaseTransientMedia(runId: string, userId: string, mediaIds: readonly string[]): Promise<string[]> {
    if (!mediaIds.length) return [];

    return this.db.transaction(async trx => {
      const run = await trx('runs').where({ id: runId, userId }).forUpdate().first('status', 'triggerMessageId');
      if (!run || !['completed', 'failed', 'cancelled'].includes(run.status)) {
        throw new RunRecoveryRequiredError();
      }

      const sources = trx('media').whereIn('id', mediaIds)
        .where({ userId, type: 'image', origin: 'tool_output', status: 'ready' });
      // Saving the original does not retain private recovery data. A listed
      // image must belong to this Run before its hash can identify a copy.
      const inputs = await referencedInputs(trx, runId, run.triggerMessageId, sources);
      sources.where(query => query.whereNull('listedAt').orWhereIn('id', inputs));
      const ids = await transientPins(trx, runId, userId, sources);

      // Some providers encode bytes inside the encrypted context without a
      // media pin. In that case verify the source against this Run's input.
      if (!ids.length && !inputs.length) return [];
      await clearWorkingContext(trx, runId);
      if (!ids.length) return [];

      await trx('media_references').where({ ownerType: 'run_continuation', ownerId: runId })
        .whereIn('mediaId', ids).del();

      // The caller releases original IDs separately after removing message
      // references. Claim only private copies, atomically with detaching them.
      const copies = ids.filter(id => !mediaIds.includes(id));
      if (!copies.length) return [];

      const claimed = await trx('media').whereIn('id', copies)
        .where({ userId, status: 'ready' }).whereNull('listedAt')
        .whereNotExists(trx('media_references').select('mediaId').where('mediaId', trx.ref('media.id')))
        .update({ status: 'deletion_pending', updatedAt: new Date() }).returning('id');

      return claimed.map(row => row.id);
    });
  }

  async confirmUnchanged(authority: RunExecutionAuthority, revision: number): Promise<void> {
    await this.db.transaction(async trx => {
      await assertRunExecutionFence(trx, authority);
      const next = revision + 1;
      const state = String(trx.client.config.client).includes('sqlite')
        ? trx.raw("json_set(??, '$.revision', ?)", ['state', next])
        : trx.raw("jsonb_set(??::jsonb, '{revision}', to_jsonb(?::integer))", ['state', next]);
      const changed = await trx('run_continuations').where({ runId: authority.runId, revision })
        .update({ state, revision: next, updatedAt: new Date() });
      if (changed !== 1) throw new RunRecoveryRequiredError();
    });
  }

  async save(state: RunContinuationState, authority: RunExecutionAuthority, references?: unknown): Promise<RunContinuationState> {
    if (state.runId !== authority.runId) {
      throw new RunRecoveryRequiredError();
    }

    return await this.db.transaction(async trx => {
      await assertRunExecutionFence(trx, authority);
      const current = await trx('run_continuations').where({ runId: state.runId }).first();

      if ((current?.revision ?? 0) !== state.revision) {
        throw new RunRecoveryRequiredError();
      }

      const previous = current ? readState(current) : undefined;

      if (previous && (state.rounds < previous.rounds || state.compactions < previous.compactions
        || (state.steeringSequence ?? 0) < (previous.steeringSequence ?? 0)
        || (state.contextCountingSkips ?? 0) < (previous.contextCountingSkips ?? 0))) {
        throw new RunRecoveryRequiredError();
      }

      const next = { ...state, revision: state.revision + 1 };
      const row = { runId: state.runId, revision: next.revision, state: JSON.stringify(next), updatedAt: new Date() };

      if (current) {
        await trx('run_continuations').where({ runId: state.runId, revision: state.revision }).update(row);
      } else {
        await trx('run_continuations').insert(row);
      }

      await this.media.addReferences(trx, 'run_continuation', state.runId, references ?? next);

      return next;
    });
  }
}

function referencedInputs(
  trx: Knex.Transaction, runId: string, triggerMessageId: string, sources: Knex.QueryBuilder,
): Promise<string[]> {
  return trx('media_references').whereIn('mediaId', sources.clone().select('id'))
    .where(query => query.where({ ownerType: 'message', ownerId: triggerMessageId })
      .orWhere({ ownerType: 'run_continuation', ownerId: runId })
      .orWhere({ ownerType: 'run_snapshot', ownerId: runId }))
    .pluck('mediaId');
}

async function clearWorkingContext(trx: Knex.Transaction, runId: string): Promise<void> {
  const row = await trx('run_continuations').where({ runId }).forUpdate().first();
  if (!row) return;
  const state = readState(row);
  if (!state.workingContext) return;

  // Retain inspection counters and leave retries at the same revision.
  delete state.workingContext;
  state.revision++;
  await trx('run_continuations').where({ runId }).update({
    revision: state.revision, state: JSON.stringify(state), updatedAt: new Date(),
  });
}

// Provider inputs can be canonical IDs or fresh binary uploads. A matching
// hash alone is insufficient: identical uploads can belong to other features.
async function transientPins(trx: Knex.Transaction, runId: string, userId: string, sources: Knex.QueryBuilder): Promise<string[]> {
  const pins = trx('media_references').select('mediaId').where({ ownerType: 'run_continuation', ownerId: runId });
  const rows = await trx('media').select('id', 'key', 'origin')
    .whereIn('id', pins)
    .where({ userId, type: 'image', status: 'ready' })
    .where(query => query.whereIn('id', sources.clone().select('id'))
      .orWhere(copy => copy.where({ origin: 'uploaded' }).whereNull('listedAt')
        .whereIn('contentHash', sources.clone().select('contentHash'))))
    .orderBy('id').forUpdate();

  const prefix = contentMediaPath({ runId, userId, scope: WORKING_CONTEXT_SCOPE }) + '/';

  return rows.filter(row => row.origin === 'tool_output' || row.key.startsWith(prefix)).map(row => row.id);
}

function readState(row: { runId: string; revision: number; state: unknown }): RunContinuationState {
  try {
    const raw: unknown = typeof row.state === 'string' ? JSON.parse(row.state) : row.state;
    const parsed = continuationSchema.parse(raw);

    if (parsed.runId !== row.runId || parsed.revision !== row.revision) {
      throw new RunRecoveryRequiredError();
    }

    return parsed as RunContinuationState;
  } catch {
    // Unknown checkpoint versions or corrupt state must never become a fresh execution.
    throw new RunRecoveryRequiredError();
  }
}
