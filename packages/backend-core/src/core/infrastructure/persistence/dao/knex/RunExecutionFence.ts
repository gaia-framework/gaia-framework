import type { Knex } from 'knex';
import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import { RunRecoveryRequiredError } from '../../../../domain/errors/RunRecoveryRequiredError.js';
import { RunExecutionLeaseLostError } from '../../../../domain/errors/RunExecutionLeaseLostError.js';

/** Lock the lease before checking ownership; the check and mutation share a transaction. */
export async function assertRunExecutionFence(trx: Knex.Transaction, authority: RunExecutionAuthority): Promise<void> {
  try {
    await assertRunLeaseOwnership(trx, authority);
  } catch (error) {
    if (error instanceof RunExecutionLeaseLostError) throw new RunRecoveryRequiredError();

    throw error;
  }

  const run = await trx('runs').where({ id: authority.runId }).first('status', 'cancelRequestedAt');

  if (run?.status !== 'running' || run.cancelRequestedAt) {
    throw new RunRecoveryRequiredError();
  }
}

/** State transitions also use the lease, but may start queued or finalize cancelled Runs. */
export async function assertRunLeaseOwnership(trx: Knex.Transaction, authority: RunExecutionAuthority): Promise<void> {
  let query = trx('run_processing_leases').where({ runId: authority.runId });

  if (!String(trx.client.config.client).includes('sqlite')) {
    query = query.forUpdate();
  }

  const lease = await query.first();

  if (!lease || lease.ownerId !== authority.ownerId || new Date(lease.expiresAt).getTime() <= Date.now()) {
    throw new RunExecutionLeaseLostError();
  }
}
