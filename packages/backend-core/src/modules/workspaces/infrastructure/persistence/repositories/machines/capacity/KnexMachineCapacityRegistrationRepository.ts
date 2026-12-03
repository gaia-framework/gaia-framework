import { capturePossibleLegacyMachineCapacityHolds, assertPossibleLegacyCaptureConnectionTime } from './PossibleLegacyMachineCapacityHolds.js';
import type { Knex } from 'knex';
import { PendingMachineCapacityHandoffSchema, type PendingMachineCapacityHandoff, MachineCapacityPolicySchema } from '@gaia-framework/workspace-machine-protocol';
import {
  PendingMachineCapacityApprovalSchema, PENDING_CAPACITY_INVENTORY, pendingCapacityRegistrationReference,
  pendingCapacityUnavailable, type PendingMachineCapacityApproval, type PendingMachineCapacityRegistration
}
  from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import type { MachineCapacityRegistrationRepository, OwnedMachineCapacityStatus } from '../../../../../domain/ports/repositories/machines/capacity/MachineCapacityRegistrationRepository.js';
import { capacityAccounting, capacityInteger } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';

import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';
import { lockCurrentMachineConnection } from '../connections/MachineConnectionAuthority.js';
import { readInitialCapacityPublication } from './MachineInitialCapacityProjection.js';
import { completedInitialDisposition } from './KnexMachineInitialArmDispositionRepository.js';
import { assertPublishedInitialMachineCapacityLifecycle } from './KnexMachineCapacityActivationRepository.js';

type Row = Record<string, unknown>;
const registrations = 'workspace_machine_capacity_registrations';
const policies = 'workspace_machine_capacity_policies';

/** Pending approval and conservative possible-writer holds only. No inventory/watermark/active state is manufactured. */
export class KnexMachineCapacityRegistrationRepository implements MachineCapacityRegistrationRepository {
  constructor(private readonly knex: Knex) { }

  async inspectOwnedStatus(computerId: string, userId: string): Promise<OwnedMachineCapacityStatus | null> {
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async transaction => {
      await transaction.raw('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const computer: Row | undefined = await transaction('workspace_computers').where({ id: computerId, userId })
        .whereNot('status', 'deleted').first('id', 'assignmentGeneration');
      if (!computer) return null;
      const assignmentGeneration = safeCapacityGeneration(computer.assignmentGeneration);
      const machines: Row[] = await transaction('workspace_execution_machines').where({
        computerId, userId,
        assignmentGeneration, status: 'enrolled'
      }).select('id', 'credentialEpoch', 'publicKey');
      if (machines.length > 1) throw pendingCapacityUnavailable();
      const row: Row | undefined = await transaction(registrations).where({ computerId, userId }).first();
      const approval = row ? pendingApprovalForRow(row) : undefined;
      if (row && approval) await existingPending(transaction, approval, row);
      const aggregate = await transaction('workspace_machine_capacity_reservations').where({ computerId, accounting: 'held' })
        .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
      if (!aggregate) throw pendingCapacityUnavailable();
      const held = capacityAccounting({
        heldGenerations: aggregate.heldGenerations,
        cpuMillis: aggregate.cpuMillis ?? '0', memoryBytes: aggregate.memoryBytes ?? '0'
      });
      const state = await transaction('workspace_machine_capacity_state').where({ computerId }).first('computerId');
      const anyPolicy = await transaction(policies).where({ computerId }).first('id');
      const current = currentCapacityAssignment(approval, machines, userId, assignmentGeneration);
      const publication = current ? await readInitialCapacityPublication(transaction, approval, machines[0], assignmentGeneration) : undefined;
      // Native publication and its exact original/current bindings are mandatory; phase labels stay closed.
      const status = publication?.status ?? closedCapacityStatus(Boolean(state), Boolean(approval), Boolean(anyPolicy), current, held.heldGenerations);
      return {
        version: 1, computerId, machineId: machines.length ? String(machines[0].id) : null, assignmentGeneration, status,
        policy: approval ? {
          id: approval.policy.id, revision: approval.policy.revision,
          digest: approval.policyDigest, total: approval.policy.total
        } : null,
        activationGeneration: publication?.activationGeneration ?? null,
        held: { generations: String(held.heldGenerations), cpuMillis: String(held.cpuMillis), memoryBytes: String(held.memoryBytes) }
      };
    });
  }

