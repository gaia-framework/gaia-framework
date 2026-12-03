import {
  ActiveCapacityRetirementOperationSchema, ActiveCapacityEnsureOperationSchema,
  OriginalNativeCapacityRetirementSchema, activeCapacityValueDigest, ActiveCapacityOperationSchema,
  ActiveCapacityObservationSchema, assertActiveCapacityRetirement, type ActiveCapacityObservation,
  IdentitySchema, MachineOperationSchema, machineCapacitySpecDigest, operationDigest,
  type MachineOperation,
} from '@gaia-framework/workspace-machine-protocol';
import {
  NativeWorkspaceRetirementObservationSchema, nativeWorkspaceRetirementRequestHash,
  nativeWorkspaceRetirementResultHash, type NativeWorkspaceRetirementObservation,
  type ActiveWorkspaceMachineOperationRecord, type DispatchableWorkspaceMachineOperationRecord,
  type MachineOperationObservation, type WorkspaceMachineOperationRecord,
} from '../../../../domain/models/machines/WorkspaceMachineOperation.js';
import { connectionKey, locked, lockCurrentMachineConnection, readWithCurrentMachineConnection } from './connections/MachineConnectionAuthority.js';
import { requireCurrentActiveMachineCapacity } from './capacity/KnexMachineCapacityActivationRepository.js';
import { assertInitialNativeCapacityDomain } from './capacity/InitialNativeCapacityDomain.js';
import type { Knex } from 'knex';
import { createHash } from 'node:crypto';
import type { ExecutionMachineIdentity } from '../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineDispatchAuthority, MachineConnectionFence } from '../../../../domain/models/machines/MachineConnection.js';
import type { ActiveWorkspaceMachineOperationRepository } from '../../../../domain/ports/repositories/machines/WorkspaceMachineOperationRepository.js';
import type { WorkspaceLifecycleLease } from '../../../../domain/models/WorkspaceLifecycleLease.js';
import { lifecycleLease, lockLeasedWorkspace } from './MachineWorkspaceLeaseAuthority.js';
import { assertLegacyMachineCapacity } from './capacity/MachineCapacityAuthority.js';
import { assertGuestLocalGuiWorkspace } from './gui/MachineGuiLocalEligibility.js';
import { isPublicGuiOperation, parseGuiOperationEvidence, readGuiOperationEvidence, type GuiOperationEvidence } from './gui/MachineGuiOperationEvidence.js';
import type { WorkspaceRun } from '../../../../../../shared/domain/models/workspaces/WorkspaceRun.js';
import type { Computer } from '../../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceGuiMachineWaitIdentity } from '../../../../../../shared/application/services/workspaces/desktop/WorkspaceGuiWaitAuthority.js';

import type { WorkspaceMachineDispatchRepository } from '../../../../domain/ports/repositories/machines/WorkspaceMachineDispatchRepository.js';

interface OperationRow {
  id: string; operation: MachineOperation | string; protectedAuthority: string | null; operationVersion?: number;
  capacityRetirementProof?: unknown; capacityDispatchAuthority?: unknown; reconciledFromOperationId?: string | null;
  state: WorkspaceMachineOperationRecord['state']; code: MachineOperationObservation['code'] | null;
  createdAt: Date | string | number; updatedAt: Date | string | number;
  lifecycleLeaseOwner: string | null; lifecycleLeaseGeneration: number | null;
}

/** Accepted intent and encrypted private authority survive API/worker restarts independently of socket ownership. */
export class KnexWorkspaceMachineOperationRepository implements ActiveWorkspaceMachineOperationRepository, WorkspaceMachineDispatchRepository {
  constructor(private readonly knex: Knex) { }

