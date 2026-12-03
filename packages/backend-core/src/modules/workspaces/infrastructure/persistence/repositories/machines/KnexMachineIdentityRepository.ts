import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import type { ExecutionMachineIdentity, MachineEnrollment } from '../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineIdentityRepository } from '../../../../domain/ports/repositories/machines/MachineIdentityRepository.js';

type MachineRow = Omit<ExecutionMachineIdentity, 'createdAt' | 'revokedAt'> & { createdAt: Date | string | number; revokedAt: Date | string | number | null };

@injectable()
export class KnexMachineIdentityRepository implements MachineIdentityRepository {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  async createEnrollment(enrollment: MachineEnrollment): Promise<void> {
    await this.knex.transaction(async transaction => {
      const computer = await this.lockComputer(transaction, enrollment.computerId, enrollment.userId);
      if (computer?.status !== 'stopped') throw new Error('Computer is unavailable for enrollment');
      if (await transaction('workspace_execution_machines').where({ computerId: computer.id }).first('id')) {
        throw new Error('Existing machine requires confirmed writer fencing before replacement');
      }
      await transaction('workspace_machine_enrollments').insert(enrollment);
    });
  }

  async consumeEnrollment(input: Parameters<MachineIdentityRepository['consumeEnrollment']>[0]): Promise<ExecutionMachineIdentity | null> {
    return this.knex.transaction(async transaction => {
      const token = await transaction('workspace_machine_enrollments').where({ tokenHash: input.tokenHash }).first();
      if (!token || (token.expectedArchitecture && token.expectedArchitecture !== input.architecture)) return null;
      const computer = await this.lockComputer(transaction, token.computerId, token.userId);
      if (!computer) return null;
      if (token.hostedAssignmentId) {
        if (computer.status !== 'starting' || computer.assignmentGeneration !== 0) return null;
        const owned = await transaction('workspace_hosted_allocations').where({ assignmentId: token.hostedAssignmentId,
          computerId: computer.id, userId: token.userId, state: 'preparing' }).whereNotNull('vmIdentity').whereNotNull('principalId').forUpdate().first('assignmentId');
        if (!owned) return null;
      } else if (computer.status !== 'stopped') return null;
      const unused = await transaction('workspace_machine_enrollments').where({ id: token.id }).whereNull('usedAt').where('expiresAt', '>', input.now).first('id');
      if (!unused || await transaction('workspace_execution_machines').where({ computerId: computer.id }).first('id')) return null;
      const machine: ExecutionMachineIdentity = { id: input.machineId, userId: token.userId, computerId: token.computerId,
        assignmentGeneration: Number(computer.assignmentGeneration) + 1, credentialEpoch: 1, publicKey: input.publicKey,
        architecture: input.architecture, agentVersion: input.agentVersion, status: 'enrolled', createdAt: input.now };
      await transaction('workspace_execution_machines').insert(machine);
      await transaction('workspace_machine_enrollments').where({ id: token.id }).whereNull('usedAt').update({ usedAt: input.now, machineId: machine.id });
      await transaction('workspace_computers').where({ id: computer.id, userId: machine.userId })
        .update({ assignmentGeneration: machine.assignmentGeneration,
          // The still-pending hosted Start owns this revision until the new machine authenticates its route.
          ...(!token.hostedAssignmentId ? { revision: transaction.raw('?? + 1', ['revision']) } : {}), updatedAt: input.now });
      await this.event(transaction, machine, 'enrolled', input.now, undefined, token.operatorUserId);
      return machine;
    });
  }

  async findMachine(machineId: string): Promise<ExecutionMachineIdentity | null> {
    const row: MachineRow | undefined = await this.knex('workspace_execution_machines').where({ id: machineId }).first();
    return row ? this.domain(row) : null;
  }

  async rotateKey(input: Parameters<MachineIdentityRepository['rotateKey']>[0]): Promise<ExecutionMachineIdentity | null> {
    return this.knex.transaction(async transaction => {
      const current = await this.lockMachine(transaction, input.machineId);
      if (current?.status !== 'enrolled' || current.publicKey !== input.expectedPublicKey || current.credentialEpoch !== input.expectedEpoch) return null;
      const rotated = { ...current, publicKey: input.newPublicKey, credentialEpoch: current.credentialEpoch + 1 };
      await transaction('workspace_execution_machines').where({ id: current.id, credentialEpoch: current.credentialEpoch })
        .update({ publicKey: rotated.publicKey, credentialEpoch: rotated.credentialEpoch });
      await this.event(transaction, rotated, 'rotated', input.now, current.publicKey);
      return rotated;
    });
  }

