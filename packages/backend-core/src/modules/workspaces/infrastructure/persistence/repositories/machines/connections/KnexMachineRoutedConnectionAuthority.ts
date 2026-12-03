import type { Knex } from 'knex';
import { copyMachineRouteAddress, type MachineRouteAddress, type MachineRouteResolution,
  type MachineRoutedCurrent, type MachineRoutedConnectionAuthority } from '../../../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';

import { requireInitialMachinePostgres, assertInitialMachineConnectionDomains } from './InitialMachineConnectionDomains.js';
import { locked } from './MachineConnectionAuthority.js';

/** Computer-first SQL subject/session/grant projection. Redis never supplies a v3 owner. */
export class KnexMachineRoutedConnectionAuthority implements MachineRoutedConnectionAuthority {
  constructor(private readonly database: Knex) { requireInitialMachinePostgres(database); }

  resolve(machineId: string): Promise<MachineRouteResolution> { return this.resolveFor(machineId, 'dispatch'); }

  private async resolveFor(machineId: string, access: 'dispatch' | 'management' | 'close'): Promise<MachineRouteResolution> {
    const owner: { computerId: string; userId: string } | undefined = await this.database('workspace_execution_machines')
      .where({ id: machineId }).first('computerId', 'userId');
    if (!owner) return { kind: 'unavailable' };
    try { return await this.database.transaction<MachineRouteResolution>(async transaction => {
      const computer = await locked(transaction('workspace_computers').where({ id: owner.computerId, userId: owner.userId }).whereNot('status', 'deleted')).first('id');
      if (!computer) return { kind: 'unavailable' };
      const row = await transaction.with('machine_route_clock', transaction.raw('SELECT clock_timestamp() AS now'))
        .from('workspace_machine_connection_heads as head')
        .join('workspace_machine_connections as session', 'head.connectionId', 'session.connectionId')
        .join('workspace_execution_machines as machine', 'machine.id', 'session.machineId')
        .join('workspace_computers as computer', 'computer.id', 'machine.computerId')
        .leftJoin('workspace_machine_credentials as grant', 'grant.id', 'session.credentialId')
        .crossJoin(transaction.raw('?? as ??', ['machine_route_clock', 'clock']))
        .where({ 'head.machineId': machineId, 'machine.status': 'enrolled', 'machine.computerId': owner.computerId }).whereNot('computer.status', 'deleted')
        .where('head.machineId', transaction.ref('session.machineId')).where('head.generation', transaction.ref('session.generation'))
        .where('computer.userId', transaction.ref('machine.userId'))
        .where('computer.assignmentGeneration', transaction.ref('machine.assignmentGeneration'))
        .where('session.assignmentGeneration', transaction.ref('machine.assignmentGeneration'))
        .where('session.credentialEpoch', transaction.ref('machine.credentialEpoch'))
        .whereNull('session.closedAt').where('session.expiresAt', '>', transaction.ref('clock.now'))
        .where(builder => builder.where('session.protocolVersion', 1).orWhere(v3 => v3.where('session.protocolVersion', 3)
          .where('grant.machineId', transaction.ref('machine.id')).where('grant.credentialEpoch', transaction.ref('machine.credentialEpoch'))
          .where('grant.expiresAt', transaction.ref('session.expiresAt')).where('grant.createdAt', '<=', transaction.ref('clock.now'))
          .where('grant.expiresAt', '>', transaction.ref('clock.now'))))
        .select('session.*', 'head.dispatchState', 'head.handoverId').first();
      if (!row || !Number.isFinite(new Date(row.expiresAt).getTime())
        || (access === 'dispatch' && row.dispatchState !== 'active')) return { kind: 'unavailable' };
      await assertInitialMachineConnectionDomains(transaction, machineId, owner.computerId, row.protocolVersion === 1);
      if (row.protocolVersion === 1) return { kind: 'legacy' };
      if (row.protocolVersion !== 3 || row.dispatchState !== 'active' || row.handoverId !== null
        || row.handoverCommitId !== null) return { kind: 'unavailable' };
      try {
        const address = copyMachineRouteAddress({ connection: { machineId: row.machineId, connectionId: row.connectionId, generation: Number(row.generation) },
          ownerInstanceId: row.routeOwnerInstanceId, routeRegistrationId: row.routeRegistrationId });
        if ((row.dispatchState === 'active') !== (row.handoverId === null)) return { kind: 'unavailable' };
        return { kind: 'current-v3', address, dispatchState: row.dispatchState, handoverId: row.handoverId,
          expiresAt: new Date(row.expiresAt), credentialEpoch: Number(row.credentialEpoch),
          assignmentGeneration: Number(row.assignmentGeneration), commitId: row.handoverCommitId };
      } catch { return { kind: 'unavailable' as const }; }
    }); } catch { return { kind: 'unavailable' }; }
  }

  async assertCurrent(expected: MachineRouteAddress, access: 'dispatch' | 'management' | 'close'): Promise<MachineRoutedCurrent> {
    const address = copyMachineRouteAddress(expected), current = await this.resolveFor(address.connection.machineId, access);
    if (current.kind !== 'current-v3' || !sameMachineRoute(current.address, address)
      || (access === 'dispatch' && current.dispatchState !== 'active')) throw new Error('Initial machine route is unavailable');
    return current;
  }
}

export function sameMachineRoute(one: MachineRouteAddress, two: MachineRouteAddress): boolean {
  return one.connection.machineId === two.connection.machineId && one.connection.connectionId === two.connection.connectionId
    && one.connection.generation === two.connection.generation && one.ownerInstanceId === two.ownerInstanceId
    && one.routeRegistrationId === two.routeRegistrationId;
}