  async hasRunningMachineEnsure(run: WorkspaceRun, authority: MachineDispatchAuthority,
    spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<boolean> {
    if (spec.gui !== run.gui || !run.placement || run.status !== 'running' || !run.parentRunId
      || !run.computerId || !run.runnerId || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1) return false;
    const { machine, connection } = authority;
    if (machine.computerId !== run.computerId || machine.userId !== run.userId) return false;
    return this.knex.transaction(transaction => readWithCurrentMachineConnection(transaction, machine, connection,
      async () => Boolean(await this.runningMachineEnsure(transaction, run, machine, spec))));
  }

  async readGuiWaitIdentity(run: WorkspaceRun, computer: Computer, architecture: string,
    spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<WorkspaceGuiMachineWaitIdentity | null> {
    if (!spec.gui || run.gui !== true || run.status !== 'running' || !run.parentRunId || !run.computerId || !run.runnerId
      || !Number.isSafeInteger(run.generation) || Number(run.generation) < 1 || computer.id !== run.computerId || computer.userId !== run.userId) return null;
    return this.knex.transaction(async transaction => {
      const current = await locked(transaction('workspace_computers').where({
        id: computer.id, userId: computer.userId,
        assignmentGeneration: computer.assignmentGeneration
      })).whereIn('status', ['ready', 'draining']).first('id');
      if (!current) return null;
      const machines = await locked(transaction('workspace_execution_machines').where({
        computerId: computer.id, userId: computer.userId,
        assignmentGeneration: computer.assignmentGeneration, status: 'enrolled'
      })).limit(2);
      if (machines.length !== 1) return null;
      const machine = machines[0] as ExecutionMachineIdentity;
      const found = await this.runningMachineEnsure(transaction, run, machine, spec);
      if (!found || machine.architecture !== architecture || !Number.isSafeInteger(Number(machine.credentialEpoch)) || Number(machine.credentialEpoch) < 1 || !machine.publicKey) return null;
      return {
        machineId: machine.id, computerId: machine.computerId, userId: machine.userId, assignmentGeneration: Number(machine.assignmentGeneration),
        credentialEpoch: Number(machine.credentialEpoch), publicKeySha256: createHash('sha256').update(machine.publicKey).digest('hex'), architecture,
        ensureOperationId: found.id, ensureRequestDigest: found.requestDigest
      };
    });
  }

  /** Same allocation checks for strict current-route access and the read-only wait identity. */
  private async runningMachineEnsure(transaction: Knex.Transaction, run: WorkspaceRun, machine: ExecutionMachineIdentity,
    spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): Promise<MachineOperation | null> {
    const workspace = await locked(transaction('workspace_runs as w')
      .join('workspace_computers as c', 'c.id', 'w.computerId')
      .where({
        'w.id': run.id, 'w.userId': run.userId, 'w.computerId': run.computerId, 'w.generation': run.generation,
        'w.parentRunId': run.parentRunId, 'w.runnerId': run.runnerId, 'w.runnerProvider': run.runnerProvider,
        'w.status': 'running', 'w.durable': true, 'w.gui': spec.gui
      }))
      .first('w.placement', 'w.vncHostPort', 'c.placement as computerPlacement');
    if (!workspace || workspace.vncHostPort != null || !samePlacement(workspace.placement, run.placement)
      || !samePlacement(workspace.computerPlacement, run.placement)) return null;
    await assertGuestLocalGuiWorkspace(transaction, {
      computerId: run.computerId!, userId: run.userId,
      workspaceId: run.id, parentRunId: run.parentRunId
    });
    const rows = await readGuiOperationEvidence(transaction, {
      machineId: machine.id,
      computerId: machine.computerId, userId: machine.userId, assignmentGeneration: machine.assignmentGeneration,
      workspaceId: run.id, workspaceGeneration: Number(run.generation)
    });
    const ensures = rows.map(row => ({ row, operation: parseGuiOperationEvidence(row) }))
      .filter(value => value.operation.kind === 'workspace.ensure');

    return ensures.length === 1 && matchesMachineEnsure(ensures[0]!.row, ensures[0]!.operation, machine, run, spec) ? ensures[0]!.operation : null;
  }

  async accept(input: MachineOperation, authority: WorkspaceLifecycleLease, protectedAuthority?: string): Promise<WorkspaceMachineOperationRecord> {
    const operation = validateOperation(input), lease = lifecycleLease(authority);
    if (operation.kind === 'workspace.ensure') {
      if (!protectedAuthority?.startsWith('gcm1.') || protectedAuthority.length > 90_000) throw new Error('Protected supervisor authority is required');
    } else if (protectedAuthority) throw new Error('Supervisor authority is only valid for ensure operations');
    return this.knex.transaction(async transaction => {
      await this.authorize(transaction, operation, lease);
      const existing: OperationRow | undefined = await transaction('workspace_machine_operations').where({ id: operation.id }).first();
      if (existing) {
        const record = domain(existing);
        assertSame(record, operation, lease);
        return record;
      }
      const now = new Date(), binding = operation.binding;
      await transaction('workspace_machine_operations').insert({
        id: operation.id, machineId: binding.machineId, computerId: binding.computerId,
        workspaceId: binding.workspaceId, userId: binding.userId, assignmentGeneration: binding.assignmentGeneration,
        workspaceGeneration: binding.workspaceGeneration, requestDigest: operation.requestDigest, operation: JSON.stringify(operation),
        protectedAuthority: protectedAuthority ?? null, lifecycleLeaseOwner: lease.owner, lifecycleLeaseGeneration: lease.generation,
        state: 'prepared', createdAt: now, updatedAt: now
      });
      return { operation, lifecycleLease: lease, protectedAuthority, state: 'prepared', createdAt: now, updatedAt: now };
    });
  }

  async findForDispatch(operationId: string, machineId: string): Promise<WorkspaceMachineOperationRecord | null> {
    return this.knex.transaction(async transaction => {
      const row: OperationRow | undefined = await transaction('workspace_machine_operations').where({ id: operationId, machineId }).first();
      if (!row) return null;
      const record = domain(row);
      await this.authorize(transaction, record.operation, record.lifecycleLease);
      return record;
    });
  }

  /** Computer -> machine -> connection head/session -> workspace; no dispatch authority is inferred from readiness. */
  async findForCurrentDispatch(operationId: string, authority: MachineDispatchAuthority): Promise<DispatchableWorkspaceMachineOperationRecord | null> {
    const { machine, connection } = authority;
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, connection);
      const row: OperationRow | undefined = await transaction('workspace_machine_operations').where({
        id: operationId,
        machineId: machine.id, computerId: machine.computerId, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration
      }).first();
      if (!row) return null;
      if (row.operationVersion === 3) return this.activeForDispatch(transaction, row, authority);
      const record = domain(row);
      await this.authorize(transaction, record.operation, record.lifecycleLease);
      // A row-lock wait may outlive the credential. Revalidate before releasing persisted private authority.
      await lockCurrentMachineConnection(transaction, machine, connection);
      return record;
    });
  }

  beginDispatch(operationId: string, authority: MachineDispatchAuthority): Promise<DispatchableWorkspaceMachineOperationRecord | null> {
    return this.findForCurrentDispatch(operationId, authority);
  }

  async observe(machine: ExecutionMachineIdentity, observation: MachineOperationObservation, connection: MachineConnectionFence): Promise<WorkspaceMachineOperationRecord> {
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, connection);
      const query = transaction('workspace_machine_operations').where({
        id: observation.operationId, machineId: machine.id,
        computerId: machine.computerId, userId: machine.userId, assignmentGeneration: machine.assignmentGeneration,
        requestDigest: observation.requestDigest
      });
      if (this.knex.client.config.client === 'pg') query.forUpdate();
      const row: OperationRow | undefined = await query.first();
      if (!row) throw new Error('Machine observation does not match an accepted operation');
      const record = domain(row);
      if (!['prepared', 'accepted'].includes(record.state)) {
        if (record.state !== observation.state) throw new Error('Machine operation outcome is sealed');
        return record;
      }
      const updatedAt = new Date();
      await transaction('workspace_machine_operations').where({ id: observation.operationId }).update({
        state: observation.state, code: observation.code ?? null, updatedAt
      });
      return { ...record, state: observation.state, code: observation.code, updatedAt };
    });
  }

  private async activeForDispatch(transaction: Knex.Transaction, row: OperationRow,
    authority: MachineDispatchAuthority): Promise<ActiveWorkspaceMachineOperationRecord> {
    const record = activeDomain(row), { machine, connection } = authority;
    await assertInitialNativeCapacityDomain(transaction, machine.computerId, machine.id);
    if (!['prepared', 'accepted'].includes(record.state)) {
      // A genuine durable terminal/unknown receipt can be returned without dispatch or secret release.
      await lockCurrentMachineConnection(transaction, machine, connection, 'dispatch');
      return record;
    }
    await requireCurrentActiveMachineCapacity(transaction, machine, connection, record.operation.activation);
    const workspace = await lockLeasedWorkspace(transaction, record.operation.binding, record.lifecycleLease);
    if (record.operation.kind === 'workspace.ensure' && (workspace.status !== 'starting'
      || Number(workspace.generation) !== record.operation.binding.workspaceGeneration)) throw new Error('Active provisioning lease differs');
    if (record.operation.kind === 'workspace.delete' && workspace.status !== 'deleting') throw new Error('Active deletion is not authorized');
    const connectionValue = { ...connectionKey(connection), credentialEpoch: machine.credentialEpoch };
    if (record.operation.kind === 'workspace.ensure') {
      const hold = await transaction('workspace_machine_capacity_reservations').where({
        id: record.operation.reservation.id,
        computerId: machine.computerId, accounting: 'held'
      }).forUpdate().first();
      if (!hold || hold.ensureOperationId !== record.operation.reservation.ensureOperationId
        || hold.specDigest !== record.operation.specDigest) throw new Error('Original active ensure hold is unavailable');
      await transaction('workspace_machine_capacity_reservations').where({ id: hold.id, accounting: 'held' })
        .update({ startPhase: 'provisioning', latestDispatchConnection: JSON.stringify(connectionValue) });
    } else {
      const holds = await retirementRows(transaction, record.operation);
      if (JSON.stringify(retirementTargets(holds)) !== JSON.stringify(record.operation.retirements)) throw new Error('Original retirement set changed');
    }
    await requireCurrentActiveMachineCapacity(transaction, machine, connection, record.operation.activation);

    return record;
  }

  /** No mutation or new stop: read the SAME accepted stop, native SQL retirement and routed result.
   * Repeatable-read keeps the joins consistent. Existing authority validators take row locks but
   * this inspection performs SELECTs only and never returns their dispatch authority. */
  async inspectNativeRetirementOwned(userId: string, workspaceId: string): Promise<NativeWorkspaceRetirementObservation | null> {
    if (typeof userId !== 'string' || userId.length < 1 || userId.length > 200) throw new Error('Native retirement owner differs');
    IdentitySchema.parse(workspaceId);
    if (this.knex.client.config.client !== 'pg') throw new Error('Native retirement inspection requires PostgreSQL');
    return this.knex.transaction(async transaction => {
      const workspace = await transaction('workspace_runs').where({ id: workspaceId, userId, durable: true }).first();
      if (!workspace) return null;
      const pending: NativeWorkspaceRetirementObservation = Object.freeze({
        version: 1,
        profile: 'gaia-owned-native-workspace-retirement-observation-v1', state: 'pending', workspaceId
      });
      const placement = json(workspace.placement);
      if (!workspace.computerId || workspace.runnerProvider !== 'docker' || placement === null || typeof placement !== 'object'
        || Reflect.get(placement, 'provider') !== 'docker') return pending;
      if (workspace.status !== 'retained' || workspace.runnerId !== null || workspace.renewalTokenHash !== null
        || workspace.lifecycleLeaseOwner !== null || workspace.lifecycleLeaseExpiresAt !== null) return pending;
      const retainedGeneration = retirementInteger(workspace.generation), workspaceGeneration = retainedGeneration - 1;
      if (workspaceGeneration < 1) return pending;
      const parentRunId = IdentitySchema.parse(workspace.parentRunId), computerId = IdentitySchema.parse(workspace.computerId);
      const computer = await transaction('workspace_computers').where({ id: computerId, userId }).whereNot('status', 'deleted').first();
      if (!computer || activeCapacityValueDigest(json(computer.placement)) !== activeCapacityValueDigest(placement)) return pending;
      // Never select a later success after an earlier unknown stop for this fresh workspace.
      const candidates: OperationRow[] = await transaction('workspace_machine_operations')
        .where({ workspaceId, computerId, userId, operationVersion: 3 }).orderBy('createdAt').orderBy('id').limit(66);
      if (candidates.length > 65) return pending;
      const stops = candidates.filter(row => ActiveCapacityOperationSchema.parse(json(row.operation)).kind === 'workspace.stop');
      if (stops.length !== 1) return pending;
      const row = stops[0], operation = ActiveCapacityRetirementOperationSchema.parse(json(row.operation));
      if (operation.kind !== 'workspace.stop' || operation.binding.workspaceGeneration !== retainedGeneration
        || operation.fenceThroughGeneration !== retainedGeneration || operation.binding.workspaceId !== workspaceId
        || operation.binding.computerId !== computerId || operation.binding.userId !== userId
        || operation.binding.assignmentGeneration !== Number(computer.assignmentGeneration)
        || Number(row.lifecycleLeaseGeneration) !== retainedGeneration || !row.lifecycleLeaseOwner
        || row.state !== 'stopped' || row.code !== 'ok' || !row.capacityRetirementProof) return pending;
      const proof = OriginalNativeCapacityRetirementSchema.parse(json(row.capacityRetirementProof));
      assertActiveCapacityRetirement(operation, proof);
      if (!operation.retirements.some(target => target.workspaceGeneration === workspaceGeneration)
        || operation.retirements.some(target => target.workspaceGeneration > workspaceGeneration)) return pending;
      const machine = await transaction<ExecutionMachineIdentity>('workspace_execution_machines').where({
        id: operation.binding.machineId, computerId, userId, status: 'enrolled',
        assignmentGeneration: operation.binding.assignmentGeneration
      }).first();
      if (!machine) return pending;
      const head = await transaction('workspace_machine_connection_heads').where({ machineId: machine.id }).first();
      if (!head) return pending;
      const connection = { machineId: machine.id, connectionId: IdentitySchema.parse(head.connectionId), generation: retirementInteger(head.generation) };
      const current = await requireCurrentActiveMachineCapacity(transaction, machine, connection, operation.activation);
      // This is a comparison with existing authenticated current SQL state, never a grant minted from history.
      if (activeCapacityValueDigest(json(row.capacityDispatchAuthority)) !== activeCapacityValueDigest(current.current)) return pending;
      const holds: Record<string, unknown>[] = await transaction('workspace_machine_capacity_reservations')
        .where({ computerId, userId, workspaceId }).where('writerGeneration', '<=', operation.fenceThroughGeneration)
        .orderBy('writerGeneration').orderBy('id').limit(65);
      if (holds.length !== operation.retirements.length || holds.length > 64
        || activeCapacityValueDigest(retirementTargets(holds)) !== activeCapacityValueDigest(operation.retirements)) return pending;
      const reservations = [];
      for (const hold of holds) {
        if (!originalNativeRetirementReservationMatches(hold, operation, proof, connection, machine.credentialEpoch)) return pending;
        const ensureRow = candidates.find(candidate => candidate.id === hold.ensureOperationId);
        if (!ensureRow) return pending;
        const ensure = ActiveCapacityEnsureOperationSchema.parse(json(ensureRow.operation));
        if (ensure.id !== hold.ensureOperationId || ensure.reservation.id !== hold.id || ensure.reservation.ensureOperationId !== ensure.id
          || ensure.specDigest !== hold.specDigest || ensure.binding.workspaceGeneration !== Number(hold.writerGeneration)
          || ensure.binding.workspaceId !== workspaceId || ensure.binding.machineId !== machine.id
          || ensure.binding.computerId !== computerId || ensure.binding.userId !== userId
          || ensure.binding.assignmentGeneration !== operation.binding.assignmentGeneration) return pending;
        reservations.push(Object.freeze({
          reservationId: IdentitySchema.parse(hold.id), ensureOperationId: ensure.id,
          workspaceGeneration: ensure.binding.workspaceGeneration, specDigest: ensure.specDigest,
          retirementOperationId: operation.id, retirementRequestDigest: operation.requestDigest, releasedAt: retirementDate(hold.releasedAt)
        }));
      }
      const metadata = await transaction('workspace_machine_routed_invocations').where({ invocationId: operation.id }).first();
      const requestHash = nativeWorkspaceRetirementRequestHash(operation);
      const resultHash = nativeWorkspaceRetirementResultHash(operation);
      if (metadata?.status !== 'succeeded' || metadata.targetId !== machine.id || metadata.action !== 'machine.operation'
        || metadata.idempotencyKey !== operation.id || metadata.requestHash !== requestHash || metadata.resultHash !== resultHash
        || Number(metadata.ownerGeneration) !== connection.generation || metadata.completedAt === null) return pending;
      const deadlineAt = retirementDate(metadata.deadlineAt), completedAt = retirementDate(metadata.completedAt);
      if (Date.parse(completedAt) > Date.parse(deadlineAt) || Date.parse(completedAt) < new Date(row.updatedAt).getTime()) return pending;
      const observed = Object.freeze({
        version: 1,
        profile: 'gaia-owned-native-workspace-retirement-observation-v1', state: 'observed', workspaceId, parentRunId, computerId,
        workspaceGeneration, retainedGeneration, expectedRunnerId: `gaia-workspace-${workspaceId}-${workspaceGeneration}`, operation,
        retirement: Object.freeze({ semanticSha256: activeCapacityValueDigest(proof), targetsSha256: activeCapacityValueDigest(operation.retirements) }),
        transport: Object.freeze({
          invocationId: operation.id, targetId: machine.id, action: 'machine.operation', idempotencyKey: operation.id,
          requestHash, resultHash, ownerGeneration: connection.generation, deadlineAt, completedAt
        }), reservations: Object.freeze(reservations)
      });
      // Every string above is a maintained UUID/digest/literal/ISO date, every integer safe,
      // and both complete vectors<=64. The owning wire-template regression proves this bound.
      if (Buffer.byteLength(JSON.stringify(observed)) > 65536) throw new Error('Complete native retirement inspection exceeds its fixed wire bound');
      return NativeWorkspaceRetirementObservationSchema.parse(observed);
    }, { isolationLevel: 'repeatable read' });
  }

  async observeActive(machine: ExecutionMachineIdentity, input: ActiveCapacityObservation,
    connection: MachineConnectionFence): Promise<ActiveWorkspaceMachineOperationRecord> {
    const observation = ActiveCapacityObservationSchema.parse(input);
    if (this.knex.client.config.client !== 'pg') throw new Error('Active capacity requires PostgreSQL');
    return this.knex.transaction(async transaction => {
      await lockCurrentMachineConnection(transaction, machine, connection);
      await assertInitialNativeCapacityDomain(transaction, machine.computerId, machine.id);
      const row: OperationRow | undefined = await transaction('workspace_machine_operations').where({
        id: observation.operationId,
        computerId: machine.computerId, machineId: machine.id, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration, requestDigest: observation.requestDigest, operationVersion: 3
      }).forUpdate().first();
      if (!row) throw new Error('Active observation lacks its original accepted command');
      const record = activeDomain(row), operation = record.operation;
      if (!['prepared', 'accepted'].includes(record.state)) {
        const original = ActiveCapacityObservationSchema.parse({
          operationId: operation.id, requestDigest: operation.requestDigest,
          state: record.state, ...(record.code ? { code: record.code } : {}),
          ...(row.capacityRetirementProof ? { retirement: json(row.capacityRetirementProof) } : {})
        });
        if (JSON.stringify(original) !== JSON.stringify(observation)) throw new Error('Original active outcome is sealed');
        return record;
      }
      await requireCurrentActiveMachineCapacity(transaction, machine, connection, operation.activation);
      if (operation.kind === 'workspace.ensure' && ['stopped', 'deleted'].includes(observation.state)) throw new Error('Ensure cannot retire an original writer');
      if (operation.kind !== 'workspace.ensure' && ['running'].includes(observation.state)) throw new Error('Retirement cannot create an original writer');
      const terminal = observation.state === 'stopped' || observation.state === 'deleted';
      let holds: Record<string, unknown>[] = [];
      if (terminal) {
        if (operation.kind === 'workspace.ensure' || !observation.retirement
          || observation.state !== (operation.kind === 'workspace.stop' ? 'stopped' : 'deleted')) throw new Error('Original retirement action differs');
        assertActiveCapacityRetirement(operation, observation.retirement);
        holds = await retirementRows(transaction, operation);
        if (JSON.stringify(retirementTargets(holds)) !== JSON.stringify(operation.retirements)) throw new Error('Complete original SQL retirement set differs');
      }
      const now = (await transaction.raw('select clock_timestamp() as now')).rows[0].now;
      if (await transaction('workspace_machine_operations').where({ id: operation.id, operationVersion: 3, state: row.state }).update({
        state: observation.state, code: observation.code ?? null, updatedAt: now,
        ...(terminal ? { capacityRetirementProof: JSON.stringify(observation.retirement) } : {})
      }) !== 1) throw new Error('Original active observation compare-and-swap failed');
      if (terminal) {
        for (const hold of holds) {
          if (await transaction('workspace_machine_capacity_reservations').where({ id: hold.id, accounting: 'held' }).update({
            accounting: 'released', retirementOperationId: operation.id, retirementRequestDigest: operation.requestDigest,
            retirementProof: JSON.stringify(observation.retirement), retirementConnection: JSON.stringify({ ...connectionKey(connection), credentialEpoch: machine.credentialEpoch }),
            releasedAt: now
          }) !== 1) throw new Error('Original writer retirement compare-and-swap failed');
        }
      } else if (operation.kind === 'workspace.ensure' && ['running', 'outcome_unknown', 'rejected'].includes(observation.state)) {
        await transaction('workspace_machine_capacity_reservations').where({ id: operation.reservation.id, accounting: 'held' })
          .update({ startPhase: observation.state === 'running' ? 'running' : 'unknown' });
      }
      // No lease/TTL/disconnect/refusal branch releases a hold. Recheck original current authority after all lock waits.
      await requireCurrentActiveMachineCapacity(transaction, machine, connection, operation.activation);
      return { ...record, state: observation.state, code: observation.code, updatedAt: new Date(now) };
    });
  }

  private async authorize(transaction: Knex.Transaction, operation: MachineOperation, lease: WorkspaceLifecycleLease | undefined): Promise<void> {
    const binding = operation.binding;
    const query = transaction('workspace_computers').where({
      id: binding.computerId, userId: binding.userId,
      assignmentGeneration: binding.assignmentGeneration
    }).whereNot('status', 'deleted');
    if (this.knex.client.config.client === 'pg') query.forUpdate();
    const computer = await query.first('id', 'status');
    const machineQuery = transaction('workspace_execution_machines').where({
      id: binding.machineId, computerId: binding.computerId,
      userId: binding.userId, assignmentGeneration: binding.assignmentGeneration, status: 'enrolled'
    });
    if (this.knex.client.config.client === 'pg') machineQuery.forUpdate();
    const machine = await machineQuery.first('id');
    if (!computer || !machine) throw new Error('Machine workspace binding is unavailable');
    const workspace = await lockLeasedWorkspace(transaction, binding, lease);
    if (operation.kind === 'workspace.ensure' && operation.spec.gui !== Boolean(workspace.gui)) throw new Error('Machine workspace GUI policy conflicts');
    const deletingUnstarted = operation.kind === 'workspace.delete' && Number(workspace.generation) === 0 && binding.workspaceGeneration === 1;
    if (binding.workspaceGeneration > Number(workspace.generation) && !deletingUnstarted) throw new Error('Machine workspace binding is unavailable');
    this.authorizeTransition(operation, String(computer.status), workspace);
    // GUI has no supported native registration/management contract; keep every GUI intent guest-local atomically.
    if (workspace.gui) await assertGuestLocalGuiWorkspace(transaction, {
      computerId: binding.computerId,
      userId: binding.userId, workspaceId: binding.workspaceId, parentRunId: workspace.parentRunId
    });
    else await assertLegacyMachineCapacity(transaction, binding.computerId, operation.kind);
  }

  private authorizeTransition(operation: MachineOperation, computerStatus: string, workspace: { generation: number; status: string }): void {
    if (operation.kind === 'workspace.ensure' && (computerStatus !== 'ready' || workspace.status !== 'starting'
      || Number(workspace.generation) !== operation.binding.workspaceGeneration)) throw new Error('Machine workspace is not accepting provisioning');
    if (operation.kind === 'workspace.delete' && workspace.status !== 'deleting') throw new Error('Workspace deletion was not authorized');
  }
}