  async issueCredential(input: Parameters<MachineIdentityRepository['issueCredential']>[0]): Promise<boolean> {
    const observed = await this.findMachine(input.machineId);
    if (!observed) return false;
    return this.knex.transaction(async transaction => {
      const computer = await this.lockComputer(transaction, observed.computerId, observed.userId);
      const machine = await this.lockMachine(transaction, input.machineId);
      if (!computer || machine?.status !== 'enrolled' || Number(computer.assignmentGeneration) !== machine.assignmentGeneration || machine.credentialEpoch !== input.epoch || input.expiresAt <= input.now) return false;
      await transaction('workspace_machine_credentials').insert({ id: randomUUID(), machineId: input.machineId,
        credentialEpoch: input.epoch, tokenHash: input.hash, createdAt: input.now, expiresAt: input.expiresAt });
      return true;
    });
  }

  async verifyCredential(input: Parameters<MachineIdentityRepository['verifyCredential']>[0]): Promise<ExecutionMachineIdentity | null> {
    const row: MachineRow | undefined = await this.knex('workspace_execution_machines as machine')
      .join('workspace_machine_credentials as credential', 'machine.id', 'credential.machineId')
      .join('workspace_computers as computer', 'machine.computerId', 'computer.id')
      .where({ 'machine.id': input.machineId, 'machine.status': 'enrolled', 'machine.credentialEpoch': input.epoch,
        'credential.credentialEpoch': input.epoch, 'credential.tokenHash': input.hash })
      .whereNot('computer.status', 'deleted').where('computer.userId', this.knex.ref('machine.userId'))
      .where('computer.assignmentGeneration', this.knex.ref('machine.assignmentGeneration'))
      .where('credential.expiresAt', '>', input.now).select('machine.*').first();
    return row ? this.domain(row) : null;
  }

  async revokeMachine(machineId: string, operatorUserId: string, now: Date): Promise<boolean> {
    const observed = await this.findMachine(machineId);
    if (!observed) return false;
    return this.knex.transaction(async transaction => {
      const computer = await this.lockComputer(transaction, observed.computerId, observed.userId);
      const machine = await this.lockMachine(transaction, machineId);
      if (!computer || !machine) return false;
      if (machine.status === 'revoked') return true;
      const revoked: ExecutionMachineIdentity = { ...machine, status: 'revoked', credentialEpoch: machine.credentialEpoch + 1, revokedAt: now };
      await transaction('workspace_execution_machines').where({ id: machineId }).update({ status: revoked.status,
        credentialEpoch: revoked.credentialEpoch, revokedAt: now, revokedByUserId: operatorUserId });
      await transaction('workspace_computers').where({ id: computer.id, userId: machine.userId })
        .update({ status: 'recovery_required', revision: transaction.raw('?? + 1', ['revision']), updatedAt: now });
      await this.event(transaction, revoked, 'revoked', now, machine.publicKey, operatorUserId);
      return true;
    });
  }

  private async lockComputer(transaction: Knex.Transaction, id: string, userId: string) {
    const query = transaction('workspace_computers').where({ id, userId }).whereNot('status', 'deleted');
    if (this.knex.client.config.client === 'pg') query.forUpdate();
    return (await query.first()) ?? null;
  }

  private async lockMachine(transaction: Knex.Transaction, id: string): Promise<ExecutionMachineIdentity | null> {
    const query = transaction('workspace_execution_machines').where({ id });
    if (this.knex.client.config.client === 'pg') query.forUpdate();
    const row: MachineRow | undefined = await query.first();
    return row ? this.domain(row) : null;
  }

  private async event(transaction: Knex.Transaction, machine: ExecutionMachineIdentity, kind: string, now: Date, previousPublicKey?: string, operatorUserId?: string) {
    await transaction('workspace_machine_identity_events').insert({ id: randomUUID(), machineId: machine.id, kind,
      credentialEpoch: machine.credentialEpoch, previousPublicKey: previousPublicKey ?? null, publicKey: machine.publicKey,
      operatorUserId: operatorUserId ?? null, createdAt: now });
  }

  private domain(row: MachineRow): ExecutionMachineIdentity {
    return { ...row, createdAt: new Date(row.createdAt), revokedAt: row.revokedAt ? new Date(row.revokedAt) : undefined };
  }
}
