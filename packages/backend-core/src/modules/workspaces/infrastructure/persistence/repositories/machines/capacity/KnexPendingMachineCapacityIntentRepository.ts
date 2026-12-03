import { assertInitialNativeCapacityDomain } from './InitialNativeCapacityDomain.js';
import { WorkspaceCapacityFullError } from '../../../../../../../shared/domain/errors/WorkspaceCapacityFullError.js';
import type { Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import {
  ActiveCapacityEnsureOperationSchema, ActiveCapacityRetirementOperationSchema, MachineChannelConnectionFenceSchema, ActiveCapacityObservationSchema, CapacityEnsureOperationSchema, activeCapacityOperationDigest, capacityPolicyReference, machineCapacitySpecDigest, MachineCapacityPolicySchema, WorkspaceConnectionAuthoritySchema, machineCapacityPolicyDigest,
  type MachineCapacityPolicy
} from '@gaia-framework/workspace-machine-protocol';
import type { ActiveMachineCapacityIntentRepository } from '../../../../../domain/ports/repositories/machines/capacity/PendingMachineCapacityIntentRepository.js';
import type { WorkspaceMachineCapacityAuthorityProtector, WorkspaceMachineActiveCapacityAuthorityProtector } from '../../../../../domain/ports/providers/machines/WorkspaceMachineCapacityAuthorityProtector.js';
import {
  pendingCapacityOperation, assertPendingCapacityBudget, fitsMachineCapacityBudget, PendingCapacityEnsureDraftSchema, ActiveCapacityRetirementDraftSchema, type ActiveCapacityRetirementDraft, type PendingCapacityEnsureDraft,
  type PreparedPendingCapacityIntent
} from '../../../../../domain/models/machines/PendingMachineCapacityIntent.js';
import { PendingMachineCapacityApprovalSchema, pendingCapacityUnavailable } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import { capacityAccounting, capacityInteger } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';
import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';
import { lockCurrentMachineConnection } from '../connections/MachineConnectionAuthority.js';
import { lockLeasedWorkspace } from '../MachineWorkspaceLeaseAuthority.js';
import { capturePossibleLegacyMachineCapacityHolds, assertPossibleLegacyCaptureConnectionTime } from './PossibleLegacyMachineCapacityHolds.js';
import { assertPreparedCapacityLink, jsonValue } from './PendingMachineCapacityIntentValidation.js';

import { requireCurrentActiveMachineCapacity } from './KnexMachineCapacityActivationRepository.js';
import { assertNoCoveredUnresolvedNativeRetirement } from './NativeRetirementReconciliation.js';
import type { ActiveWorkspaceMachineOperationRecord } from '../../../../../domain/models/machines/WorkspaceMachineOperation.js';
const operations = 'workspace_machine_operations', reservations = 'workspace_machine_capacity_reservations';
type Registration = {
  approval: unknown; id: string; phase: string; policyId: string; policyRevision: number;
  computerId: string; machineId: string; userId: string; assignmentGeneration: number
};

interface SqlConnectionHead { machineId: unknown; connectionId: unknown; generation: unknown; }

/** This owner can charge and journal only. It cannot dispatch, activate or release even a rejected/unknown writer. */
export class KnexPendingMachineCapacityIntentRepository implements ActiveMachineCapacityIntentRepository {
  constructor(private readonly knex: Knex, private readonly protector: WorkspaceMachineCapacityAuthorityProtector,
    private readonly activeProtector?: WorkspaceMachineActiveCapacityAuthorityProtector) { }

  async requiresPreparation(computerId: string): Promise<boolean> {
    return Boolean(await this.knex('workspace_machine_capacity_registrations').where({ computerId }).first('id'));
  }

  async preparePendingEnsure(input: PendingCapacityEnsureDraft): Promise<PreparedPendingCapacityIntent | null> {
    const draft = PendingCapacityEnsureDraftSchema.parse(input);
    // The legacy branch acquires no new authority and uses its unchanged existing admission path.
    if (!await this.knex('workspace_machine_capacity_registrations').where({ computerId: draft.computerId }).first('id')) return null;
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async trx => {
      const computer = await trx('workspace_computers').where({ id: draft.computerId, userId: draft.userId }).forUpdate().first();
      if (computer?.status !== 'ready') throw pendingCapacityUnavailable();
      const registration: Registration | undefined = await trx('workspace_machine_capacity_registrations')
        .where({ computerId: draft.computerId }).first();
      if (!registration) throw pendingCapacityUnavailable();
      await assertInitialNativeCapacityDomain(trx, draft.computerId);
      const approval = PendingMachineCapacityApprovalSchema.parse(jsonValue(registration.approval));
      const policy = await this.policy(trx, draft, registration, approval, computer);
      const machine: ExecutionMachineIdentity | undefined = await trx('workspace_execution_machines')
        .where({
          id: policy.assignment.machineId, computerId: draft.computerId, userId: draft.userId,
          assignmentGeneration: policy.assignment.assignmentGeneration, status: 'enrolled'
        }).forUpdate().first();
      if (!machine) throw pendingCapacityUnavailable();
      const headRow = await trx<SqlConnectionHead>('workspace_machine_connection_heads').where({ machineId: machine.id })
        .forUpdate().first('machineId', 'connectionId', 'generation');
      if (!headRow) throw pendingCapacityUnavailable();
      const head = readCapacityConnectionHead(headRow);
      await lockCurrentMachineConnection(trx, machine, head);
      const binding = { workspaceId: draft.workspaceId, computerId: draft.computerId, userId: draft.userId };
      const workspace = await lockLeasedWorkspace(trx, binding, draft.lease);
      if (workspace.status !== 'starting' || Number(workspace.generation) !== draft.workspaceGeneration) throw pendingCapacityUnavailable();
      // Policy lock after workspace follows the existing admission ownership order.
      await trx('workspace_machine_capacity_policies').where({ id: policy.id, revision: policy.revision }).forUpdate().first('id');
      if (await trx('workspace_machine_capacity_state').where({ computerId: draft.computerId }).forUpdate().first('computerId')) {
        throw pendingCapacityUnavailable('Protected reconciliation/activation is not integrated');
      }
      await capturePossibleLegacyMachineCapacityHolds(trx, approval, machine, head);
      const existing = await trx(reservations).where({
        computerId: draft.computerId, machineId: machine.id,
        assignmentGeneration: machine.assignmentGeneration, workspaceId: draft.workspaceId, writerGeneration: draft.workspaceGeneration
      }).forUpdate().first();
      const prepared = existing ? await this.existing(trx, draft, policy, existing) : await this.insert(trx, draft, policy, machine, head);
      await this.currentTime(trx, draft, machine, head);
      return {
        operation: prepared, state: 'prepared', admission: 'closed-prerequisites',
        reconciliation: 'protected-all-writer-reconciliation-required', activation: 'unavailable'
      };
    }); // Awaited commit is part of the returned promise; no handoff on rollback/commit failure.
  }

  async prepareActiveEnsure(input: PendingCapacityEnsureDraft): Promise<ActiveWorkspaceMachineOperationRecord> {
    const draft = PendingCapacityEnsureDraftSchema.parse(input), protector = this.activeProtector;
    if (this.knex.client.config.client !== 'pg' || !protector) throw pendingCapacityUnavailable();
    return this.knex.transaction(async trx => {
      const computer = await trx('workspace_computers').where({ id: draft.computerId, userId: draft.userId }).forUpdate().first();
      if (computer?.status !== 'ready') throw pendingCapacityUnavailable();
      const registration: Registration | undefined = await trx('workspace_machine_capacity_registrations').where({ computerId: draft.computerId }).first();
      if (!registration) throw pendingCapacityUnavailable();
      const approval = PendingMachineCapacityApprovalSchema.parse(jsonValue(registration.approval));
      await assertInitialNativeCapacityDomain(trx, draft.computerId);
      const policy = MachineCapacityPolicySchema.parse(approval.policy);
      const machine: ExecutionMachineIdentity | undefined = await trx('workspace_execution_machines').where({
        id: policy.assignment.machineId,
        computerId: draft.computerId, userId: draft.userId, assignmentGeneration: policy.assignment.assignmentGeneration, status: 'enrolled'
      }).forUpdate().first();
      if (!machine) throw pendingCapacityUnavailable();
      await assertInitialNativeCapacityDomain(trx, draft.computerId, machine.id);
      const connectionRow = await trx<SqlConnectionHead>('workspace_machine_connection_heads').where({ machineId: machine.id }).forUpdate().first('machineId', 'connectionId', 'generation');
      if (!connectionRow) throw pendingCapacityUnavailable();
      const connection = readCapacityConnectionHead(connectionRow);
      await lockCurrentMachineConnection(trx, machine, connection);
      const workspace = await lockLeasedWorkspace(trx, { workspaceId: draft.workspaceId, computerId: draft.computerId, userId: draft.userId }, draft.lease);
      if (workspace.status !== 'starting' || Number(workspace.generation) !== draft.workspaceGeneration) throw pendingCapacityUnavailable();
      const publication = await requireCurrentActiveMachineCapacity(trx, machine, connection);
      await this.policy(trx, draft, registration, approval, computer, publication);
      if (publication.policy.approvedSpecDigest !== machineCapacitySpecDigest(draft.spec)) throw pendingCapacityUnavailable();
      const existing = await trx(reservations).where({
        computerId: draft.computerId, machineId: machine.id,
        assignmentGeneration: machine.assignmentGeneration, workspaceId: draft.workspaceId, writerGeneration: draft.workspaceGeneration
      }).forUpdate().first();
      let originalId: string | undefined;
      if (existing) {
        if (existing.accounting !== 'held') throw pendingCapacityUnavailable('Released writer generation cannot be reaccepted');
        const linked = await trx(operations).where({ capacityReservationId: existing.id, operationVersion: 3 }).forUpdate().first();
        if (linked) {
          const operation = ActiveCapacityEnsureOperationSchema.parse(jsonValue(linked.operation));
          const expected = activeEnsure(draft, policy, publication.reference, operation.id, String(existing.id), String(existing.ensureOperationId));
          if (JSON.stringify(operation) !== JSON.stringify(expected) || linked.lifecycleLeaseOwner !== draft.lease.owner
            || Number(linked.lifecycleLeaseGeneration) !== draft.lease.generation) throw pendingCapacityUnavailable();
          if (JSON.stringify(protector.openActiveCapacityEnsure(String(linked.protectedAuthority), operation)) !== JSON.stringify(draft.authority)) throw pendingCapacityUnavailable();
          await this.currentTime(trx, draft, machine, connection);
          await requireCurrentActiveMachineCapacity(trx, machine, connection, operation.activation);
          return activeResult(linked, operation);
        }
        const original = await trx(operations).where({ id: existing.ensureOperationId, operationVersion: 2, state: 'prepared' }).forUpdate().first();
        if (!original) throw pendingCapacityUnavailable('Original prepared intent is unavailable');
        const prior = CapacityEnsureOperationSchema.parse(jsonValue(original.operation));
        const expected = pendingCapacityOperation({ ...draft, operationId: prior.id }, policy, prior.reservation.id);
        if (JSON.stringify(prior) !== JSON.stringify(expected) || existing.requestDigest !== prior.requestDigest
          || existing.specDigest !== prior.specDigest || existing.origin !== 'accepted-v2'
          || JSON.stringify(this.protector.openCapacityEnsure(String(original.protectedAuthority), prior)) !== JSON.stringify(draft.authority)) throw pendingCapacityUnavailable();
        originalId = prior.id; // Original v2 row and reservation bytes remain immutable; this v3 row links them explicitly.
      }
      const operation = activeEnsure(draft, policy, publication.reference, draft.operationId,
        existing ? String(existing.id) : randomUUID(), existing ? String(existing.ensureOperationId) : draft.operationId);
      const aggregate = await trx(reservations).where({ computerId: draft.computerId, accounting: 'held' })
        .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
      if (!aggregate) throw pendingCapacityUnavailable();
      const held = capacityAccounting({ heldGenerations: aggregate.heldGenerations, cpuMillis: aggregate.cpuMillis ?? '0', memoryBytes: aggregate.memoryBytes ?? '0' });
      if (existing) {
        assertPendingCapacityBudget(policy.total, held, { ...draft.spec, cpuMillis: 0, memoryBytes: 0 });
      } else if (!fitsMachineCapacityBudget(policy.total, held, draft.spec)) {
        throw new WorkspaceCapacityFullError();
      }
      const protectedAuthority = protector.sealActiveCapacityEnsure(draft.authority, operation);
      const now = (await trx.raw('select clock_timestamp() as now')).rows[0].now;
      if (!existing) await trx(reservations).insert({
        id: operation.reservation.id, ...policy.assignment, workspaceId: draft.workspaceId,
        writerGeneration: draft.workspaceGeneration, policyId: policy.id, policyRevision: policy.revision, ensureOperationId: operation.id,
        requestDigest: operation.requestDigest, specDigest: operation.specDigest, cpuMillis: operation.spec.cpuMillis,
        memoryBytes: String(operation.spec.memoryBytes), origin: 'accepted-active-v3', accounting: 'held', startPhase: 'pending',
        acceptanceConnection: JSON.stringify({ ...connection, credentialEpoch: machine.credentialEpoch }), createdAt: now
      });
      const row = {
        id: operation.id, machineId: machine.id, computerId: draft.computerId, userId: draft.userId,
        assignmentGeneration: machine.assignmentGeneration, workspaceId: draft.workspaceId, workspaceGeneration: draft.workspaceGeneration,
        requestDigest: operation.requestDigest, operationVersion: 3, operation: JSON.stringify(operation), capacityReservationId: operation.reservation.id,
        reconciledFromOperationId: originalId ?? null, protectedAuthority, lifecycleLeaseOwner: draft.lease.owner,
        lifecycleLeaseGeneration: draft.lease.generation, capacityDispatchAuthority: JSON.stringify(publication.current),
        state: 'prepared', createdAt: now, updatedAt: now
      };
      await trx(operations).insert(row);
      await this.currentTime(trx, draft, machine, connection);
      await requireCurrentActiveMachineCapacity(trx, machine, connection, operation.activation);
      return activeResult(row, operation);
    });
  }

  async prepareActiveRetirement(input: ActiveCapacityRetirementDraft): Promise<ActiveWorkspaceMachineOperationRecord> {
    const draft = ActiveCapacityRetirementDraftSchema.parse(input);
    if (this.knex.client.config.client !== 'pg') throw pendingCapacityUnavailable();
    return this.knex.transaction(async trx => {
      const computer = await trx('workspace_computers').where({ id: draft.computerId, userId: draft.userId }).forUpdate().first();
      if (!computer || computer.status === 'deleted') throw pendingCapacityUnavailable();
      await assertInitialNativeCapacityDomain(trx, draft.computerId);
      const machine: ExecutionMachineIdentity | undefined = await trx('workspace_execution_machines').where({
        computerId: draft.computerId,
        userId: draft.userId, assignmentGeneration: computer.assignmentGeneration, status: 'enrolled'
      }).forUpdate().first();
      if (!machine) throw pendingCapacityUnavailable();
      await assertInitialNativeCapacityDomain(trx, draft.computerId, machine.id);
      const connectionRow = await trx<SqlConnectionHead>('workspace_machine_connection_heads').where({ machineId: machine.id }).forUpdate().first('machineId', 'connectionId', 'generation');
      if (!connectionRow) throw pendingCapacityUnavailable();
      const connection = readCapacityConnectionHead(connectionRow);
      await lockCurrentMachineConnection(trx, machine, connection);
      const workspace = await lockLeasedWorkspace(trx, { workspaceId: draft.workspaceId, computerId: draft.computerId, userId: draft.userId }, draft.lease);
      if (Number(workspace.generation) !== draft.workspaceGeneration || draft.fenceThroughGeneration < draft.workspaceGeneration
        || draft.kind === 'workspace.delete' && workspace.status !== 'deleting') throw pendingCapacityUnavailable();
      const publication = await requireCurrentActiveMachineCapacity(trx, machine, connection);
      const holds = await trx(reservations).where({ computerId: draft.computerId, userId: draft.userId, workspaceId: draft.workspaceId, accounting: 'held' })
        .where('writerGeneration', '<=', draft.fenceThroughGeneration).orderBy('writerGeneration').orderBy('id').limit(65).forUpdate();
      if (holds.length > 64) throw pendingCapacityUnavailable('A complete bounded original retirement set is required');
      const request = {
        version: 3 as const, id: draft.operationId, kind: draft.kind,
        binding: { ...publication.policy.assignment, workspaceId: draft.workspaceId, workspaceGeneration: draft.workspaceGeneration },
        policy: capacityPolicyReference(publication.policy), activation: publication.reference,
        fenceThroughGeneration: draft.fenceThroughGeneration,
        retirements: holds.map(hold => ({
          reservationId: hold.id, ensureOperationId: hold.ensureOperationId,
          workspaceGeneration: Number(hold.writerGeneration), specDigest: hold.specDigest
        }))
      };
      const operation = ActiveCapacityRetirementOperationSchema.parse({ ...request, requestDigest: activeCapacityOperationDigest(request) });
      await assertNoCoveredUnresolvedNativeRetirement(trx, operation, draft.lease);
      const existing = await trx(operations).where({ id: operation.id }).forUpdate().first();
      if (existing) {
        if (existing.operationVersion !== 3 || JSON.stringify(ActiveCapacityRetirementOperationSchema.parse(jsonValue(existing.operation))) !== JSON.stringify(operation)) throw pendingCapacityUnavailable();
        await lockLeasedWorkspace(trx, { workspaceId: draft.workspaceId, computerId: draft.computerId, userId: draft.userId }, draft.lease);
        await requireCurrentActiveMachineCapacity(trx, machine, connection, operation.activation);
        return {
          operation, lifecycleLease: {
            workspaceId: operation.binding.workspaceId, owner: String(existing.lifecycleLeaseOwner),
            generation: Number(existing.lifecycleLeaseGeneration)
          }, state: existing.state === 'prepared' ? 'prepared' : ActiveCapacityObservationSchema.parse({
            operationId: operation.id,
            requestDigest: operation.requestDigest, state: existing.state, ...(existing.code ? { code: existing.code } : {}),
            ...(existing.capacityRetirementProof ? { retirement: jsonValue(existing.capacityRetirementProof) } : {})
          }).state,
          createdAt: new Date(existing.createdAt), updatedAt: new Date(existing.updatedAt)
        };
      }
      const now = (await trx.raw('select clock_timestamp() as now')).rows[0].now;
      await trx(operations).insert({
        id: operation.id, ...publication.policy.assignment, workspaceId: draft.workspaceId,
        workspaceGeneration: draft.workspaceGeneration, requestDigest: operation.requestDigest, operation: JSON.stringify(operation),
        operationVersion: 3, capacityReservationId: null, protectedAuthority: null, reconciledFromOperationId: null,
        lifecycleLeaseOwner: draft.lease.owner, lifecycleLeaseGeneration: draft.lease.generation,
        capacityDispatchAuthority: JSON.stringify(publication.current), state: 'prepared', createdAt: now, updatedAt: now
      });
      await lockLeasedWorkspace(trx, { workspaceId: draft.workspaceId, computerId: draft.computerId, userId: draft.userId }, draft.lease);
      await requireCurrentActiveMachineCapacity(trx, machine, connection, operation.activation);
      return { operation, lifecycleLease: draft.lease, state: 'prepared', createdAt: new Date(now), updatedAt: new Date(now) };
    });
  }

  private async policy(trx: Knex.Transaction, draft: PendingCapacityEnsureDraft, registration: Registration,
    approval: ReturnType<typeof PendingMachineCapacityApprovalSchema.parse>, computer: Record<string, unknown>,
    publication?: Awaited<ReturnType<typeof requireCurrentActiveMachineCapacity>>): Promise<MachineCapacityPolicy> {
    const policy = MachineCapacityPolicySchema.parse(approval.policy), placement = jsonValue(computer.placement);
    const actual = [registration.id, registration.phase, registration.policyId, registration.policyRevision,
    registration.computerId, registration.machineId, registration.userId, registration.assignmentGeneration];
    const expected = [policy.id, 'pending', policy.id, policy.revision, policy.assignment.computerId, policy.assignment.machineId,
    policy.assignment.userId, policy.assignment.assignmentGeneration];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw pendingCapacityUnavailable();
    const revision = Number(computer.revision);
    if (!Number.isSafeInteger(revision) || revision < approval.computerRevision
      || !publication && revision !== approval.computerRevision) throw pendingCapacityUnavailable();
    // A later logical lifecycle revision is accepted only after this transaction
    // has proved the SAME current sealed native publication. Pending never gets this branch.
    if (publication && machineCapacityPolicyDigest(publication.policy) !== machineCapacityPolicyDigest(policy)) throw pendingCapacityUnavailable();
    assertPlacement(placement, draft);
    if (draft.profileId !== policy.placement.profileId || draft.profileRevision !== policy.placement.profileRevision) throw pendingCapacityUnavailable();
    if (Number(computer.assignmentGeneration) !== policy.assignment.assignmentGeneration) throw pendingCapacityUnavailable();
    const stored = await trx('workspace_machine_capacity_policies').where({ id: policy.id, revision: policy.revision }).first();
    if (!stored || stored.digest !== machineCapacityPolicyDigest(policy) || stored.configDigest !== policy.configDigest
      || JSON.stringify(MachineCapacityPolicySchema.parse(jsonValue(stored.policy))) !== JSON.stringify(policy)) throw pendingCapacityUnavailable();

    return policy;
  }

  private async existing(trx: Knex.Transaction, draft: PendingCapacityEnsureDraft, policy: MachineCapacityPolicy, hold: Record<string, unknown>) {
    const row: Record<string, unknown> | undefined = await trx(operations).where('id', String(hold.ensureOperationId)).forUpdate().first();
    if (!row) throw pendingCapacityUnavailable('Original capacity intent is missing');
    const operation = await assertPreparedCapacityLink(trx, row);
    const requested = pendingCapacityOperation({ ...draft, operationId: operation.id }, policy, operation.reservation.id);
    if (JSON.stringify(operation) !== JSON.stringify(requested) || row.lifecycleLeaseOwner !== draft.lease.owner
      || Number(row.lifecycleLeaseGeneration) !== draft.lease.generation) throw pendingCapacityUnavailable('Original capacity intent conflicts');
    // Validate original ciphertext against this exact final operation; never reseal/adopt a different callback authority.
    const original = this.protector.openCapacityEnsure(String(row.protectedAuthority), operation);
    if (JSON.stringify(original) !== JSON.stringify(WorkspaceConnectionAuthoritySchema.parse(draft.authority))) throw pendingCapacityUnavailable('Original supervisor authority conflicts');

    return operation;
  }

  private async insert(trx: Knex.Transaction, draft: PendingCapacityEnsureDraft, policy: MachineCapacityPolicy,
    machine: ExecutionMachineIdentity, connection: MachineConnectionFence) {
    const aggregate = await trx(reservations).where({ computerId: draft.computerId, accounting: 'held' })
      .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
    if (!aggregate) throw pendingCapacityUnavailable();
    const held = capacityAccounting({ heldGenerations: aggregate.heldGenerations, cpuMillis: aggregate.cpuMillis ?? '0', memoryBytes: aggregate.memoryBytes ?? '0' });
    const operation = pendingCapacityOperation(draft, policy, randomUUID());
    assertPendingCapacityBudget(policy.total, held, operation.spec);
    // Encryption is synchronous here, AFTER final reservation/digest construction and INSIDE the same transaction.
    const protectedAuthority = this.protector.sealCapacityEnsure(draft.authority, operation);
    const now = (await trx.raw('select clock_timestamp() as now')).rows[0].now;
    const b = operation.binding;
    await trx(reservations).insert({
      id: operation.reservation.id, ...policy.assignment, workspaceId: b.workspaceId,
      writerGeneration: b.workspaceGeneration, policyId: policy.id, policyRevision: policy.revision,
      ensureOperationId: operation.id, requestDigest: operation.requestDigest, specDigest: operation.specDigest,
      cpuMillis: operation.spec.cpuMillis, memoryBytes: String(operation.spec.memoryBytes), origin: 'accepted-v2',
      accounting: 'held', startPhase: 'pending', acceptanceConnection: JSON.stringify({ ...connection, credentialEpoch: machine.credentialEpoch }), createdAt: now
    });
    await trx(operations).insert({
      id: operation.id, machineId: b.machineId, computerId: b.computerId, workspaceId: b.workspaceId,
      userId: b.userId, assignmentGeneration: b.assignmentGeneration, workspaceGeneration: b.workspaceGeneration,
      requestDigest: operation.requestDigest, operation: JSON.stringify(operation), operationVersion: 2,
      capacityReservationId: operation.reservation.id, protectedAuthority, lifecycleLeaseOwner: draft.lease.owner,
      lifecycleLeaseGeneration: draft.lease.generation, state: 'prepared', createdAt: now, updatedAt: now
    });

    return operation;
  }

  private async currentTime(trx: Knex.Transaction, draft: PendingCapacityEnsureDraft, machine: ExecutionMachineIdentity, connection: MachineConnectionFence): Promise<void> {
    await lockCurrentMachineConnection(trx, machine, connection);
    await assertPossibleLegacyCaptureConnectionTime(trx, machine, connection);
    const workspace = await trx('workspace_runs').where({
      id: draft.workspaceId, userId: draft.userId, computerId: draft.computerId,
      lifecycleLeaseOwner: draft.lease.owner, generation: draft.lease.generation, status: 'starting'
    }).first('lifecycleLeaseExpiresAt');
    const now = new Date((await trx.raw('select clock_timestamp() as now')).rows[0].now).getTime();
    const expires = workspace ? new Date(workspace.lifecycleLeaseExpiresAt).getTime() : Number.NaN;
    if (!Number.isFinite(now) || !Number.isFinite(expires) || expires <= now) throw pendingCapacityUnavailable('Capacity lifecycle lease expired');
    if (Date.parse(draft.authority.expiresAt) <= now) throw pendingCapacityUnavailable('Capacity supervisor credential expired');
  }
}