function validateOperation(input: unknown): MachineOperation {
  const operation = MachineOperationSchema.parse(input), { requestDigest, ...request } = operation;
  if (operationDigest(request) !== requestDigest) throw new Error('Machine operation digest conflict');
  return operation;
}

function domain(row: OperationRow): WorkspaceMachineOperationRecord {
  if (row.operationVersion === 3) throw new Error('Active capacity requires its distinct current dispatch owner');
  if (row.operationVersion === 2) throw new Error('Prepared capacity intent requires protected reconciliation before dispatch or observation');
  const operation = validateOperation(typeof row.operation === 'string' ? JSON.parse(row.operation) : row.operation);
  return {
    operation, ...(row.protectedAuthority ? { protectedAuthority: row.protectedAuthority } : {}),
    ...(row.lifecycleLeaseOwner !== null && row.lifecycleLeaseGeneration !== null ? {
      lifecycleLease: {
        workspaceId: operation.binding.workspaceId, owner: row.lifecycleLeaseOwner, generation: Number(row.lifecycleLeaseGeneration),
      }
    } : {}),
    state: row.state, ...(row.code ? { code: row.code } : {}), createdAt: new Date(row.createdAt), updatedAt: new Date(row.updatedAt)
  };
}

function assertSame(record: WorkspaceMachineOperationRecord, operation: MachineOperation, lease: WorkspaceLifecycleLease): void {
  if (record.operation.requestDigest !== operation.requestDigest || record.operation.id !== operation.id) throw new Error('Machine operation identity conflict');
  if (record.lifecycleLease?.owner !== lease.owner || record.lifecycleLease?.generation !== lease.generation) throw new Error('Machine operation lifecycle lease conflict');
}

