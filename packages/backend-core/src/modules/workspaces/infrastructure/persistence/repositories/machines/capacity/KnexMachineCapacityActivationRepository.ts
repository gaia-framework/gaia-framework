import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { assertInitialNativeCapacityDomain, type NativeComputerStartReadiness } from './InitialNativeCapacityDomain.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import {
  ClosedMachineCapacityChallengeSchema, MachineCapacityArmSchema, MachineCapacityHeldWriterSchema,
  MachineCapacityReconciliationSchema, MAX_CLOSED_CAPACITY_HOLDS, assertClosedCapacityRecordBytes,
  machineCapacityReconciliationDigest, assertMachineCapacityArm, type ClosedMachineCapacityChallenge,
  type MachineCapacityReconciliation, type MachineCapacityHeldWriter, type MachineCapacityPolicy,
  CapacityChallengeHeaderSchema, CapacityChallengePageSchema, OriginalNativeCapacityReadySchema,
  CommittedCapacityActivationSchema, OriginalNativeCapacityActiveSchema,
  ActiveCapacityHeldWriterSchema, ACTIVE_CAPACITY_MAX_ROWS, ACTIVE_CAPACITY_MAX_BYTES,
  ACTIVE_CAPACITY_PAGE_ROWS, activeCapacityHeldSetDigest, activeCapacityValueDigest,
  activeCapacityNativeBoundaryDigest, assertActiveCapacityHeldSet, type CapacityChallengeHeader,
  type CapacityChallengePage, type ActiveCapacityHeldWriter, type OriginalNativeCapacityReady,
  type CommittedCapacityActivation, type OriginalNativeCapacityActive, MachineCapacityPolicySchema,
  machineCapacitySpecDigest, type ActiveCapacityReference,
} from '@gaia-framework/workspace-machine-protocol';
import type { ActiveMachineCapacityActivationRepository } from '../../../../../domain/ports/repositories/machines/capacity/MachineCapacityActivationRepository.js';
import { MachineComputerReadinessPendingError, type MachineComputerReadinessRepository } from '../../../../../domain/ports/repositories/machines/MachineComputerReadinessRepository.js';
import type { Computer } from '../../../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceExecutionProfile } from '../../../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { ClosedMachineCapacityActivation } from '../../../../../domain/models/machines/ClosedMachineCapacityActivation.js';
import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';
import { PendingMachineCapacityApprovalSchema, machineWorkspaceSpec, type PendingMachineCapacityApproval } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import { capacityAccounting, capacityInteger } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';
import { assertPendingCapacityBudget } from '../../../../../domain/models/machines/PendingMachineCapacityIntent.js';
import { connectionKey, lockCurrentMachineConnection } from '../connections/MachineConnectionAuthority.js';
import { assertInitialDispositionPolicySet } from './KnexMachineInitialArmDispositionRepository.js';

import { capturePossibleLegacyMachineCapacityHolds } from './PossibleLegacyMachineCapacityHolds.js';
const activeChallenges = 'workspace_machine_capacity_active_challenges';
const activeGenerations = 'workspace_machine_capacity_active_generations';
const challenges = 'workspace_machine_closed_capacity_challenges', arms = 'workspace_machine_closed_capacity_arms';
type Row = Record<string, unknown>;

/** Closed evidence and positive native publication have distinct owners; neither releases writer holds. */
export class KnexMachineCapacityActivationRepository implements ActiveMachineCapacityActivationRepository, MachineComputerReadinessRepository {
  constructor(private readonly knex: Knex) { }

  async assertNativeReady(computer: Computer, profile: WorkspaceExecutionProfile, machine: ExecutionMachineIdentity,
    connection: MachineConnectionFence, operationId?: string): Promise<boolean> {
    if (this.knex.client.config.client !== 'pg') return false;
    return this.knex.transaction(async trx => {
      await lockCurrentMachineConnection(trx, machine, connection);
      const registration: Row | undefined = await trx('workspace_machine_capacity_registrations').where({ computerId: computer.id }).forUpdate().first();
      if (!registration) return false;
      const saved: Row | undefined = await trx('workspace_computers').where({
        id: computer.id, userId: computer.userId,
        assignmentGeneration: computer.assignmentGeneration
      }).first();
      if (!saved || !['starting', 'ready'].includes(String(saved.status)) || Number(saved.revision) !== computer.revision) throw unavailable();
      const startReadiness: NativeComputerStartReadiness | undefined = saved.status === 'starting'
        ? { purpose: 'computer-start-readiness', operationId: operationId ?? '', expectedRevision: computer.revision } : undefined;
      const approval = PendingMachineCapacityApprovalSchema.parse(json(registration.approval)), initial = approval.policy;
      if (safeInteger(saved.revision) < approval.computerRevision) throw unavailable();
      same(initial.assignment, {
        machineId: machine.id, computerId: computer.id, userId: computer.userId,
        assignmentGeneration: computer.assignmentGeneration
      });
      same([registration.id, registration.phase, registration.policyId, Number(registration.policyRevision),
      registration.machineId, registration.userId, Number(registration.assignmentGeneration)],
        [initial.id, 'pending', initial.id, initial.revision, machine.id, computer.userId, computer.assignmentGeneration]);
      const publication = await requireCurrentActiveMachineCapacity(trx, machine, connection, undefined, startReadiness), policy = publication.policy;
      await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
      same(policy, initial);
      const placement = json(saved.placement) as Row, spec = machineWorkspaceSpec(profile);
      same([policy.id, policy.placement.profileId, policy.placement.profileRevision, approval.provider],
        [initial.id, profile.id, profile.revision, profile.provider]);
      same([placement.profileId, placement.profileRevision, placement.provider], [profile.id, profile.revision, profile.provider]);
      if (policy.approvedSpecDigest !== machineCapacitySpecDigest(spec)) throw unavailable();
      const aggregate = await trx('workspace_machine_capacity_reservations').where({ computerId: computer.id, accounting: 'held' })
        .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
      if (!aggregate) throw unavailable();
      assertPendingCapacityBudget(policy.total, capacityAccounting({
        heldGenerations: aggregate.heldGenerations,
        cpuMillis: aggregate.cpuMillis ?? '0', memoryBytes: aggregate.memoryBytes ?? '0'
      }), spec);
      await requireCurrentActiveMachineCapacity(trx, machine, connection, publication.reference, startReadiness);
      const fresh = await trx('workspace_machine_connections').where(connectionKey(connection)).whereNull('closedAt')
        .where(builder => builder.where('observedAt', '>=', trx.raw("clock_timestamp() - interval '45 seconds'"))
          .orWhere('closedCapacityObservedAt', '>=', trx.raw("clock_timestamp() - interval '45 seconds'"))).first('machineId');
      if (!fresh) throw new MachineComputerReadinessPendingError();
      return true;
    });
  }

  beginClosedReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence): Promise<ClosedMachineCapacityChallenge> {
    this.postgres();
    return this.knex.transaction(async trx => {
      const authority = await this.current(trx, machine, connection);
      const existing: Row | undefined = await trx(challenges).where({ computerId: machine.computerId }).forUpdate().first();
      if (existing) {
        const request = ClosedMachineCapacityChallengeSchema.parse(json(existing.request));
        same(request.policy, authority.policy);
        same(request.heldWriters, authority.heldWriters);
        await currentTime(trx, machine, connection);
        return request;
      }
      const request = ClosedMachineCapacityChallengeSchema.parse({
        version: 1, activationId: randomUUID(),
        challenge: randomBytes(32).toString('hex'), policy: authority.policy, policyDigest: authority.policyDigest,
        heldWriters: authority.heldWriters, initialConnection: { ...connectionKey(connection), credentialEpoch: machine.credentialEpoch },
        admission: 'closed-prerequisites'
      });
      assertClosedCapacityRecordBytes(request);
      const createdAt = trx.raw('clock_timestamp()');
      await trx(challenges).insert({
        id: request.activationId, computerId: machine.computerId, machineId: machine.id,
        userId: machine.userId, assignmentGeneration: machine.assignmentGeneration, policyId: request.policy.id,
        policyRevision: request.policy.revision, request: JSON.stringify(request), admission: 'closed-prerequisites', createdAt
      });
      await currentTime(trx, machine, connection);
      return request;
    });
  }

  retainClosedReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence,
    input: MachineCapacityReconciliation): Promise<ClosedMachineCapacityActivation> {
    const reconciliation = MachineCapacityReconciliationSchema.parse(input);
    assertClosedCapacityRecordBytes(reconciliation);
    this.postgres();
    return this.knex.transaction(async trx => {
      const authority = await this.current(trx, machine, connection);
      const original: Row | undefined = await trx(challenges).where({
        id: reconciliation.activationId,
        computerId: machine.computerId, machineId: machine.id, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration
      }).forUpdate().first();
      if (!original) throw unavailable();
      const request = ClosedMachineCapacityChallengeSchema.parse(json(original.request));
      same(request.policy, authority.policy);
      same(request.heldWriters, authority.heldWriters);
      same(reconciliation.policy, request.policy);
      same(reconciliation.heldWriters, request.heldWriters);
      if (reconciliation.challenge !== request.challenge || reconciliation.policyDigest !== request.policyDigest) throw unavailable();
      const digest = machineCapacityReconciliationDigest(reconciliation);
      const existing: Row | undefined = await trx(arms).where({ id: request.activationId }).forUpdate().first();
      if (existing) {
        const saved = MachineCapacityReconciliationSchema.parse(json(existing.reconciliation));
        same(saved, reconciliation);
        const arm = MachineCapacityArmSchema.parse(json(existing.arm));
        assertMachineCapacityArm(saved, arm);
        await currentTime(trx, machine, connection);
        return { phase: 'armed', admission: 'closed-prerequisites', reconciliation: saved, arm, createdAt: validDate(existing.createdAt) } satisfies ClosedMachineCapacityActivation;
      }
      const arm = MachineCapacityArmSchema.parse({
        version: 1, activationId: request.activationId, reconciliationDigest: digest,
        activationGeneration: 1, policyDigest: request.policyDigest,
        connection: { ...connectionKey(connection), credentialEpoch: machine.credentialEpoch }, admission: 'closed-prerequisites'
      });
      const createdAt = validDate((await trx.raw('select clock_timestamp() as now')).rows[0].now);
      await trx(arms).insert({
        id: request.activationId, reconciliation: JSON.stringify(reconciliation), digest,
        arm: JSON.stringify(arm), admission: 'closed-prerequisites', createdAt
      });
      await currentTime(trx, machine, connection);
      return { phase: 'armed', admission: 'closed-prerequisites', reconciliation, arm, createdAt } satisfies ClosedMachineCapacityActivation;
    });
  }

  /** Computer-wide original held set is frozen in SQL; no network is awaited inside this transaction. */
  async beginActiveReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence): Promise<{ header: CapacityChallengeHeader; pages: CapacityChallengePage[] }> {
    this.postgres();
    return this.knex.transaction(async trx => {
      const context = await this.activeCurrent(trx, machine, connection);
      const existing: Row | undefined = await trx(activeChallenges).where({
        computerId: machine.computerId,
        machineId: machine.id, assignmentGeneration: machine.assignmentGeneration, connectionId: connection.connectionId,
        connectionGeneration: connection.generation, credentialEpoch: machine.credentialEpoch
      }).orderBy('activationGeneration', 'desc').forUpdate().first();
      if (existing) {
        const header = CapacityChallengeHeaderSchema.parse(json(existing.header));
        same(header.policy, context.policy);
        sameCurrentRoute(header.current, context.current);
        same(json(existing.heldWriters), context.rows);
        await this.activeTime(trx, machine, connection, header);
        return packet(header, context.rows);
      }
      const last = await trx(activeChallenges).where({ computerId: machine.computerId }).max({ value: 'activationGeneration' }).first();
      const previous = last?.value === null || last?.value === undefined ? 0 : safeInteger(last.value);
      if (previous >= Number.MAX_SAFE_INTEGER) throw unavailable();
      const generation = previous + 1, activationId = randomUUID(), rows = context.rows;
      const header = CapacityChallengeHeaderSchema.parse({
        version: 1, profile: 'gaia-native-active-capacity-challenge-v1',
        activationId, challenge: randomBytes(32).toString('hex'), policy: context.policy, policyDigest: context.policyDigest,
        heldSetRevision: String(generation), heldSetSha256: activeCapacityHeldSetDigest(rows), rowCount: rows.length,
        pageCount: Math.ceil(rows.length / ACTIVE_CAPACITY_PAGE_ROWS), aggregateBytes: Buffer.byteLength(JSON.stringify(rows)), current: context.current
      });
      const createdAt = validDate((await trx.raw('select clock_timestamp() as now')).rows[0].now);
      await trx(activeChallenges).insert({
        id: activationId, computerId: machine.computerId, machineId: machine.id,
        userId: machine.userId, assignmentGeneration: machine.assignmentGeneration, activationGeneration: generation,
        connectionId: connection.connectionId, connectionGeneration: connection.generation, credentialEpoch: machine.credentialEpoch,
        header: JSON.stringify(header), heldWriters: JSON.stringify(rows), createdAt
      });
      await this.activeTime(trx, machine, connection, header);
      return packet(header, rows);
    });
  }

  async commitActiveReconciliation(machine: ExecutionMachineIdentity, connection: MachineConnectionFence,
    input: OriginalNativeCapacityReady): Promise<CommittedCapacityActivation> {
    const ready = OriginalNativeCapacityReadySchema.parse(input);
    this.postgres();
    return this.knex.transaction(async trx => {
      const context = await this.activeCurrent(trx, machine, connection);
      const challenge: Row | undefined = await trx(activeChallenges).where({
        id: ready.activationId,
        computerId: machine.computerId, machineId: machine.id, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration
      }).forUpdate().first();
      if (!challenge) throw unavailable();
      const header = CapacityChallengeHeaderSchema.parse(json(challenge.header));
      same(header.policy, context.policy);
      same(json(challenge.heldWriters), context.rows);
      sameCurrentRoute(header.current, context.current);
      if (ready.challenge !== header.challenge || ready.heldSetRevision !== header.heldSetRevision
        || ready.heldSetSha256 !== header.heldSetSha256
        || ready.originalNativeBirth.configDigest !== header.policy.configDigest
        || ready.nativeBoundaryDigest !== activeCapacityNativeBoundaryDigest(ready.originalNativeBirth)) throw unavailable();
      await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
      await this.activeTime(trx, machine, connection, header);
      const saved: Row | undefined = await trx(activeGenerations).where({ activationId: ready.activationId }).forUpdate().first();
      if (saved) {
        same(json(saved.nativeReady), ready);
        const committed = CommittedCapacityActivationSchema.parse(json(saved.committedActivation));
        if (!['committed', 'active'].includes(String(saved.state))) throw unavailable();
        await this.activeTime(trx, machine, connection, header);
        return committed;
      }
      const generation = safeInteger(challenge.activationGeneration);
      const committed = CommittedCapacityActivationSchema.parse({
        version: 1, profile: 'gaia-sql-committed-native-capacity-v1',
        reference: {
          version: 1, activationId: ready.activationId, activationGeneration: generation,
          policyDigest: header.policyDigest, nativeBoundaryDigest: ready.nativeBoundaryDigest
        },
        heldSetRevision: header.heldSetRevision, heldSetSha256: header.heldSetSha256, current: header.current,
        nativeReadySha256: activeCapacityValueDigest(ready), committedAt: validDate((await trx.raw('select clock_timestamp() as now')).rows[0].now).toISOString()
      });
      // A committed row is deliberately NOT dispatchable. No native ACK or route is synthesized here.
      await trx(activeGenerations).where({ computerId: machine.computerId }).whereIn('state', ['committed', 'active'])
        .update({ state: 'sealed', updatedAt: committed.committedAt });
      await trx(activeGenerations).insert({
        activationId: ready.activationId, computerId: machine.computerId,
        machineId: machine.id, userId: machine.userId, assignmentGeneration: machine.assignmentGeneration,
        activationGeneration: generation, policyId: context.policy.id, policyRevision: context.policy.revision,
        policyDigest: context.policyDigest, nativeBoundaryDigest: ready.nativeBoundaryDigest, state: 'committed',
        nativeReady: JSON.stringify(ready), committedActivation: JSON.stringify(committed),
        nativeActiveReceipt: null, nativeActiveSha256: null, publicationId: null, currentRoute: null,
        createdAt: committed.committedAt, updatedAt: committed.committedAt
      });
      await this.activeTime(trx, machine, connection, header);
      return committed;
    });
  }

  async publishNativeActive(machine: ExecutionMachineIdentity, connection: MachineConnectionFence,
    input: OriginalNativeCapacityActive): Promise<ActiveCapacityReference> {
    const active = OriginalNativeCapacityActiveSchema.parse(input);
    this.postgres();
    return this.knex.transaction(async trx => {
      const context = await this.activeCurrent(trx, machine, connection);
      const saved: Row | undefined = await trx(activeGenerations).where({
        computerId: machine.computerId,
        activationId: active.reference.activationId
      }).forUpdate().first();
      if (!saved || !['committed', 'active'].includes(String(saved.state))) throw unavailable();
      const committed = CommittedCapacityActivationSchema.parse(json(saved.committedActivation));
      same(committed.reference, active.reference);
      sameCurrentRoute(committed.current, context.current);
      if (active.committedActivationSha256 !== activeCapacityValueDigest(committed)
        || context.policyDigest !== active.reference.policyDigest || active.nativeBoundaryDigest !== saved.nativeBoundaryDigest) throw unavailable();
      const challenge = await trx(activeChallenges).where({ id: active.reference.activationId }).first('header', 'heldWriters');
      if (!challenge) throw unavailable();
      const header = CapacityChallengeHeaderSchema.parse(json(challenge.header));
      same(json(challenge.heldWriters), context.rows);
      await this.activeTime(trx, machine, connection, header);
      if (saved.state === 'active') {
        same(json(saved.nativeActiveReceipt), active);
        same(json(saved.currentRoute), routeProjection(context.current));
        if (saved.nativeActiveSha256 !== activeCapacityValueDigest(active) || !saved.publicationId) throw unavailable();
        await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
        return active.reference;
      }
      const publicationId = randomUUID(), now = trx.raw('clock_timestamp()');
      if (await trx(activeGenerations).where({ activationId: active.reference.activationId, state: 'committed' }).update({
        state: 'active', nativeActiveReceipt: JSON.stringify(active), nativeActiveSha256: activeCapacityValueDigest(active),
        publicationId, currentRoute: JSON.stringify(routeProjection(context.current)), updatedAt: now
      }) !== 1) throw unavailable();
      await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
      await this.activeTime(trx, machine, connection, header);
      return active.reference;
    });
  }

  private async activeCurrent(trx: Knex.Transaction, machine: ExecutionMachineIdentity, connection: MachineConnectionFence) {
    await lockCurrentMachineConnection(trx, machine, connection);
    await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
    const initialApproval = await this.pendingPolicy(trx, machine, connection);
    const policy = initialApproval.policy, policyDigest = initialApproval.policyDigest;
    await capturePossibleLegacyMachineCapacityHolds(trx, initialApproval, machine, connection);
    const initial = await this.activeHolds(trx, machine.computerId);
    for (const workspaceId of [...new Set(initial.map(row => row.binding.workspaceId))].sort(compareOrdinalStrings)) {
      if (!await trx('workspace_runs').where({ id: workspaceId, computerId: machine.computerId, userId: machine.userId }).forUpdate().first('id')) throw unavailable();
    }
    const stored = await trx('workspace_machine_capacity_policies').where({ id: policy.id, revision: policy.revision }).forUpdate().first();
    if (!stored || stored.digest !== policyDigest || stored.configDigest !== policy.configDigest) throw unavailable();
    same(json(stored.policy), policy);
    const rows = await this.activeHolds(trx, machine.computerId, true);
    same(initial, rows);
    assertActiveCapacityHeldSet(policy, rows);
    const route = await trx('workspace_machine_connections').where({
      machineId: machine.id, connectionId: connection.connectionId,
      generation: connection.generation, credentialEpoch: machine.credentialEpoch, assignmentGeneration: machine.assignmentGeneration
    }).whereNull('closedAt').first();
    if (!route || Number(route.protocolVersion) !== 3 || typeof route.routeOwnerInstanceId !== 'string' || !route.routeOwnerInstanceId
      || typeof route.routeRegistrationId !== 'string' || !route.routeRegistrationId) throw unavailable();
    const powerEpoch = 0;
    await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
    const now = validDate((await trx.raw('select clock_timestamp() as now')).rows[0].now).getTime();
    const expires = validDate(route.expiresAt).getTime();
    if (expires <= now) throw unavailable();
    // Only fresh native challenges use this ceiling; replay, commit and publication check the stored header.
    const current = {
      assignment: policy.assignment, connectionId: connection.connectionId, connectionGeneration: connection.generation,
      credentialEpoch: machine.credentialEpoch, routeOwnerInstanceId: route.routeOwnerInstanceId,
      routeRegistrationId: route.routeRegistrationId, powerEpoch, deadlineUtc: new Date(Math.min(expires, now + 180_000)).toISOString()
    };
    await currentTime(trx, machine, connection);

    return { policy, policyDigest: policyDigest, rows, current };
  }

  private async activeHolds(trx: Knex.Transaction, computerId: string, lock = false): Promise<ActiveCapacityHeldWriter[]> {
    const query = trx('workspace_machine_capacity_reservations').where({ computerId, accounting: 'held' }).orderBy('id').limit(ACTIVE_CAPACITY_MAX_ROWS + 1);
    if (lock) {
      query.forUpdate();
    }
    const rows: Row[] = await query;
    if (rows.length > ACTIVE_CAPACITY_MAX_ROWS) throw unavailable();
    const parsed = rows.map(row => ActiveCapacityHeldWriterSchema.parse({
      reservationId: row.id, ensureOperationId: row.ensureOperationId,
      binding: {
        machineId: row.machineId, computerId: row.computerId, userId: row.userId, assignmentGeneration: row.assignmentGeneration,
        workspaceId: row.workspaceId, workspaceGeneration: row.writerGeneration
      }, requestDigest: row.requestDigest, specDigest: row.specDigest,
      cpuMillis: String(capacityInteger(row.cpuMillis)), memoryBytes: String(capacityInteger(row.memoryBytes)), origin: row.origin, startPhase: row.startPhase
    }));
    if (Buffer.byteLength(JSON.stringify(parsed)) > ACTIVE_CAPACITY_MAX_BYTES) {
      throw unavailable();
    }

    return parsed;
  }

  private async activeTime(trx: Knex.Transaction, machine: ExecutionMachineIdentity, connection: MachineConnectionFence, header: CapacityChallengeHeader): Promise<void> {
    await currentTime(trx, machine, connection);
    const now = validDate((await trx.raw('select clock_timestamp() as now')).rows[0].now).getTime();
    if (Date.parse(header.current.deadlineUtc) <= now) throw unavailable();
    const route = await trx('workspace_machine_connections').where({
      machineId: machine.id, connectionId: connection.connectionId,
      generation: connection.generation, credentialEpoch: machine.credentialEpoch
    }).whereNull('closedAt').first('routeOwnerInstanceId', 'routeRegistrationId');
    if (!route || route.routeOwnerInstanceId !== header.current.routeOwnerInstanceId || route.routeRegistrationId !== header.current.routeRegistrationId) throw unavailable();
  }

  private async current(trx: Knex.Transaction, machine: ExecutionMachineIdentity, connection: MachineConnectionFence) {
    await lockCurrentMachineConnection(trx, machine, connection);
    // A pending repair current head excludes every old initial closed report/challenge/arm.
    await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
    const approval = await this.pendingPolicy(trx, machine), policy = approval.policy;
    const initial = await this.holds(trx, machine.computerId);
    await this.lockWorkspaces(trx, machine, initial);
    await this.lockPolicy(trx, policy, approval.policyDigest);
    const heldWriters = await this.holds(trx, machine.computerId, true);
    same(initial, heldWriters);
    if (heldWriters.some(writer => writer.binding.userId !== machine.userId)) throw unavailable();
    await currentTime(trx, machine, connection);

    return { policy, policyDigest: approval.policyDigest, heldWriters };
  }

  private async pendingPolicy(trx: Knex.Transaction, machine: ExecutionMachineIdentity, connection?: MachineConnectionFence) {
    const registration: Row | undefined = await trx('workspace_machine_capacity_registrations').where({ computerId: machine.computerId }).first();
    if (registration?.phase !== 'pending') throw unavailable();
    const approval = PendingMachineCapacityApprovalSchema.parse(json(registration.approval)), policy = approval.policy;
    same(policy.assignment, {
      machineId: machine.id, userId: machine.userId, computerId: machine.computerId,
      assignmentGeneration: machine.assignmentGeneration
    });
    const computer: Row | undefined = await trx('workspace_computers').where({ id: machine.computerId }).first();
    if (!computer) throw unavailable();
    const placement = json(computer.placement) as Row;
    if (Number(computer.revision) !== approval.computerRevision) {
      if (!connection) throw unavailable();
      await assertPublishedInitialMachineCapacityLifecycle(trx, approval, machine, connection);
    }
    if (placement.provider !== approval.provider
      || placement.profileId !== policy.placement.profileId || placement.profileRevision !== policy.placement.profileRevision) throw unavailable();

    return approval;
  }

  private async lockWorkspaces(trx: Knex.Transaction, machine: ExecutionMachineIdentity, holds: readonly MachineCapacityHeldWriter[]): Promise<void> {
    for (const workspaceId of [...new Set(holds.map(value => value.binding.workspaceId))].sort(compareOrdinalStrings)) {
      if (!await trx('workspace_runs').where({ id: workspaceId, computerId: machine.computerId, userId: machine.userId }).forUpdate().first('id')) throw unavailable();
    }
  }

  private async lockPolicy(trx: Knex.Transaction, policy: MachineCapacityPolicy, policyDigest: string): Promise<void> {
    const stored: Row | undefined = await trx('workspace_machine_capacity_policies').where({ id: policy.id, revision: policy.revision }).forUpdate().first();
    if (!stored || stored.digest !== policyDigest || stored.configDigest !== policy.configDigest) throw unavailable();
    same(json(stored.policy), policy);
    if (await trx('workspace_machine_capacity_state').where({ computerId: policy.assignment.computerId }).first()) throw unavailable();
  }

  private async holds(trx: Knex.Transaction, computerId: string, lock = false): Promise<MachineCapacityHeldWriter[]> {
    const query = trx('workspace_machine_capacity_reservations').where({ computerId, accounting: 'held' })
      .orderBy('id').limit(MAX_CLOSED_CAPACITY_HOLDS + 1);
    if (lock) query.forUpdate();
    const rows: Row[] = await query;
    if (rows.length > MAX_CLOSED_CAPACITY_HOLDS) throw unavailable();

    return rows.map(row => MachineCapacityHeldWriterSchema.parse({
      reservationId: row.id, ensureOperationId: row.ensureOperationId,
      binding: {
        machineId: row.machineId, computerId: row.computerId, userId: row.userId, assignmentGeneration: row.assignmentGeneration,
        workspaceId: row.workspaceId, workspaceGeneration: row.writerGeneration
      }, requestDigest: row.requestDigest, specDigest: row.specDigest,
      cpuMillis: String(capacityInteger(row.cpuMillis)), memoryBytes: String(capacityInteger(row.memoryBytes)), origin: row.origin, startPhase: row.startPhase
    }));
  }

  private postgres(): void { if (this.knex.client.config.client !== 'pg') throw unavailable(); }
}