function assertPlacement(value: unknown, draft: PendingCapacityEnsureDraft): void {
  if (!value || typeof value !== 'object') throw pendingCapacityUnavailable();
  if (!('profileId' in value) || !('profileRevision' in value) || !('provider' in value)) throw pendingCapacityUnavailable();
  if (value.profileId !== draft.profileId || value.profileRevision !== draft.profileRevision || value.provider !== 'docker') throw pendingCapacityUnavailable();
}

function activeEnsure(draft: PendingCapacityEnsureDraft, policy: MachineCapacityPolicy,
  activation: import('@gaia-framework/workspace-machine-protocol').ActiveCapacityReference, id: string, reservationId: string, ensureOperationId: string) {
  const request = {
    version: 3 as const, id, kind: 'workspace.ensure' as const,
    binding: { ...policy.assignment, workspaceId: draft.workspaceId, workspaceGeneration: draft.workspaceGeneration },
    policy: capacityPolicyReference(policy), activation, reservation: { id: reservationId, ensureOperationId },
    specDigest: machineCapacitySpecDigest(draft.spec), spec: draft.spec
  };
  return ActiveCapacityEnsureOperationSchema.parse({ ...request, requestDigest: activeCapacityOperationDigest(request) });
}

function activeResult(row: Record<string, unknown>, operation: ReturnType<typeof ActiveCapacityEnsureOperationSchema.parse>): ActiveWorkspaceMachineOperationRecord {
  return {
    operation, lifecycleLease: { workspaceId: operation.binding.workspaceId, owner: String(row.lifecycleLeaseOwner), generation: Number(row.lifecycleLeaseGeneration) },
    protectedAuthority: String(row.protectedAuthority), state: row.state === 'prepared' ? 'prepared' : ActiveCapacityObservationSchema.parse({
      operationId: operation.id, requestDigest: operation.requestDigest, state: row.state, ...(row.code ? { code: row.code } : {})
    }).state,
    createdAt: new Date(row.createdAt as Date | string), updatedAt: new Date(row.updatedAt as Date | string)
  };
}

/** Decode only the SAME locked SQL head; integer DATA is not a connection grant. */
function readCapacityConnectionHead(row: SqlConnectionHead): MachineConnectionFence {
  const generation = capacityInteger(row.generation);
  if (generation < 1n || generation > BigInt(Number.MAX_SAFE_INTEGER))
    throw pendingCapacityUnavailable('Current capacity connection generation is not positive and safe');
  return MachineChannelConnectionFenceSchema.parse({
    machineId: row.machineId, connectionId: row.connectionId,
    generation: Number(generation)
  });
}
