import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { HostedGuestIdentityVerifier, HostedGuestIdentity } from '../../../domain/ports/providers/computers/HostedGuestIdentityVerifier.js';

export interface GuestPlacementProof {
  assignmentId: string; computerId: string; vmId: string; filesystemUuid: string; guestReleaseSha256: string;
}

export interface HostedGuestEnrollmentRepository {
  authorize(proof: GuestPlacementProof, identity: HostedGuestIdentity, grant?: { id: string; tokenHash: string; expiresAt: Date }): Promise<boolean>;
}

export class HostedGuestEnrollmentDenied extends Error {}

export class HostedGuestEnrollmentService {
  constructor(private readonly verifier: HostedGuestIdentityVerifier, private readonly repository: HostedGuestEnrollmentRepository,
    private readonly guestReleaseSha256: string, private readonly seconds: number) {}

  private async identity(token: string, proof: GuestPlacementProof) {
    if (proof.guestReleaseSha256 !== this.guestReleaseSha256) throw new HostedGuestEnrollmentDenied();
    return this.verifier.verify(token).catch(() => { throw new HostedGuestEnrollmentDenied(); });
  }

  async initialize(token: string, proof: GuestPlacementProof) {
    const identity = await this.identity(token, proof);
    if (!await this.repository.authorize(proof, identity)) throw new HostedGuestEnrollmentDenied();
    return { assignmentId: proof.assignmentId, filesystemUuid: proof.filesystemUuid };
  }

  async issue(token: string, proof: GuestPlacementProof) {
    const identity = await this.identity(token, proof);
    const enrollmentToken = 'gaia_machine_enrollment_' + randomBytes(32).toString('hex');
    const grant = { id: randomUUID(), expiresAt: new Date(Date.now() + this.seconds * 1000),
      tokenHash: createHash('sha256').update(enrollmentToken).digest('hex') };
    if (!await this.repository.authorize(proof, identity, grant)) throw new HostedGuestEnrollmentDenied();
    return { id: grant.id, expiresAt: grant.expiresAt, enrollmentToken };
  }
}