  capturePendingLegacyHolds(machine: ExecutionMachineIdentity, fence: MachineConnectionFence) {
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, fence);
      const row: Row | undefined = await transaction(registrations).where({ computerId: machine.computerId }).first();
      if (!row) throw pendingCapacityUnavailable();
      const approval = pendingApprovalForRow(row), assignment = approval.policy.assignment;
      if (JSON.stringify([assignment.machineId, assignment.computerId, assignment.userId, assignment.assignmentGeneration])
        !== JSON.stringify([machine.id, machine.computerId, machine.userId, machine.assignmentGeneration])) throw pendingCapacityUnavailable();
      await lockPendingOwner(transaction, approval);
      await existingPending(transaction, approval, row);
      await completedInitialDisposition(transaction, machine.computerId, approval.policy);
      if (await transaction('workspace_machine_capacity_state').where({ computerId: machine.computerId }).first()) throw pendingCapacityUnavailable();
      const result = await capturePossibleLegacyMachineCapacityHolds(transaction, approval, machine, fence);
      await lockCurrentMachineConnection(transaction, machine, fence);
      await assertPossibleLegacyCaptureConnectionTime(transaction, machine, fence);
      return result;
    });
  }

  /** Commit possible legacy SQL charges before the authenticated OFFER is eligible to leave this owner. */
  preparePendingHandoff(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<PendingMachineCapacityHandoff | null> {
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, fence);
      const row: Row | undefined = await transaction(registrations).where({ computerId: machine.computerId }).first();
      if (!row) return null; // Genuine absence preserves the installed legacy protocol.
      const approval = pendingApprovalForRow(row);
      await lockPendingConnectionOwner(transaction, approval, machine, fence);
      const saved = await existingPending(transaction, approval, row);
      const initialDisposition = await completedInitialDisposition(transaction, machine.computerId, saved.approval.policy);
      const actual = saved.approval.policy.assignment;
      if (JSON.stringify([actual.machineId, actual.computerId, actual.userId, actual.assignmentGeneration])
        !== JSON.stringify([machine.id, machine.computerId, machine.userId, machine.assignmentGeneration])) throw pendingCapacityUnavailable();
      if (await transaction('workspace_machine_capacity_state').where({ computerId: machine.computerId }).first()) throw pendingCapacityUnavailable();
      await capturePossibleLegacyMachineCapacityHolds(transaction, approval, machine, fence);
      await lockCurrentMachineConnection(transaction, machine, fence);
      await assertPossibleLegacyCaptureConnectionTime(transaction, machine, fence);
      return PendingMachineCapacityHandoffSchema.parse({
        version: 1, registrationId: saved.id,
        policy: saved.approval.policy, policyDigest: saved.approval.policyDigest, ...(initialDisposition ? { initialDisposition } : {})
      });
    });
  }

  findPendingHandoff(machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<PendingMachineCapacityHandoff | null> {
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, fence);
      const row: Row | undefined = await transaction(registrations).where({ computerId: machine.computerId }).first();
      if (!row) return null; // Genuine absence preserves the installed legacy protocol.
      const approval = pendingApprovalForRow(row);
      await lockPendingConnectionOwner(transaction, approval, machine, fence);
      const saved = await existingPending(transaction, approval, row);
      const initialDisposition = await completedInitialDisposition(transaction, machine.computerId, saved.approval.policy);
      const actual = saved.approval.policy.assignment;
      if (JSON.stringify([actual.machineId, actual.computerId, actual.userId, actual.assignmentGeneration])
        !== JSON.stringify([machine.id, machine.computerId, machine.userId, machine.assignmentGeneration])) throw pendingCapacityUnavailable();
      await lockCurrentMachineConnection(transaction, machine, fence);
      return PendingMachineCapacityHandoffSchema.parse({
        version: 1, registrationId: saved.id,
        policy: saved.approval.policy, policyDigest: saved.approval.policyDigest, ...(initialDisposition ? { initialDisposition } : {})
      });
    });
  }

  registerPending(input: PendingMachineCapacityApproval): Promise<PendingMachineCapacityRegistration> {
    const approval = PendingMachineCapacityApprovalSchema.parse(input);
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async transaction => {
      await lockPendingOwner(transaction, approval);
      const existing: Row | undefined = await transaction(registrations).where({ computerId: approval.policy.assignment.computerId }).first();
      if (existing) return existingPending(transaction, approval, existing);
      await assertInitialAuthority(transaction, approval.policy.assignment.computerId);
      const createdAt = (await transaction.raw('select clock_timestamp() as now')).rows[0].now as Date;
      await transaction(policies).insert(policyRow(approval, createdAt));
      await transaction(registrations).insert({
        id: approval.policy.id, ...approval.policy.assignment,
        policyId: approval.policy.id, policyRevision: 1, phase: 'pending', approval: JSON.stringify(approval), createdAt
      });
      return result(approval, createdAt);
    });
  }
}