async function currentTime(trx: Knex.Transaction, machine: ExecutionMachineIdentity, connection: MachineConnectionFence): Promise<void> {
  await lockCurrentMachineConnection(trx, machine, connection);
  const row: Row | undefined = await trx('workspace_machine_connections').where({
    ...connectionKey(connection),
    credentialEpoch: machine.credentialEpoch, assignmentGeneration: machine.assignmentGeneration
  }).whereNull('closedAt').first('expiresAt');
  const now = validDate((await trx.raw('select clock_timestamp() as now')).rows[0].now);
  if (!row || validDate(row.expiresAt).getTime() <= now.getTime()) throw unavailable();
}

function json(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) as unknown : value; }

function same(left: unknown, right: unknown): void {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareOrdinalStrings(a, b))) : item);
  if (canonical(left) !== canonical(right)) throw unavailable();
}

function validDate(value: unknown): Date {
  const date = new Date(value as string | number | Date);
  if (!Number.isFinite(date.getTime())) {
    throw unavailable();
  }
  return date;
}

function unavailable(): Error { return new Error('Authenticated closed capacity arm is unavailable or changed'); }

function packet(header: CapacityChallengeHeader, rows: readonly ActiveCapacityHeldWriter[]): { header: CapacityChallengeHeader; pages: CapacityChallengePage[] } {
  const pages: CapacityChallengePage[] = [];
  for (let offset = 0; offset < rows.length; offset += ACTIVE_CAPACITY_PAGE_ROWS) pages.push(CapacityChallengePageSchema.parse({
    version: 1,
    activationId: header.activationId, heldSetRevision: header.heldSetRevision, ordinal: pages.length,
    rows: rows.slice(offset, offset + ACTIVE_CAPACITY_PAGE_ROWS)
  }));
  return { header, pages };
}

