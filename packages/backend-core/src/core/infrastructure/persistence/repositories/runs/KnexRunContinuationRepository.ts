import { z } from 'zod';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { RunContinuationState } from '../../../../domain/models/runs/RunContinuationState.js';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import type { RunContinuationRepository } from '../../../../domain/ports/repositories/runs/RunContinuationRepository.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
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
