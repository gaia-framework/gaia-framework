import type { Knex } from 'knex';
import { IdentitySchema } from '@gaia-framework/workspace-machine-protocol';
import type { WorkspaceLifecycleLease } from '../../../../domain/models/WorkspaceLifecycleLease.js';

export interface LeasedWorkspace {
  generation: number;
  status: string;
  gui: boolean | number;
  parentRunId: string | null;
  lifecycleLeaseOwner: string | null;
  lifecycleLeaseExpiresAt: Date | string | number | null;
}

export function lifecycleLease(input: WorkspaceLifecycleLease): WorkspaceLifecycleLease {
  if (!input || !Number.isSafeInteger(input.generation) || input.generation < 0) throw unavailable();
  if (!IdentitySchema.safeParse(input.workspaceId).success || !IdentitySchema.safeParse(input.owner).success) throw unavailable();
  return { workspaceId: input.workspaceId, owner: input.owner, generation: input.generation };
}

/** Call after Computer/machine ownership locks, before an operation is accepted or dispatched. */
export async function lockLeasedWorkspace(transaction: Knex.Transaction, binding: { workspaceId: string; computerId: string; userId: string },
  authority: WorkspaceLifecycleLease | undefined): Promise<LeasedWorkspace> {
  if (authority?.workspaceId !== binding.workspaceId) throw unavailable();
  const lease = lifecycleLease(authority);
  const query = transaction('workspace_runs').where({ id: binding.workspaceId, computerId: binding.computerId,
    userId: binding.userId, durable: true }).whereNot('status', 'deleted');
  if (transaction.client.config.client === 'pg') query.forUpdate();
  const workspace: LeasedWorkspace | undefined = await query.first('generation', 'status', 'gui', 'parentRunId', 'lifecycleLeaseOwner', 'lifecycleLeaseExpiresAt');
  if (workspace?.lifecycleLeaseOwner !== lease.owner || Number(workspace.generation) !== lease.generation) throw unavailable();
  const expiresAt = workspace.lifecycleLeaseExpiresAt === null ? Number.NaN : new Date(workspace.lifecycleLeaseExpiresAt).getTime();
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) throw unavailable();

  return workspace;
}

function unavailable() { return new Error('Machine workspace lifecycle lease is unavailable'); }