function safeCapacityGeneration(value: unknown): number {
  const generation = capacityInteger(value);
  if (generation > BigInt(Number.MAX_SAFE_INTEGER)) throw pendingCapacityUnavailable();
  return Number(generation);
}

function currentCapacityAssignment(approval: PendingMachineCapacityApproval | undefined, machines: Row[], userId: string,
  assignmentGeneration: number): boolean {
  const assignment = approval?.policy.assignment;
  return Boolean(assignment && machines.length === 1 && assignment.machineId === machines[0].id
    && assignment.userId === userId && assignment.assignmentGeneration === assignmentGeneration);
}

function closedCapacityStatus(state: boolean, approved: boolean, policy: boolean, current: boolean,
  heldGenerations: bigint): OwnedMachineCapacityStatus['status'] {
  if (state || approved && !current || policy && !approved || !approved && heldGenerations > 0n) return 'reconciliation-required';
  return approved ? 'pending' : 'unregistered';
}

function pendingApprovalForRow(row: Row): PendingMachineCapacityApproval {
  const approval = pendingApproval(row.approval), assignment = approval.policy.assignment;
  if (JSON.stringify([row.computerId, row.machineId, row.userId, row.assignmentGeneration, row.policyId, row.policyRevision])
    !== JSON.stringify([assignment.computerId, assignment.machineId, assignment.userId, assignment.assignmentGeneration, approval.policy.id, 1])) {
    throw pendingCapacityUnavailable();
  }
  return approval;
}

async function lockPendingOwner(transaction: Knex.Transaction, approval: PendingMachineCapacityApproval): Promise<void> {
  const assignment = approval.policy.assignment;
  const computer: Row | undefined = await transaction('workspace_computers').where({ id: assignment.computerId, userId: assignment.userId }).forUpdate().first();
  if (!computer || !['ready', 'stopped', 'draining', 'recovery_required'].includes(String(computer.status))) throw pendingCapacityUnavailable();
  const placement = json(computer.placement) as Record<string, unknown>;
  const actual = [computer.revision, computer.assignmentGeneration, placement.profileId, placement.profileRevision, placement.provider];
  const expected = [approval.computerRevision, assignment.assignmentGeneration, approval.policy.placement.profileId,
  approval.policy.placement.profileRevision, approval.provider];
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw pendingCapacityUnavailable();
  const machine = await transaction('workspace_execution_machines').where({
    id: assignment.machineId,
    computerId: assignment.computerId, userId: assignment.userId, assignmentGeneration: assignment.assignmentGeneration, status: 'enrolled'
  }).forUpdate().first('id');
  if (!machine) throw pendingCapacityUnavailable();
}

/** Only an already published native policy may follow a completed Computer lifecycle on an authenticated v3 route.
 * Initial registration, legacy capture and the unchanged-revision branch retain the original exact owner check. */
