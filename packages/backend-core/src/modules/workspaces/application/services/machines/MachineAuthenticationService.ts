import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { inject, injectable, unmanaged } from 'inversify';
import type { MachineIdentityRepository } from '../../../domain/ports/repositories/machines/MachineIdentityRepository.js';
import type { ComputerRepository } from '../../../domain/ports/repositories/ComputerRepository.js';
import type { MachineEnrollmentAuthorizer } from '../../../domain/ports/providers/machines/MachineEnrollmentAuthorizer.js';
import type { MachineIdentityProof, MachineIdentityProofVerifier } from '../../../domain/ports/providers/machines/MachineIdentityProofVerifier.js';
import type { ExecutionMachineIdentity, MachineChallenge, MachineCredentialGrant } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import { MachineAuthenticationError } from '../../../domain/errors/MachineAuthenticationError.js';
import { WorkspaceTypes } from '../../../infrastructure/di/types.js';
import { MachineTypes } from '../../../infrastructure/di/machineTypes.js';

export interface MachineSecurityPolicy { audience: string; enrollmentSeconds: number; credentialSeconds: number }
interface MachineAuthenticationRequest { machineId: string; publicKey: string; nonce: string; signature: string }

@injectable()
export class MachineAuthenticationService {
  constructor(
    @inject(MachineTypes.IdentityRepository) private readonly identities: MachineIdentityRepository,
    @inject(WorkspaceTypes.ComputerRepository) private readonly computers: ComputerRepository,
    @inject(MachineTypes.EnrollmentAuthorizer) private readonly authorizer: MachineEnrollmentAuthorizer,
    @inject(MachineTypes.ProofVerifier) private readonly proofs: MachineIdentityProofVerifier,
    @inject(MachineTypes.SecurityPolicy) private readonly policy: MachineSecurityPolicy,
    @unmanaged() private readonly now: () => Date = () => new Date(),
  ) {
    validateSecurityPolicy(policy);
  }

  async createEnrollment(operatorUserId: string, userId: string, computerId: string) {
    const computer = await this.computers.findOwned(computerId, userId);
    if (computer?.status !== 'stopped') throw new MachineAuthenticationError();
    const constraints = await this.authorizer.assertEnrollmentAllowed(computer);
    const now = this.now(), token = `gaia_machine_enrollment_${randomBytes(32).toString('hex')}`;
    const expiresAt = new Date(now.getTime() + this.policy.enrollmentSeconds * 1000);
    const id = randomUUID();
    await this.identities.createEnrollment({ id, userId, computerId, operatorUserId, tokenHash: this.hash(token), expiresAt, createdAt: now,
      ...(constraints ? { expectedArchitecture: constraints.architecture } : {}) });

    return { id, enrollmentToken: token, expiresAt };
  }

  async enroll(input: MachineAuthenticationRequest & { enrollmentToken: string; architecture: ExecutionMachineIdentity['architecture']; agentVersion: string }, challenge: MachineChallenge): Promise<MachineCredentialGrant> {
    const tokenHash = this.hash(input.enrollmentToken);
    this.verifyProof(input, challenge, 'enroll', { enrollmentTokenHash: tokenHash });
    const machine = await this.identities.consumeEnrollment({ tokenHash, machineId: input.machineId, publicKey: input.publicKey,
      architecture: input.architecture, agentVersion: input.agentVersion, now: this.now() });
    if (!machine) throw new MachineAuthenticationError();
    return this.grant(machine);
  }

  async authenticate(input: MachineAuthenticationRequest, challenge: MachineChallenge): Promise<MachineCredentialGrant> {
    this.verifyProof(input, challenge, 'authenticate');
    const machine = await this.requireMachine(input.machineId, input.publicKey);
    return this.grant(machine);
  }

