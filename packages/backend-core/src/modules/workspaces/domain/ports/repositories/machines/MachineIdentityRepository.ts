import type { ExecutionMachineIdentity, MachineEnrollment } from '../../../models/machines/ExecutionMachineIdentity.js';

export interface MachineIdentityRepository {
  createEnrollment(enrollment: MachineEnrollment): Promise<void>;
  consumeEnrollment(input: { tokenHash: string; machineId: string; publicKey: string;
    architecture: ExecutionMachineIdentity['architecture']; agentVersion: string; now: Date }): Promise<ExecutionMachineIdentity | null>;
  findMachine(machineId: string): Promise<ExecutionMachineIdentity | null>;
  rotateKey(input: { machineId: string; expectedPublicKey: string; expectedEpoch: number; newPublicKey: string; now: Date }): Promise<ExecutionMachineIdentity | null>;
  issueCredential(input: { machineId: string; epoch: number; hash: string; expiresAt: Date; now: Date }): Promise<boolean>;
  verifyCredential(input: { machineId: string; epoch: number; hash: string; now: Date }): Promise<ExecutionMachineIdentity | null>;
  revokeMachine(machineId: string, operatorUserId: string, now: Date): Promise<boolean>;
}
