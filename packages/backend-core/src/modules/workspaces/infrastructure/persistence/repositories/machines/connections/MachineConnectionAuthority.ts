import type { Knex } from 'knex';
import { assertInitialMachineConnectionDomains, initialMachineDatabaseClock } from './InitialMachineConnectionDomains.js';
import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';
import { MachineRouteUnavailableError } from '../../../../../../../shared/domain/errors/MachineRouteUnavailableError.js';

/** Lock order is Computer, machine, connection head, session, then any operation row. */
export async function lockMachineConnectionOwner(transaction: Knex.Transaction, machine: ExecutionMachineIdentity): Promise<void> {
  if (!await lockedMachineOwnerId(transaction, machine).first()) throw new Error('Machine connection authority is unavailable');
}

/** Each scalar lookup must produce and lock its matching parent before the outer
 * row can match. Both IDs are primary keys. PostgreSQL keeps all locks until commit. */
function lockedMachineOwnerId(transaction: Knex.Transaction, machine: ExecutionMachineIdentity) {
  const computerId = locked(transaction('workspace_computers').select('id').where({ id: machine.computerId,
    userId: machine.userId, assignmentGeneration: machine.assignmentGeneration }).whereNot('status', 'deleted'));
  return locked(transaction('workspace_execution_machines').select('id').where({ id: machine.id,
    userId: machine.userId, assignmentGeneration: machine.assignmentGeneration, credentialEpoch: machine.credentialEpoch,
    status: 'enrolled' }).where('computerId', '=', computerId));
}

export async function lockCurrentMachineConnection(transaction: Knex.Transaction, machine: ExecutionMachineIdentity,
  fence: MachineConnectionFence, access: 'management' | 'dispatch' | 'accepted-settlement' = 'management'): Promise<void> {
  const check = await lockedConnectionCheck(transaction, machine, fence, access);
  await check();
}

/** Both checks run inside one read-only operation on the same transaction. Row locks
 * already fence assignment, credential epoch, connection head and session until commit.
 * Time and the optional domain tables are checked afresh on each side of the read. */
export async function readWithCurrentMachineConnection<T>(transaction: Knex.Transaction, machine: ExecutionMachineIdentity,
  fence: MachineConnectionFence, read: () => Promise<T>): Promise<T> {
  const check = await lockedConnectionCheck(transaction, machine, fence, 'management');
  await check();
  const result = await read();
  await check();
  return result;
}

async function lockedConnectionCheck(transaction: Knex.Transaction, machine: ExecutionMachineIdentity,
  fence: MachineConnectionFence, access: 'management' | 'dispatch' | 'accepted-settlement') {
  if (fence.machineId !== machine.id) throw new Error('Machine connection authority is unavailable');
  const head = await locked(transaction('workspace_machine_connection_heads')
    .where({ connectionId: fence.connectionId, generation: fence.generation })
    .where('machineId', '=', lockedMachineOwnerId(transaction, machine))).first();
  // Distinguish an unavailable route from loss of its original owner's authority.
  if (!head) await lockMachineConnectionOwner(transaction, machine);
  const connection = await locked(transaction('workspace_machine_connections').where({ ...connectionKey(fence),
    credentialEpoch: machine.credentialEpoch, assignmentGeneration: machine.assignmentGeneration })).first();

  return async () => {
    const now = transaction.client.config.client === 'pg' ? await initialMachineDatabaseClock(transaction) : new Date();
    // A reconnectable route must first match the original owner, assignment and credential epoch.
    if (!connection) throw new Error('Machine connection authority is unavailable');
    if (!head || connection.closedAt != null || new Date(connection.expiresAt).getTime() <= now.getTime()) throw new MachineRouteUnavailableError();
    if (access === 'dispatch' && head.dispatchState === 'quiescing') throw new Error('Machine connection authority is unavailable');
    if (connection.protocolVersion === 1 && transaction.client.config.client === 'pg') {
      await assertInitialMachineConnectionDomains(transaction, machine.id, machine.computerId, true);
    }
    if (connection.protocolVersion === 3) {
      await assertInitialMachineConnectionDomains(transaction, machine.id, machine.computerId);
      const grant = await locked(transaction('workspace_machine_credentials').where({ id: connection.credentialId,
        machineId: machine.id, credentialEpoch: machine.credentialEpoch })).first();
      const current = await initialMachineDatabaseClock(transaction);
      if (head.dispatchState !== 'active' || head.handoverId != null || connection.handoverCommitId != null
        || !connection.routeOwnerInstanceId || !connection.routeRegistrationId || !grant
        || (grant.authorityPurpose != null && grant.authorityPurpose !== 'normal')
        || new Date(grant.expiresAt).getTime() !== new Date(connection.expiresAt).getTime()
        || new Date(grant.createdAt).getTime() > current.getTime() || new Date(grant.expiresAt).getTime() <= current.getTime()) {
        throw new Error('Initial v3 machine connection authority is unavailable');
      }
    }
  };
}

export function locked(query: Knex.QueryBuilder): Knex.QueryBuilder {
  if (query.client.config.client === 'pg') query.forUpdate();
  return query;
}

export function connectionKey(fence: MachineConnectionFence): MachineConnectionFence {
  return { machineId: fence.machineId, connectionId: fence.connectionId, generation: fence.generation };
}
