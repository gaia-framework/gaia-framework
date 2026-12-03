import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import {
  CapacityChallengeHeaderSchema, NativeInitialArmDispositionRequestSchema, NativeInitialArmDispositionSchema,
  NativeInitialDispositionCompletionSchema, MachineCapacityPolicySchema,
  nativeInitialDispositionDigest, nativeInitialDispositionRequestDigest, nativeInitialPhaseDigest, machineCapacityPolicyDigest, machineCapacitySpecDigest,
  type NativeInitialArmDisposition, type NativeInitialArmDispositionRequest, type NativeInitialDispositionCompletion, type MachineCapacityPolicy
}
  from '@gaia-framework/workspace-machine-protocol';
import {
  PendingMachineCapacityApprovalSchema, pendingCapacityUnavailable, machineWorkspaceSpec, PENDING_CAPACITY_INVENTORY,
  pendingCapacityRegistrationReference
} from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import type { MachineInitialArmDispositionRepository } from '../../../../../domain/ports/repositories/machines/capacity/MachineInitialArmDispositionRepository.js';
import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';
import type { WorkspaceExecutionProfile } from '../../../../../../../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { lockCurrentMachineConnection } from '../connections/MachineConnectionAuthority.js';
import { assertInitialNativeCapacityHistory } from './InitialNativeCapacityDomain.js';

export const INITIAL_DISPOSITIONS = 'workspace_machine_native_initial_dispositions';
export const INITIAL_COMPLETIONS = 'workspace_machine_native_initial_completions';
type Row = Record<string, unknown>;
type BoundMachine = Pick<ExecutionMachineIdentity, 'id' | 'computerId' | 'userId' | 'assignmentGeneration' | 'credentialEpoch' | 'publicKey'>;
const registrations = 'workspace_machine_capacity_registrations', policies = 'workspace_machine_capacity_policies';

/** One bounded initial repair per Computer. Prior registration/policy/challenge bytes survive the current-head CAS. */
export class KnexMachineInitialArmDispositionRepository implements MachineInitialArmDispositionRepository {
  constructor(private readonly database: Knex) { }