function samePlacement(value: unknown, expected: WorkspaceRun['placement']): boolean {
  const actual = typeof value === 'string' ? JSON.parse(value) as unknown : value;
  if (!actual || typeof actual !== 'object' || !expected) return false;
  const placement = actual as Record<string, unknown>;
  return placement.provider === expected.provider && placement.profileId === expected.profileId && placement.profileRevision === expected.profileRevision;
}

function matchesMachineEnsure(row: GuiOperationEvidence, operation: MachineOperation, machine: ExecutionMachineIdentity, run: WorkspaceRun,
  spec: Extract<MachineOperation, { kind: 'workspace.ensure' }>['spec']): boolean {
  const binding = operation.binding;
  const actual = [row.id, row.requestDigest, row.machineId, row.computerId, row.userId,
  Number(row.assignmentGeneration), row.workspaceId, Number(row.workspaceGeneration)];
  const parsed = [operation.id, operation.requestDigest, binding.machineId, binding.computerId, binding.userId,
  binding.assignmentGeneration, binding.workspaceId, binding.workspaceGeneration];
  const expected = [operation.id, operation.requestDigest, machine.id, machine.computerId, run.userId,
  machine.assignmentGeneration, run.id, run.generation];

  return operation.kind === 'workspace.ensure' && row.state === 'running' && isPublicGuiOperation(row)
    && IdentitySchema.safeParse(row.lifecycleLeaseOwner).success
    && Number(row.lifecycleLeaseGeneration) === run.generation && JSON.stringify(actual) === JSON.stringify(parsed)
    && JSON.stringify(parsed) === JSON.stringify(expected) && machineCapacitySpecDigest(operation.spec) === machineCapacitySpecDigest(spec);
}

