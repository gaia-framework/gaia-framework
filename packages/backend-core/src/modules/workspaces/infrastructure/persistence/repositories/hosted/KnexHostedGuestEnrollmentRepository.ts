import type { Knex } from 'knex';
import type { GuestPlacementProof, HostedGuestEnrollmentRepository } from '../../../../application/services/computers/HostedGuestEnrollmentService.js';
import type { HostedGuestIdentity } from '../../../../domain/ports/providers/computers/HostedGuestIdentityVerifier.js';
import type { HostedComputerAllocation } from '../../../../domain/models/HostedComputerAllocation.js';

export class KnexHostedGuestEnrollmentRepository implements HostedGuestEnrollmentRepository {
  constructor(private readonly db: Knex, private readonly scope: string, private readonly revisions: ReadonlyMap<string, string>) {}

  async authorize(p: GuestPlacementProof, identity: HostedGuestIdentity, grant?: { id: string; tokenHash: string; expiresAt: Date }) {
    const expected = this.scope + '/providers/Microsoft.Compute/virtualMachines/gaia-' + p.assignmentId.replaceAll('-', '');
    if (identity.vmResourceId !== undefined && identity.vmResourceId.toLowerCase() !== expected.toLowerCase()) return false;
    return this.db.transaction(async trx => {
      const c = await trx('workspace_computers').where({ id: p.computerId, status: 'starting', assignmentGeneration: 0 }).forUpdate().first();
      const revision = c && this.revisions.get(c.defaultProfileId);
      if (!revision || c.placement.profileId !== c.defaultProfileId || c.placement.profileRevision !== revision) return false;
      const a = await trx<HostedComputerAllocation>('workspace_hosted_allocations').where({ assignmentId: p.assignmentId,
        computerId: c.id, userId: c.userId, state: 'preparing', principalId: identity.principalId, vmIdentity: p.vmId,
        filesystemUuid: p.filesystemUuid, profileRevision: revision }).forUpdate().first();
      if (!a?.diskIdentity || !a.nicIdentity) return false;
      if (await trx('workspace_execution_machines').where({ computerId: c.id }).first('id')) return false;
      const now = new Date();
      if (!grant) {
        if (a.initializeGrantedAt) return false;
        await trx('workspace_hosted_allocations').where({ assignmentId: a.assignmentId }).update({ initializeGrantedAt: now });
        return true;
      }
      if (!a.initializeGrantedAt) return false;
      // Supersede a lost response only for the same authenticated VM. Original token hashes stay auditable.
      await trx('workspace_machine_enrollments').where({ hostedAssignmentId: a.assignmentId }).whereNull('usedAt')
        .where('expiresAt', '>', now).update({ expiresAt: now });
      await trx('workspace_machine_enrollments').insert({ ...grant, computerId: c.id, userId: c.userId, createdAt: now,
        expectedArchitecture: 'linux/amd64', operatorUserId: 'azure-vm:' + identity.principalId, hostedAssignmentId: a.assignmentId });
      return true;
    });
  }
}