  async rotate(input: MachineAuthenticationRequest & { newPublicKey: string; newSignature: string }, challenge: MachineChallenge): Promise<MachineCredentialGrant> {
    const proof = this.verifyProof(input, challenge, 'rotate', { newPublicKey: input.newPublicKey });
    if (input.newPublicKey === input.publicKey || !this.proofs.verify(proof, input.newSignature, input.newPublicKey)) throw new MachineAuthenticationError();
    const current = await this.requireMachine(input.machineId, input.publicKey);
    const rotated = await this.identities.rotateKey({ machineId: current.id, expectedPublicKey: current.publicKey,
      expectedEpoch: current.credentialEpoch, newPublicKey: input.newPublicKey, now: this.now() });
    if (!rotated) throw new MachineAuthenticationError();

    return this.grant(rotated);
  }

  async authorizeCredential(machineId: string, epoch: number, credential: string): Promise<ExecutionMachineIdentity> {
    if (!Number.isSafeInteger(epoch) || epoch < 1 || credential.length > 2048) throw new MachineAuthenticationError();
    const machine = await this.identities.verifyCredential({ machineId, epoch, hash: this.hash(credential), now: this.now() });
    if (!machine) {
      if ((await this.identities.findMachine(machineId))?.status === 'revoked') throw new MachineAuthenticationError('revoked');
      throw new MachineAuthenticationError();
    }
    return machine;
  }

  async revoke(machineId: string, operatorUserId: string): Promise<void> {
    if (!await this.identities.revokeMachine(machineId, operatorUserId, this.now())) throw new MachineAuthenticationError();
    // Revocation proves loss of authority, never that an old storage writer has stopped.
  }

  private verifyProof(input: MachineAuthenticationRequest, challenge: MachineChallenge, purpose: MachineIdentityProof['purpose'],
    extra: Pick<MachineIdentityProof, 'newPublicKey' | 'enrollmentTokenHash'> = {}): MachineIdentityProof {
    if (challenge.audience !== this.policy.audience || !Number.isFinite(challenge.expiresAt.getTime()) || challenge.expiresAt.getTime() <= this.now().getTime()
      || challenge.nonce !== input.nonce) throw new MachineAuthenticationError('expired');
    const proof = { purpose, audience: challenge.audience, nonce: input.nonce, machineId: input.machineId, publicKey: input.publicKey, ...extra };
    if (!this.proofs.verify(proof, input.signature)) throw new MachineAuthenticationError();
    return proof;
  }

  private async requireMachine(id: string, publicKey: string): Promise<ExecutionMachineIdentity> {
    const machine = await this.identities.findMachine(id);
    if (!machine || machine.publicKey !== publicKey) throw new MachineAuthenticationError();
    if (machine.status !== 'enrolled') throw new MachineAuthenticationError('revoked');
    return machine;
  }

  private async grant(machine: ExecutionMachineIdentity): Promise<MachineCredentialGrant> {
    const credential = `gaia_machine_credential_${randomBytes(32).toString('hex')}`;
    const now = this.now(), expiresAt = new Date(now.getTime() + this.policy.credentialSeconds * 1000);
    if (!await this.identities.issueCredential({ machineId: machine.id, epoch: machine.credentialEpoch,
      hash: this.hash(credential), expiresAt, now })) throw new MachineAuthenticationError();
    return { machine, credential, expiresAt };
  }

  private hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
}

function validateSecurityPolicy(policy: MachineSecurityPolicy): void {
  let url: URL;
  try { url = new URL(policy.audience); }
  catch { throw new Error('Invalid machine security policy'); }
  if (!validAudience(url) || !validLifetime(policy.enrollmentSeconds, 600) || !validLifetime(policy.credentialSeconds, 300)) {
    throw new Error('Invalid machine security policy');
  }
}

function validAudience(url: URL): boolean {
  return url.protocol === 'wss:' && !url.username && !url.password && !url.search && !url.hash;
}

function validLifetime(seconds: number, maximum: number): boolean {
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= maximum;
}