function routeProjection(current: CapacityChallengeHeader['current']) {
  const { deadlineUtc: _deadline, ...route } = current;
  return route;
}

function sameCurrentRoute(first: CapacityChallengeHeader['current'], second: CapacityChallengeHeader['current']): void {
  same(routeProjection(first), routeProjection(second));
}

function safeInteger(value: unknown): number {
  const raw = String(value);
  if (!/^(0|[1-9]\d*)$/.test(raw)) throw unavailable();
  const result = Number(raw);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw unavailable();
  }
  return result;
}

/** Transaction-local current publication proof. A caller-provided reference is only an equality constraint. */
export async function requireCurrentActiveMachineCapacity(trx: Knex.Transaction, machine: ExecutionMachineIdentity,
  connection: MachineConnectionFence, expected?: ActiveCapacityReference, startReadiness?: NativeComputerStartReadiness) {
  await lockCurrentMachineConnection(trx, machine, connection, 'dispatch');
  const row: Row | undefined = await trx(activeGenerations).where({
    computerId: machine.computerId,
    machineId: machine.id, userId: machine.userId, assignmentGeneration: machine.assignmentGeneration, state: 'active'
  })
    .orderBy('activationGeneration', 'desc').forUpdate().first();
  if (!row?.publicationId) throw unavailable();
  const active = OriginalNativeCapacityActiveSchema.parse(json(row.nativeActiveReceipt));
  const committed = CommittedCapacityActivationSchema.parse(json(row.committedActivation));
  const ready = OriginalNativeCapacityReadySchema.parse(json(row.nativeReady));
  same(committed.reference, active.reference);
  if (expected) same(active.reference, expected);
  if (row.nativeActiveSha256 !== activeCapacityValueDigest(active) || active.committedActivationSha256 !== activeCapacityValueDigest(committed)
    || committed.nativeReadySha256 !== activeCapacityValueDigest(ready) || active.nativeBoundaryDigest !== activeCapacityNativeBoundaryDigest(ready.originalNativeBirth)
    || row.policyDigest !== active.reference.policyDigest || row.nativeBoundaryDigest !== active.nativeBoundaryDigest
    || safeInteger(row.activationGeneration) !== active.reference.activationGeneration) throw unavailable();
  const policyRow: Row | undefined = await trx('workspace_machine_capacity_policies').where({ id: row.policyId, revision: row.policyRevision }).forUpdate().first();
  if (!policyRow || policyRow.digest !== active.reference.policyDigest) throw unavailable();
  const policy = MachineCapacityPolicySchema.parse(json(policyRow.policy));
  await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
  const registration: Row | undefined = await trx('workspace_machine_capacity_registrations').where({ computerId: machine.computerId }).first();
  if (registration?.phase !== 'pending') throw unavailable();
  const approval = PendingMachineCapacityApprovalSchema.parse(json(registration.approval));
  await assertPublishedInitialMachineCapacityLifecycle(trx, approval, machine, connection, startReadiness);
  same(policy, approval.policy);
  if (committed.current.powerEpoch !== 0) throw unavailable();
  same(policy.assignment, { machineId: machine.id, computerId: machine.computerId, userId: machine.userId, assignmentGeneration: machine.assignmentGeneration });
  if (policy.configDigest !== ready.originalNativeBirth.configDigest) throw unavailable();
  const route = await trx('workspace_machine_connections').where({
    machineId: machine.id, connectionId: connection.connectionId,
    generation: connection.generation, credentialEpoch: machine.credentialEpoch
  }).whereNull('closedAt').first();
  if (!route || Number(route.protocolVersion) !== 3) throw unavailable();
  const projected = {
    assignment: policy.assignment, connectionId: connection.connectionId, connectionGeneration: connection.generation,
    credentialEpoch: machine.credentialEpoch, routeOwnerInstanceId: route.routeOwnerInstanceId,
    routeRegistrationId: route.routeRegistrationId, powerEpoch: committed.current.powerEpoch
  };
  same(json(row.currentRoute), projected);
  await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
  await currentTime(trx, machine, connection);
  return { policy, reference: active.reference, current: projected };
}