  async approveOwned(userId: string, computerId: string, input: NativeInitialArmDispositionRequest,
    profile: WorkspaceExecutionProfile): Promise<NativeInitialArmDisposition> {
    const request = NativeInitialArmDispositionRequestSchema.parse(input);
    this.postgres();
    return this.database.transaction(async trx => {
      const computer = await ownedComputer(trx, computerId, userId);
      if (computer.status !== 'stopped') throw pendingCapacityUnavailable();
      const machine = await assignedMachine(trx, computer, request.machineId, request.assignmentGeneration);
      await assertInitialNativeCapacityHistory(trx, computerId, request.machineId);
      const existing: Row | undefined = await trx(INITIAL_DISPOSITIONS).where({ computerId }).forUpdate().first();
      if (existing) {
        const saved = disposition(existing);
        if (saved.recoveryId !== request.recoveryId || saved.requestSha256 !== nativeInitialDispositionRequestDigest(request)) throw pendingCapacityUnavailable();
        assertMachine(saved, machine);
        return saved;
      }
      if (Number(computer.revision) !== request.expectedComputerRevision) throw pendingCapacityUnavailable();
      const registration: Row | undefined = await trx(registrations).where({ computerId }).forUpdate().first();
      if (!registration) throw pendingCapacityUnavailable();
      const prior = PendingMachineCapacityApprovalSchema.parse(json(registration.approval)), policy = prior.policy;
      same(policy.assignment, assignment(machine));
      same([registration.id, registration.policyId, Number(registration.policyRevision), registration.phase], [policy.id, policy.id, 1, 'pending']);
      if (policy.configDigest !== request.previous.configDigest || request.nextPolicyId === policy.id
        || !profile.enabled || !profile.machine || profile.machine.guiProfile || profile.provider !== 'docker' || profile.capabilities.gui) throw pendingCapacityUnavailable();
      const placement = json(computer.placement) as Row;
      same([placement.profileId, placement.profileRevision, placement.provider], [profile.id, profile.revision, profile.provider]);
      same(policy.placement, { profileId: profile.id, profileRevision: profile.revision });
      if (policy.approvedSpecDigest !== machineCapacitySpecDigest(machineWorkspaceSpec(profile))) throw pendingCapacityUnavailable();
      const originalPolicy: Row | undefined = await trx(policies).where({ id: policy.id, revision: 1 }).forUpdate().first();
      if (!originalPolicy || originalPolicy.digest !== machineCapacityPolicyDigest(policy)) throw pendingCapacityUnavailable();
      same(json(originalPolicy.policy), policy);
      await emptySqlDomain(trx, computerId);
      const challenges: Row[] = await trx('workspace_machine_capacity_active_challenges').where({ computerId }).forUpdate().limit(2);
      if (challenges.length !== 1 || challenges[0].id !== request.original.activationId) throw pendingCapacityUnavailable();
      const challenge = challenges[0], header = CapacityChallengeHeaderSchema.parse(json(challenge.header));
      same(header.policy, policy);
      same(json(challenge.heldWriters), []);
      same([challenge.machineId, challenge.userId, Number(challenge.assignmentGeneration), challenge.connectionId,
      Number(challenge.connectionGeneration), Number(challenge.credentialEpoch)], [machine.id, userId, machine.assignmentGeneration,
      header.current.connectionId, header.current.connectionGeneration, header.current.credentialEpoch]);
      const now = await clock(trx);
      if (Date.parse(header.current.deadlineUtc) > now.getTime() || header.rowCount !== 0 || header.pageCount !== 0
        || header.current.credentialEpoch !== machine.credentialEpoch || header.current.powerEpoch !== 0) throw pendingCapacityUnavailable();
      const head = await trx('workspace_machine_connection_heads').where({ machineId: machine.id }).forUpdate().first();
      if (!head || head.connectionId !== header.current.connectionId || Number(head.generation) !== header.current.connectionGeneration
        || head.handoverId != null || head.dispatchState !== 'active') throw pendingCapacityUnavailable();
      const route = await trx('workspace_machine_connections').where({
        machineId: machine.id, connectionId: head.connectionId,
        generation: head.generation
      }).forUpdate().first();
      if (route?.closedAt == null || Number(route.protocolVersion) !== 3 || route.handoverCommitId != null
        || Number(route.assignmentGeneration) !== machine.assignmentGeneration || Number(route.credentialEpoch) !== machine.credentialEpoch
        || route.routeOwnerInstanceId !== header.current.routeOwnerInstanceId || route.routeRegistrationId !== header.current.routeRegistrationId) throw pendingCapacityUnavailable();
      const open = await trx('workspace_machine_connections').where({ machineId: machine.id }).whereNull('closedAt').select('connectionId');
      if (open.length !== 0) throw pendingCapacityUnavailable();
      const nextPolicy = MachineCapacityPolicySchema.parse({ ...policy, id: request.nextPolicyId, configDigest: request.next.configDigest });
      const saved = NativeInitialArmDispositionSchema.parse({
        version: 1, profile: 'gaia-initial-native-arm-disposition-v1',
        recoveryId: request.recoveryId, assignment: assignment(machine), computerRevision: request.expectedComputerRevision,
        machineIdentity: { publicKeySha256: sha(String(machine.publicKey)), credentialEpoch: machine.credentialEpoch },
        original: { ...request.original, header, armSha256: nativeInitialPhaseDigest(request.original.arm) },
        previous: request.previous, next: request.next, priorPolicy: policy, nextPolicy, approvedAt: now.toISOString(),
        requestSha256: nativeInitialDispositionRequestDigest(request), state: 'closed-before-sql-commit'
      });
      // The immutable approval excludes new activation after the exact original route positively closed.
      await trx(INITIAL_DISPOSITIONS).insert({
        id: saved.recoveryId, ...saved.assignment, computerRevision: saved.computerRevision,
        activationId: saved.original.activationId, requestSha256: saved.requestSha256, dispositionSha256: nativeInitialDispositionDigest(saved),
        disposition: JSON.stringify(saved), priorRegistration: JSON.stringify(await registrationSnapshot(trx, computerId)), createdAt: now
      });
      return saved;
    });
  }

  async forConnection(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, recoveryId: string) {
    this.postgres();
    return this.database.transaction(async trx => {
      await lockCurrentMachineConnection(trx, machine, connection);
      const row = await trx(INITIAL_DISPOSITIONS).where({ id: recoveryId, computerId: machine.computerId }).forUpdate().first();
      if (!row) {
        throw pendingCapacityUnavailable();
      }
      const saved = disposition(row);
      assertMachine(saved, machine);
      await assertInitialNativeCapacityHistory(trx, machine.computerId, machine.id);
      await lockCurrentMachineConnection(trx, machine, connection);
      return saved;
    });
  }