function json(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) as unknown : value; }

function activeDomain(row: OperationRow): ActiveWorkspaceMachineOperationRecord {
  if (row.operationVersion !== 3) throw new Error('Active operation version differs');
  const operation = ActiveCapacityOperationSchema.parse(json(row.operation));
  const state = row.state === 'prepared' ? 'prepared' : ActiveCapacityObservationSchema.parse({
    operationId: operation.id,
    requestDigest: operation.requestDigest, state: row.state, ...(row.code ? { code: row.code } : {}),
    ...(row.capacityRetirementProof ? { retirement: json(row.capacityRetirementProof) } : {})
  }).state;
  const createdAt = new Date(row.createdAt), updatedAt = new Date(row.updatedAt);
  if (!Number.isFinite(createdAt.getTime()) || !Number.isFinite(updatedAt.getTime())) throw new Error('Active operation SQL clock differs');

  return {
    operation, ...(row.protectedAuthority ? { protectedAuthority: row.protectedAuthority } : {}),
    ...(row.lifecycleLeaseOwner !== null && row.lifecycleLeaseGeneration !== null ? {
      lifecycleLease: {
        workspaceId: operation.binding.workspaceId, owner: row.lifecycleLeaseOwner, generation: Number(row.lifecycleLeaseGeneration)
      }
    } : {}),
    state, ...(row.code ? { code: row.code } : {}), createdAt, updatedAt
  };
}