/** Historical publication permits only ordinary completed lifecycle revisions of this SAME initial policy.
 * It is never first-registration authority or a substitute for a fresh current native publication. */
export async function assertPublishedInitialMachineCapacityLifecycle(trx: Knex.Transaction, approval: PendingMachineCapacityApproval,
  machine: ExecutionMachineIdentity, connection: MachineConnectionFence, startReadiness?: NativeComputerStartReadiness): Promise<void> {
  await lockCurrentMachineConnection(trx, machine, connection, 'dispatch');
  const policy = approval.policy;
  same(policy.assignment, {
    machineId: machine.id, computerId: machine.computerId, userId: machine.userId,
    assignmentGeneration: machine.assignmentGeneration
  });
  if (policy.revision !== 1) throw unavailable();
  const computer: Row | undefined = await trx('workspace_computers').where({
    id: machine.computerId, userId: machine.userId,
    assignmentGeneration: machine.assignmentGeneration
  }).first();
  if (!computer || !['ready', 'stopped', 'draining', 'recovery_required', ...(startReadiness ? ['starting'] : [])].includes(String(computer.status))) throw unavailable();
  same(json(computer.placement), { provider: approval.provider, profileId: policy.placement.profileId, profileRevision: policy.placement.profileRevision });
  const revision = safeInteger(computer.revision), originalRevision = approval.computerRevision;
  if (revision < originalRevision) throw unavailable();
  const registration: Row | undefined = await trx('workspace_machine_capacity_registrations').where({ computerId: machine.computerId }).first();
  if (registration?.phase !== 'pending') throw unavailable();
  same(PendingMachineCapacityApprovalSchema.parse(json(registration.approval)), approval);
  same([registration.id, registration.policyId, Number(registration.policyRevision), registration.machineId, registration.userId,
  Number(registration.assignmentGeneration)], [policy.id, policy.id, 1, machine.id, machine.userId, machine.assignmentGeneration]);
  const policies: Row[] = await trx('workspace_machine_capacity_policies').where({ computerId: machine.computerId }).forUpdate();
  await assertInitialDispositionPolicySet(trx, machine, policy, policies);
  for (const table of ['workspace_machine_native_policy_transitions', 'workspace_machine_cold_native_policy_recoveries']) {
    if (await trx.schema.hasTable(table) && await trx(table).where({ computerId: machine.computerId }).first('id')) throw unavailable();
  }
  if (await trx.schema.hasTable('workspace_machine_software_preactivations')) {
    const software: Row[] = await trx('workspace_machine_software_preactivations').where({ computerId: machine.computerId }).whereNot({ phase: 'superseded' });
    if (software.some(row => row.phase !== 'consumed' || row.consumedPolicyId !== policy.id || row.nextConfigDigest !== policy.configDigest
      || row.userId !== machine.userId || row.machineId !== machine.id || Number(row.assignmentGeneration) !== machine.assignmentGeneration
      || row.machinePublicKey !== machine.publicKey || Number(row.machineCredentialEpoch) !== machine.credentialEpoch)) throw unavailable();
  }
  const pending: Row[] = await trx('workspace_computer_operations').where({ computerId: machine.computerId, status: 'pending' }).forUpdate();
  if (pending.length && (!startReadiness || pending.length !== 1 || computer.status !== 'starting'
    || pending[0]!.id !== startReadiness.operationId || startReadiness.expectedRevision !== revision)) throw unavailable();
  let priorRevision = originalRevision;
  const lifecycle: Row[] = await trx('workspace_computer_operations').where({ computerId: machine.computerId })
    .where('expectedRevision', '>', originalRevision).orderBy('expectedRevision').forUpdate();
  for (const operation of lifecycle) {
    const expectedRevision = safeInteger(operation.expectedRevision), action = String(operation.action);
    if (expectedRevision !== priorRevision + 1 || expectedRevision > revision || operation.userId !== machine.userId
      || !['start', 'stop', 'drain'].includes(action)
      || operation.requestDigest !== createHash('sha256').update(JSON.stringify({ userId: machine.userId, id: machine.computerId, action })).digest('hex')
      || !['succeeded', 'failed'].includes(String(operation.status)) && !(operation.status === 'pending' && action === 'start'
        && computer.status === 'starting' && startReadiness?.purpose === 'computer-start-readiness'
        && operation.id === startReadiness.operationId && expectedRevision === startReadiness.expectedRevision)) throw unavailable();
    priorRevision = expectedRevision;
  }
  if (priorRevision !== revision || computer.status === 'starting' && pending.length !== 1) throw unavailable();
  await assertInitialNativeCapacityDomain(trx, machine.computerId, machine.id);
  const published: Row | undefined = await trx(activeGenerations).where({ computerId: machine.computerId }).whereNotNull('publicationId')
    .whereIn('state', ['active', 'sealed']).orderBy('activationGeneration', 'desc').forUpdate().first();
  if (!published?.publicationId) throw unavailable();
  same([published.machineId, published.userId, Number(published.assignmentGeneration), published.policyId, Number(published.policyRevision),
  published.policyDigest], [machine.id, machine.userId, machine.assignmentGeneration, policy.id, 1, approval.policyDigest]);
  const committed = CommittedCapacityActivationSchema.parse(json(published.committedActivation)), active = OriginalNativeCapacityActiveSchema.parse(json(published.nativeActiveReceipt)),
    ready = OriginalNativeCapacityReadySchema.parse(json(published.nativeReady));
  const challenge: Row | undefined = await trx(activeChallenges).where({ id: published.activationId, computerId: machine.computerId }).first();
  if (!challenge) throw unavailable();
  const header = CapacityChallengeHeaderSchema.parse(json(challenge.header));
  same(header.policy, policy);
  same(committed.reference, active.reference);
  same(committed.current, header.current);
  same(json(published.currentRoute), routeProjection(committed.current));
  if (published.activationId !== header.activationId || active.reference.activationId !== header.activationId
    || ready.activationId !== header.activationId || ready.challenge !== header.challenge
    || header.policyDigest !== approval.policyDigest || active.reference.policyDigest !== approval.policyDigest
    || Number(published.activationGeneration) !== active.reference.activationGeneration || header.heldSetRevision !== ready.heldSetRevision
    || header.heldSetSha256 !== ready.heldSetSha256 || committed.heldSetRevision !== ready.heldSetRevision || committed.heldSetSha256 !== ready.heldSetSha256
    || committed.nativeReadySha256 !== activeCapacityValueDigest(ready) || active.committedActivationSha256 !== activeCapacityValueDigest(committed)
    || published.nativeActiveSha256 !== activeCapacityValueDigest(active) || ready.originalNativeBirth.configDigest !== policy.configDigest
    || ready.nativeBoundaryDigest !== activeCapacityNativeBoundaryDigest(ready.originalNativeBirth)
    || ready.nativeBoundaryDigest !== active.nativeBoundaryDigest || published.nativeBoundaryDigest !== active.nativeBoundaryDigest
    || active.reference.nativeBoundaryDigest !== active.nativeBoundaryDigest || header.current.credentialEpoch !== machine.credentialEpoch) throw unavailable();
  same(header.current.assignment, policy.assignment);
  const predecessor: Row | undefined = await trx('workspace_machine_connections').where({
    machineId: machine.id,
    connectionId: header.current.connectionId, generation: header.current.connectionGeneration, assignmentGeneration: machine.assignmentGeneration,
    credentialEpoch: machine.credentialEpoch, routeOwnerInstanceId: header.current.routeOwnerInstanceId, routeRegistrationId: header.current.routeRegistrationId
  }).first();
  if (!predecessor || Number(predecessor.protocolVersion) !== 3 || (header.current.connectionId === connection.connectionId
    ? header.current.connectionGeneration !== connection.generation || predecessor.closedAt !== null
    : header.current.connectionGeneration >= connection.generation || predecessor.closedAt === null || !Number.isFinite(new Date(predecessor.closedAt as Date).getTime()))) throw unavailable();
}