  async complete(machine: ExecutionMachineIdentity, connection: MachineConnectionFence, recoveryId: string,
    dispositionSha256: string, input: NativeInitialDispositionCompletion): Promise<NativeInitialDispositionCompletion> {
    const completion = NativeInitialDispositionCompletionSchema.parse(input);
    this.postgres();
    return this.database.transaction(async trx => {
      await lockCurrentMachineConnection(trx, machine, connection);
      const row: Row | undefined = await trx(INITIAL_DISPOSITIONS).where({ id: recoveryId, computerId: machine.computerId }).forUpdate().first();
      if (!row) {
        throw pendingCapacityUnavailable();
      }
      const saved = disposition(row);
      assertMachine(saved, machine);
      if (row.dispositionSha256 !== dispositionSha256) throw pendingCapacityUnavailable();
      const completed = await trx(INITIAL_COMPLETIONS).where({ recoveryId }).first();
      if (completed) {
        same(json(completed.completion), completion);
        return completion;
      }
      await assertInitialNativeCapacityHistory(trx, machine.computerId, machine.id);
      const computer = await ownedComputer(trx, machine.computerId, machine.userId);
      if (computer.status !== 'stopped' || Number(computer.revision) !== saved.computerRevision) throw pendingCapacityUnavailable();
      const current = await trx(registrations).where({ computerId: machine.computerId }).forUpdate().first();
      if (!current) {
        throw pendingCapacityUnavailable();
      }
      same(await registrationSnapshot(trx, machine.computerId), json(row.priorRegistration));
      await emptySqlDomain(trx, machine.computerId);
      const now = await clock(trx), policy = saved.nextPolicy;
      const approval = PendingMachineCapacityApprovalSchema.parse({
        version: 1, kind: 'owner-approved-pending-capacity-policy',
        approvedBy: machine.userId, computerRevision: saved.computerRevision, provider: 'docker', policy, policyDigest: machineCapacityPolicyDigest(policy)
      });
      await trx(policies).insert({
        id: policy.id, revision: 1, ...policy.assignment, cpuMillis: policy.total.cpuMillis,
        memoryBytes: String(policy.total.memoryBytes), policy: JSON.stringify(policy), digest: approval.policyDigest,
        configDigest: policy.configDigest, approvedSpecDigest: policy.approvedSpecDigest,
        profileId: policy.placement.profileId, profileRevision: policy.placement.profileRevision,
        registrationReference: JSON.stringify(pendingCapacityRegistrationReference(approval)),
        inventoryReference: JSON.stringify(PENDING_CAPACITY_INVENTORY), createdAt: now
      });
      await trx(INITIAL_COMPLETIONS).insert({
        recoveryId, dispositionSha256, completion: JSON.stringify(completion),
        connection: JSON.stringify(connection), createdAt: now
      });
      if (await trx(registrations).where({ computerId: machine.computerId, id: saved.priorPolicy.id })
        .update({ id: policy.id, policyId: policy.id, approval: JSON.stringify(approval), createdAt: now }) !== 1) throw pendingCapacityUnavailable();
      await lockCurrentMachineConnection(trx, machine, connection);
      return completion;
    });
  }

  private postgres(): void { if (this.database.client.config.client !== 'pg') throw pendingCapacityUnavailable(); }
}

async function ownedComputer(trx: Knex.Transaction, computerId: string, userId: string): Promise<Row> {
  const computer: Row | undefined = await trx('workspace_computers').where({ id: computerId, userId }).whereNot('status', 'deleted').forUpdate().first();
  if (!computer) {
    throw pendingCapacityUnavailable();
  }
  return computer;
}

async function assignedMachine(trx: Knex.Transaction, computer: Row, machineId: string, generation: number): Promise<ExecutionMachineIdentity> {
  if (Number(computer.assignmentGeneration) !== generation) throw pendingCapacityUnavailable();
  const rows = await trx('workspace_execution_machines').where({
    computerId: computer.id, userId: computer.userId,
    assignmentGeneration: generation, status: 'enrolled'
  }).forUpdate().limit(2);
  if (rows.length !== 1 || rows[0].id !== machineId) {
    throw pendingCapacityUnavailable();
  }
  return rows[0];
}

async function emptySqlDomain(trx: Knex.Transaction, computerId: string): Promise<void> {
  for (const table of ['workspace_machine_capacity_active_generations', 'workspace_machine_capacity_state',
    'workspace_machine_capacity_reservations', 'workspace_machine_operations', 'workspace_machine_closed_capacity_challenges']) {
    if (await trx(table).where({ computerId }).first()) throw pendingCapacityUnavailable();
  }
  if (await trx('workspace_runs').where({ computerId }).whereNotIn('status', ['stopped', 'deleted']).first('id')
    || await trx('workspace_computer_operations').where({ computerId, status: 'pending' }).first('id')) throw pendingCapacityUnavailable();
}