async function retirementRows(transaction: Knex.Transaction,
  operation: Exclude<import('@gaia-framework/workspace-machine-protocol').ActiveCapacityOperation, { kind: 'workspace.ensure' }>): Promise<Record<string, unknown>[]> {
  const rows = await transaction('workspace_machine_capacity_reservations').where({
    computerId: operation.binding.computerId,
    userId: operation.binding.userId, workspaceId: operation.binding.workspaceId, accounting: 'held'
  })
    .where('writerGeneration', '<=', operation.fenceThroughGeneration).orderBy('writerGeneration').orderBy('id').limit(65).forUpdate();
  if (rows.length > 64) {
    throw new Error('Original retirement set exceeds its bounded complete profile');
  }
  return rows;
}

function retirementTargets(rows: readonly Record<string, unknown>[]) {
  return rows.map(row => ({
    reservationId: row.id, ensureOperationId: row.ensureOperationId,
    workspaceGeneration: Number(row.writerGeneration), specDigest: row.specDigest
  }));
}

/** Pure DATA comparison only: never authenticates a connection, grants capacity or reads/mutates SQL. */
export function originalNativeRetirementReservationMatches(hold: Readonly<Record<string, unknown>>,
  operation: Readonly<{ id: string; requestDigest: string }>, proof: unknown,
  connection: MachineConnectionFence, credentialEpoch: number): boolean {
  return hold.accounting === 'released' && hold.retirementOperationId === operation.id
    && hold.retirementRequestDigest === operation.requestDigest && hold.releasedAt !== null
    && activeCapacityValueDigest(json(hold.retirementProof)) === activeCapacityValueDigest(proof)
    && activeCapacityValueDigest(json(hold.retirementConnection)) === activeCapacityValueDigest({ ...connection, credentialEpoch });
}

function retirementInteger(value: unknown): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error('Native retirement integer differs');
  }
  return n;
}

function retirementDate(value: unknown): string {
  if (!(value instanceof Date) && typeof value !== 'string' && typeof value !== 'number') throw new Error('Native retirement date differs');
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) {
    throw new Error('Native retirement date differs');
  }
  return d.toISOString();
}