async function lockPendingConnectionOwner(transaction: Knex.Transaction, approval: PendingMachineCapacityApproval,
  machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<void> {
  const computer: Row | undefined = await transaction('workspace_computers').where({ id: machine.computerId, userId: machine.userId })
    .forUpdate().first('revision');
  const revision = Number(computer?.revision);
  if (!computer || !Number.isSafeInteger(revision) || revision < approval.computerRevision) throw pendingCapacityUnavailable();
  if (revision === approval.computerRevision) {
    await lockPendingOwner(transaction, approval);
    return;
  }
  await lockCurrentMachineConnection(transaction, machine, fence);
  const current = await transaction('workspace_machine_connections').where({
    machineId: machine.id, connectionId: fence.connectionId,
    generation: fence.generation, protocolVersion: 3
  }).whereNull('closedAt').first('connectionId');
  if (!current) throw pendingCapacityUnavailable();
  if (!await transaction.schema.hasTable('workspace_machine_capacity_active_generations')) throw pendingCapacityUnavailable();
  // This existing owner verifies every original READY/COMMIT/ACTIVE field, the SAME current published F/R
  // or its exact closed predecessor, current issued credential, complete lifecycle and original/completed policy set.
  await assertPublishedInitialMachineCapacityLifecycle(transaction, approval, machine, fence);
}

async function assertInitialAuthority(transaction: Knex.Transaction, computerId: string): Promise<void> {
  for (const table of [policies, 'workspace_machine_capacity_state', 'workspace_machine_capacity_reservations']) {
    if (await transaction(table).where({ computerId }).first()) throw pendingCapacityUnavailable();
  }
}

async function existingPending(transaction: Knex.Transaction, approval: PendingMachineCapacityApproval, row: Row): Promise<PendingMachineCapacityRegistration> {
  const saved = pendingApproval(row.approval);
  if (row.id !== approval.policy.id || row.phase !== 'pending' || JSON.stringify(saved) !== JSON.stringify(approval)) throw pendingCapacityUnavailable();
  const policy: Row | undefined = await transaction(policies).where({ id: approval.policy.id, revision: 1 }).first();
  if (!policy) throw pendingCapacityUnavailable();
  try { assertStoredPolicy(policy, approval); } catch { throw pendingCapacityUnavailable(); }
  return result(saved, new Date(row.createdAt as Date | string));
}

function assertStoredPolicy(row: Row, approval: PendingMachineCapacityApproval): void {
  const expected = policyRow(approval, new Date(0)), keys = Object.keys(expected).filter(key => key !== 'createdAt');
  for (const key of keys) {
    if (['policy', 'registrationReference', 'inventoryReference'].includes(key)) {
      if (JSON.stringify(json(row[key])) !== JSON.stringify(json(expected[key]))) throw pendingCapacityUnavailable();
    } else if (String(row[key]) !== String(expected[key])) throw pendingCapacityUnavailable();
  }
  if (JSON.stringify(MachineCapacityPolicySchema.parse(json(row.policy))) !== JSON.stringify(approval.policy)) throw pendingCapacityUnavailable();
}

function policyRow(approval: PendingMachineCapacityApproval, createdAt: Date): Row {
  const policy = approval.policy;
  return {
    id: policy.id, revision: 1, ...policy.assignment, cpuMillis: policy.total.cpuMillis, memoryBytes: String(policy.total.memoryBytes),
    policy: JSON.stringify(policy), digest: approval.policyDigest, configDigest: policy.configDigest, approvedSpecDigest: policy.approvedSpecDigest,
    profileId: policy.placement.profileId, profileRevision: policy.placement.profileRevision,
    registrationReference: JSON.stringify(pendingCapacityRegistrationReference(approval)),
    inventoryReference: JSON.stringify(PENDING_CAPACITY_INVENTORY), createdAt
  };
}

function result(approval: PendingMachineCapacityApproval, createdAt: Date): PendingMachineCapacityRegistration {
  if (!Number.isFinite(createdAt.getTime())) throw pendingCapacityUnavailable();
  return { id: approval.policy.id, phase: 'pending', admission: 'closed-prerequisites', inventoryVerified: false, approval, createdAt };
}

function pendingApproval(value: unknown): PendingMachineCapacityApproval {
  try { return PendingMachineCapacityApprovalSchema.parse(json(value)); } catch { throw pendingCapacityUnavailable(); }
}

function json(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) as unknown : value; }