function disposition(row: Row): NativeInitialArmDisposition {
  const saved = NativeInitialArmDispositionSchema.parse(json(row.disposition));
  same([row.id, row.computerId, row.machineId, row.userId, Number(row.assignmentGeneration), Number(row.computerRevision), row.activationId, row.requestSha256,
  row.dispositionSha256], [saved.recoveryId, saved.assignment.computerId, saved.assignment.machineId, saved.assignment.userId,
  saved.assignment.assignmentGeneration, saved.computerRevision, saved.original.activationId, saved.requestSha256, nativeInitialDispositionDigest(saved)]);
  return saved;
}

/** Normal pending delivery remains closed until the original completion and exact replacement head exist. */
export async function completedInitialDisposition(trx: Knex.Transaction, computerId: string, policy: MachineCapacityPolicy) {
  if (!await trx.schema.hasTable(INITIAL_DISPOSITIONS)) return undefined;
  const row: Row | undefined = await trx(INITIAL_DISPOSITIONS).where({ computerId }).first();
  if (!row) return undefined;
  const saved = disposition(row), completed = await trx(INITIAL_COMPLETIONS).where({ recoveryId: saved.recoveryId }).first();
  if (!completed || completed.dispositionSha256 !== nativeInitialDispositionDigest(saved)) throw pendingCapacityUnavailable();
  same(saved.nextPolicy, policy);
  NativeInitialDispositionCompletionSchema.parse(json(completed.completion));
  return saved;
}

/** Original singleton, or exactly the archived prior plus approved replacement. No extra policy is adopted. */
export async function assertInitialDispositionPolicySet(trx: Knex.Transaction, machine: BoundMachine,
  policy: MachineCapacityPolicy, rows: readonly Row[]): Promise<void> {
  const saved = await completedInitialDisposition(trx, machine.computerId, policy);
  if (saved) assertMachine(saved, machine);
  const expected = saved ? [saved.priorPolicy, saved.nextPolicy] : [policy];
  if (rows.length !== expected.length) throw pendingCapacityUnavailable();
  for (const original of expected) {
    const matches = rows.filter(row => row.id === original.id && Number(row.revision) === original.revision);
    if (matches.length !== 1) throw pendingCapacityUnavailable();
    const row = matches[0]!;
    if (row.digest !== machineCapacityPolicyDigest(original) || row.configDigest !== original.configDigest) throw pendingCapacityUnavailable();
    same(MachineCapacityPolicySchema.parse(json(row.policy)), original);
    same([row.computerId, row.machineId, row.userId, Number(row.assignmentGeneration), row.profileId, row.profileRevision,
    Number(row.cpuMillis), String(row.memoryBytes), row.approvedSpecDigest],
      [original.assignment.computerId, original.assignment.machineId, original.assignment.userId, original.assignment.assignmentGeneration,
      original.placement.profileId, original.placement.profileRevision, original.total.cpuMillis, String(original.total.memoryBytes), original.approvedSpecDigest]);
  }
}

function assertMachine(saved: NativeInitialArmDisposition, machine: BoundMachine): void {
  same(saved.assignment, assignment(machine));
  if (saved.machineIdentity.credentialEpoch !== machine.credentialEpoch || saved.machineIdentity.publicKeySha256 !== sha(machine.publicKey)) throw pendingCapacityUnavailable();
}

function assignment(machine: BoundMachine) {
  return {
    machineId: machine.id, computerId: machine.computerId,
    userId: machine.userId, assignmentGeneration: machine.assignmentGeneration
  };
}

async function clock(trx: Knex.Transaction): Promise<Date> {
  const value = new Date((await trx.raw('select clock_timestamp() as now')).rows[0].now);
  if (!Number.isFinite(value.getTime())) {
    throw pendingCapacityUnavailable();
  }
  return value;
}

async function registrationSnapshot(trx: Knex.Transaction, computerId: string): Promise<unknown> {
  // Preserve PostgreSQL's own timestamp/numeric representation, avoiding driver Date/string normalization.
  const value = await trx(`${registrations} as r`).where('r.computerId', computerId)
    .select(trx.raw('to_jsonb(r) AS snapshot')).first();
  if (!value) {
    throw pendingCapacityUnavailable();
  }
  return value.snapshot;
}

function sha(value: string): string { return createHash('sha256').update(value).digest('hex'); }

function same(a: unknown, b: unknown): void {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))) : item);
  if (canonical(a) !== canonical(b)) throw pendingCapacityUnavailable();
}

function json(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) as unknown : value; }
