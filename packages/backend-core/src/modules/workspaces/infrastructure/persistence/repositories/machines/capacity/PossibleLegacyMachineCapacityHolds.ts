import type { Knex } from 'knex';
import { assertInitialNativeCapacityDomain } from './InitialNativeCapacityDomain.js';
import { connectionKey } from '../connections/MachineConnectionAuthority.js';
import { assertPreparedCapacityLink } from './PendingMachineCapacityIntentValidation.js';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema } from '@gaia-framework/workspace-machine-protocol';
import {
  ActiveCapacityOperationSchema, CapacityEnsureOperationSchema, MachineCapacityPolicySchema, MachineAssignmentSchema,
  CommittedCapacityActivationSchema, OriginalNativeCapacityReadySchema, OriginalNativeCapacityActiveSchema,
  OriginalNativeCapacityRetirementSchema, ActiveCapacityObservationSchema, assertActiveCapacityRetirement,
  activeCapacityValueDigest, activeCapacityNativeBoundaryDigest, machineCapacityPolicyDigest,
  type ActiveCapacityOperation, type ActiveCapacityRetirementOperation
} from '@gaia-framework/workspace-machine-protocol';
import { capacityAccounting, capacityInteger } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';
import {
  possibleLegacyMachineCapacityWriter, type PossibleLegacyMachineCapacityWriter,
  type PendingLegacyMachineCapacityCapture
} from '../../../../../domain/models/machines/PossibleLegacyMachineCapacityHold.js';
import { pendingCapacityUnavailable } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import type { PendingMachineCapacityApproval } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import type { ExecutionMachineIdentity } from '../../../../../domain/models/machines/ExecutionMachineIdentity.js';
import type { MachineConnectionFence } from '../../../../../domain/models/machines/MachineConnection.js';

const reservations = 'workspace_machine_capacity_reservations';
const captureReference = z.object({
  version: z.literal(1), kind: z.literal('possible-legacy-sql-writer'),
  registrationId: IdentitySchema,
  originalEnsure: z.object({ operationId: IdentitySchema, requestDigest: DigestSchema }).strict(),
  observedConnection: z.object({
    machineId: IdentitySchema, connectionId: IdentitySchema,
    generation: GenerationSchema, credentialEpoch: GenerationSchema
  }).strict(),
}).strict();
const sourceColumns = ['id', 'computerId', 'machineId', 'userId', 'assignmentGeneration', 'workspaceId',
  'workspaceGeneration', 'requestDigest', 'operation', 'operationVersion', 'capacityReservationId',
  'capacityDispatchAuthority', 'capacityRetirementProof', 'protectedAuthority', 'state'];

/** Caller holds the actual Computer/current connection and immutable pending registration locks. */
export async function capturePossibleLegacyMachineCapacityHolds(transaction: Knex.Transaction,
  approval: PendingMachineCapacityApproval, machine: ExecutionMachineIdentity,
  fence: MachineConnectionFence): Promise<PendingLegacyMachineCapacityCapture> {
  // Historical schemas have no v3 linkage column. Its absence never admits a v3 row.
  const activeLinkColumn = await transaction.schema.hasColumn('workspace_machine_operations', 'reconciledFromOperationId');
  const selectedColumns = activeLinkColumn ? [...sourceColumns, 'reconciledFromOperationId'] : sourceColumns;
  let cursor: string | undefined, possible = 0n, inserted = 0n;
  while (true) {
    const query = transaction('workspace_machine_operations').where({ computerId: machine.computerId })
      .orderBy('id').limit(100).forUpdate().select(selectedColumns);
    if (cursor) query.andWhere('id', '>', cursor);
    const page: Array<Record<string, unknown>> = await query;
    if (!page.length) break;
    for (const row of page) {
      if (row.operationVersion === 3) {
        await assertOriginalActiveCapacityAccounting(transaction, row, machine.computerId);
        cursor = String(row.id);
        continue;
      }
      if (row.operationVersion === 2) {
        const linked = activeLinkColumn ? await transaction('workspace_machine_operations').where({
          operationVersion: 3,
          reconciledFromOperationId: row.id
        }).orderBy('id').limit(2).forUpdate().select(selectedColumns) : [];
        if (linked.length) {
          if (linked.length !== 1) throw pendingCapacityUnavailable('Original prepared-to-active accounting link is ambiguous');
          await assertOriginalActiveCapacityAccounting(transaction, linked[0], machine.computerId);
        } else await assertPreparedCapacityLink(transaction, row);
        cursor = String(row.id);
        continue;
      }
      const writer = possibleLegacyMachineCapacityWriter(row, machine.computerId);
      if (writer) {
        possible++;
        if (await retainWriter(transaction, approval, machine, fence, writer)) inserted++;
      }
      cursor = String(row.id);
    }
  }
  const held = await readHeldCapacityAccounting(transaction, machine.computerId);

  return {
    registrationId: approval.policy.id, phase: 'pending', admission: 'closed-prerequisites', inventoryVerified: false,
    possibleSqlWriters: String(possible), insertedHolds: String(inserted), heldGenerations: String(held.heldGenerations),
    heldCpuMillis: String(held.cpuMillis), heldMemoryBytes: String(held.memoryBytes)
  };
}

async function readHeldCapacityAccounting(transaction: Knex.Transaction, computerId: string) {
  const aggregate = await transaction(reservations).where({ computerId, accounting: 'held' })
    .count({ heldGenerations: '*' }).sum({ cpuMillis: 'cpuMillis', memoryBytes: 'memoryBytes' }).first();
  if (!aggregate) throw new Error('Legacy capacity aggregate is unavailable');
  return capacityAccounting({
    heldGenerations: aggregate.heldGenerations,
    cpuMillis: aggregate.cpuMillis ?? '0', memoryBytes: aggregate.memoryBytes ?? '0'
  });
}

async function retainWriter(transaction: Knex.Transaction, approval: PendingMachineCapacityApproval,
  machine: ExecutionMachineIdentity, fence: MachineConnectionFence, writer: PossibleLegacyMachineCapacityWriter): Promise<boolean> {
  if (writer.binding.userId !== machine.userId) throw pendingCapacityUnavailable('Legacy capacity owner history requires reconciliation');
  const key = {
    machineId: writer.binding.machineId, assignmentGeneration: writer.binding.assignmentGeneration,
    workspaceId: writer.binding.workspaceId, writerGeneration: writer.binding.workspaceGeneration
  };
  const existing: Record<string, unknown> | undefined = await transaction(reservations).where(key).forUpdate().first();
  if (existing) {
    if (existing.accounting === 'released') await assertOriginalRetiredLegacyWriter(transaction, existing, writer);
    else assertSameHeldWriter(existing, approval, writer);
    return false;
  }
  const createdAt = (await transaction.raw('select clock_timestamp() as now')).rows[0].now;
  const reference = possibleLegacyCaptureReference(approval.policy.id, writer, fence, machine.credentialEpoch);
  await transaction(reservations).insert({
    id: randomUUID(), ...key, computerId: writer.binding.computerId,
    userId: writer.binding.userId, policyId: approval.policy.id, policyRevision: approval.policy.revision,
    ensureOperationId: writer.ensureOperationId, requestDigest: writer.requestDigest, specDigest: writer.specDigest,
    cpuMillis: writer.cpuMillis, memoryBytes: String(writer.memoryBytes), origin: 'reconciled-legacy',
    accounting: 'held', startPhase: 'unknown', acceptanceConnection: JSON.stringify(reference), createdAt
  });

  return true;
}

export function possibleLegacyCaptureReference(registrationId: string,
  writer: Pick<PossibleLegacyMachineCapacityWriter, 'ensureOperationId' | 'requestDigest'>,
  fence: MachineConnectionFence, credentialEpoch: number) {
  return captureReference.parse({
    version: 1,
    kind: 'possible-legacy-sql-writer',
    registrationId,
    originalEnsure: { operationId: writer.ensureOperationId, requestDigest: writer.requestDigest },
    observedConnection: { ...connectionKey(fence), credentialEpoch },
  });
}

function assertSameHeldWriter(row: Record<string, unknown>, approval: PendingMachineCapacityApproval,
  writer: PossibleLegacyMachineCapacityWriter): void {
  const actual = [row.computerId, row.userId, row.policyId, row.policyRevision, row.ensureOperationId,
  row.requestDigest, row.specDigest, row.origin, row.accounting, row.startPhase];
  const expected = [writer.binding.computerId, writer.binding.userId, approval.policy.id, approval.policy.revision,
  writer.ensureOperationId, writer.requestDigest, writer.specDigest, 'reconciled-legacy', 'held', 'unknown'];
  if (JSON.stringify(actual) !== JSON.stringify(expected) || capacityInteger(row.cpuMillis) !== BigInt(writer.cpuMillis)
    || capacityInteger(row.memoryBytes) !== BigInt(writer.memoryBytes)) throw pendingCapacityUnavailable('Legacy capacity writer history conflicts');
  assertHeldCaptureReference(row, approval, writer);
}

function assertHeldCaptureReference(row: Record<string, unknown>, approval: PendingMachineCapacityApproval,
  writer: PossibleLegacyMachineCapacityWriter): void {
  for (const key of ['retirementOperationId', 'retirementRequestDigest', 'retirementProof', 'retirementConnection', 'releasedAt']) {
    if (row[key] !== null) throw pendingCapacityUnavailable('Legacy capacity retirement history cannot be replaced');
  }
  const reference = parseCaptureReference(row.acceptanceConnection);
  if (reference.registrationId !== approval.policy.id || reference.originalEnsure.operationId !== writer.ensureOperationId
    || reference.originalEnsure.requestDigest !== writer.requestDigest
    || reference.observedConnection.machineId !== approval.policy.assignment.machineId) throw pendingCapacityUnavailable('Legacy capacity capture reference differs');
}

function parseCaptureReference(value: unknown) {
  try { return captureReference.parse(typeof value === 'string' ? JSON.parse(value) : value); }
  catch (error) {
    if (error instanceof SyntaxError || error instanceof z.ZodError) throw pendingCapacityUnavailable('Legacy capacity capture reference differs');
    throw error;
  }
}

/** Fresh database time after every awaited operation/hold lock; the current connection remains locked. */
export async function assertPossibleLegacyCaptureConnectionTime(transaction: Knex.Transaction,
  machine: ExecutionMachineIdentity, fence: MachineConnectionFence): Promise<void> {
  const row = await transaction('workspace_machine_connections').where({
    ...connectionKey(fence), credentialEpoch: machine.credentialEpoch,
    assignmentGeneration: machine.assignmentGeneration
  }).whereNull('closedAt').first('expiresAt');
  const now = new Date((await transaction.raw('select clock_timestamp() as now')).rows[0].now).getTime();
  const expiresAt: unknown = row?.expiresAt;
  let expiry = Number.NaN;
  if (expiresAt instanceof Date) expiry = expiresAt.getTime();
  else if (typeof expiresAt === 'string') expiry = Date.parse(expiresAt);
  if (!row || !Number.isFinite(now) || !Number.isFinite(expiry) || expiry <= now) throw new Error('Legacy capacity current connection expired');
}

/** Original persisted accounting DATA only. No current route, native loan, admission or release is minted.
 * Re-read the SAME locked SQL row so a caller's substitute row cannot qualify a different intent. */
export async function assertOriginalActiveCapacityAccounting(trx: Knex.Transaction, input: Record<string, unknown>, computerId: string): Promise<void> {
  if (input.operationVersion !== 3 || typeof input.id !== 'string') throw activeAccountingUnavailable();
  const row: Record<string, unknown> | undefined = await trx('workspace_machine_operations').where({ id: input.id, computerId, operationVersion: 3 })
    .forUpdate().first();
  if (!row) throw activeAccountingUnavailable();
  for (const name of [...sourceColumns, 'reconciledFromOperationId']) if (!sameAccountingData(input[name], row[name])) throw activeAccountingUnavailable();
  const operation = activeAccountingOperation(row, computerId);
  await assertInitialNativeCapacityDomain(trx, computerId, operation.binding.machineId);
  await requireOriginalAccountingActivation(trx, row, operation);
  if (operation.kind === 'workspace.ensure') {
    if (['stopped', 'deleted'].includes(String(row.state)) || row.capacityRetirementProof !== null
      || typeof row.protectedAuthority !== 'string' || !row.protectedAuthority.startsWith('gcm3.') || row.protectedAuthority.length > 90000) throw activeAccountingUnavailable();
    const hold: Record<string, unknown> | undefined = await trx(reservations).where({ id: operation.reservation.id }).forUpdate().first();
    if (!hold) throw activeAccountingUnavailable();
    const b = operation.binding;
    if (!sameAccountingData([hold.computerId, hold.machineId, hold.userId, Number(hold.assignmentGeneration), hold.workspaceId, Number(hold.writerGeneration),
    hold.policyId, Number(hold.policyRevision), hold.id, hold.ensureOperationId, hold.specDigest],
      [b.computerId, b.machineId, b.userId, b.assignmentGeneration, b.workspaceId, b.workspaceGeneration,
      operation.policy.id, operation.policy.revision, operation.reservation.id, operation.reservation.ensureOperationId, operation.specDigest])
      || capacityInteger(hold.cpuMillis) !== BigInt(operation.spec.cpuMillis) || capacityInteger(hold.memoryBytes) !== BigInt(operation.spec.memoryBytes)) throw activeAccountingUnavailable();
    if (row.reconciledFromOperationId === null) {
      if (hold.origin !== 'accepted-active-v3' || hold.ensureOperationId !== operation.id || hold.requestDigest !== operation.requestDigest) throw activeAccountingUnavailable();
    } else {
      if (typeof row.reconciledFromOperationId !== 'string' || hold.origin !== 'accepted-v2') throw activeAccountingUnavailable();
      const prior: Record<string, unknown> | undefined = await trx('workspace_machine_operations').where({ id: row.reconciledFromOperationId, operationVersion: 2 }).forUpdate().first();
      if (!prior) throw activeAccountingUnavailable();
      const original = CapacityEnsureOperationSchema.parse(accountingJson(prior.operation));
      if (prior.state !== 'prepared' || prior.capacityReservationId !== hold.id || prior.capacityDispatchAuthority !== null || prior.capacityRetirementProof !== null
        || typeof prior.protectedAuthority !== 'string' || !prior.protectedAuthority.startsWith('gcm2.') || prior.protectedAuthority.length > 90000
        || original.id !== prior.id || original.id !== hold.ensureOperationId || original.requestDigest !== prior.requestDigest || original.requestDigest !== hold.requestDigest
        || !sameAccountingData(original.binding, operation.binding) || !sameAccountingData(original.spec, operation.spec)
        || !sameAccountingData(original.policy, operation.policy) || original.specDigest !== operation.specDigest
        || !sameAccountingData(original.reservation, operation.reservation)) throw activeAccountingUnavailable();
      const pb = original.binding;
      if (!sameAccountingData([prior.computerId, prior.machineId, prior.userId, Number(prior.assignmentGeneration), prior.workspaceId, Number(prior.workspaceGeneration)],
        [pb.computerId, pb.machineId, pb.userId, pb.assignmentGeneration, pb.workspaceId, pb.workspaceGeneration])) throw activeAccountingUnavailable();
    }
    await requireOriginalReservationAccounting(trx, hold);
    return;
  }
  if (row.capacityReservationId !== null || row.protectedAuthority !== null || row.reconciledFromOperationId !== null || row.state === 'running') throw activeAccountingUnavailable();
  if (row.state === 'stopped' || row.state === 'deleted') await requireOriginalRetirementAccounting(trx, row, operation);
  else {
    if (row.capacityRetirementProof !== null) throw activeAccountingUnavailable();
    for (const target of operation.retirements) {
      const hold = await accountingTargetHold(trx, operation, target);
      await requireOriginalReservationAccounting(trx, hold);
    }
  }
}

function activeAccountingOperation(row: Record<string, unknown>, computerId: string): ActiveCapacityOperation {
  const operation = ActiveCapacityOperationSchema.parse(accountingJson(row.operation)), b = operation.binding;
  if (row.operationVersion !== 3 || b.computerId !== computerId
    || !sameAccountingData([row.id, row.computerId, row.machineId, row.userId, Number(row.assignmentGeneration), row.workspaceId, Number(row.workspaceGeneration), row.requestDigest],
      [operation.id, b.computerId, b.machineId, b.userId, b.assignmentGeneration, b.workspaceId, b.workspaceGeneration, operation.requestDigest])
    || !['prepared', 'accepted', 'running', 'stopped', 'deleted', 'outcome_unknown', 'rejected'].includes(String(row.state))) throw activeAccountingUnavailable();
  if (row.state !== 'prepared') ActiveCapacityObservationSchema.parse({
    operationId: operation.id, requestDigest: operation.requestDigest, state: row.state,
    ...(row.code ? { code: row.code } : {}), ...(row.capacityRetirementProof ? { retirement: accountingJson(row.capacityRetirementProof) } : {})
  });
  return operation;
}

async function requireOriginalAccountingActivation(trx: Knex.Transaction, row: Record<string, unknown>, operation: ActiveCapacityOperation): Promise<void> {
  const original = await trx('workspace_machine_capacity_active_generations').where({
    activationId: operation.activation.activationId,
    computerId: operation.binding.computerId
  }).forUpdate().first();
  if (!original || !['active', 'sealed', 'retired'].includes(String(original.state)) || typeof original.publicationId !== 'string'
    || !original.publicationId || !original.nativeActiveReceipt || !original.currentRoute) throw activeAccountingUnavailable();
  const committed = CommittedCapacityActivationSchema.parse(accountingJson(original.committedActivation)),
    ready = OriginalNativeCapacityReadySchema.parse(accountingJson(original.nativeReady)), active = OriginalNativeCapacityActiveSchema.parse(accountingJson(original.nativeActiveReceipt));
  const { deadlineUtc: _deadline, ...route } = committed.current;
  if (!sameAccountingData([original.machineId, original.computerId, original.userId, Number(original.assignmentGeneration)],
    [operation.binding.machineId, operation.binding.computerId, operation.binding.userId, operation.binding.assignmentGeneration])
    || !sameAccountingData(committed.reference, operation.activation) || !sameAccountingData(active.reference, operation.activation)
    // Strict typed projections share field order; object construction order is not an assignment change.
    || !sameAccountingData(MachineAssignmentSchema.parse(committed.current.assignment), MachineAssignmentSchema.parse({
      machineId: operation.binding.machineId,
      computerId: operation.binding.computerId, userId: operation.binding.userId, assignmentGeneration: operation.binding.assignmentGeneration
    }))
    || Number(original.activationGeneration) !== operation.activation.activationGeneration || original.policyDigest !== operation.activation.policyDigest
    || original.nativeBoundaryDigest !== operation.activation.nativeBoundaryDigest || original.nativeActiveSha256 !== activeCapacityValueDigest(active)
    || committed.nativeReadySha256 !== activeCapacityValueDigest(ready) || active.committedActivationSha256 !== activeCapacityValueDigest(committed)
    || active.nativeBoundaryDigest !== activeCapacityNativeBoundaryDigest(ready.originalNativeBirth) || ready.activationId !== operation.activation.activationId
    || ready.heldSetRevision !== committed.heldSetRevision || ready.heldSetSha256 !== committed.heldSetSha256
    || !sameAccountingData(accountingJson(original.currentRoute), route) || !sameAccountingData(accountingJson(row.capacityDispatchAuthority), route)) throw activeAccountingUnavailable();
  const policyRow = await trx('workspace_machine_capacity_policies').where({ id: original.policyId, revision: original.policyRevision }).forUpdate().first();
  if (!policyRow) {
    throw activeAccountingUnavailable();
  }
  const policy = MachineCapacityPolicySchema.parse(accountingJson(policyRow.policy));
  if (!sameAccountingData(operation.policy, { id: policy.id, revision: policy.revision, digest: policyRow.digest, configDigest: policy.configDigest })
    || policyRow.digest !== machineCapacityPolicyDigest(policy) || policyRow.digest !== operation.activation.policyDigest || policy.configDigest !== ready.originalNativeBirth.configDigest
    || !sameAccountingData(policy.assignment, committed.current.assignment)) throw activeAccountingUnavailable();
}

async function accountingTargetHold(trx: Knex.Transaction, operation: ActiveCapacityRetirementOperation, target: ActiveCapacityRetirementOperation['retirements'][number]) {
  const hold: Record<string, unknown> | undefined = await trx(reservations).where({ id: target.reservationId }).forUpdate().first();
  if (!hold || hold.computerId !== operation.binding.computerId || hold.userId !== operation.binding.userId || hold.workspaceId !== operation.binding.workspaceId
    || Number(hold.writerGeneration) !== target.workspaceGeneration || hold.ensureOperationId !== target.ensureOperationId || hold.specDigest !== target.specDigest
    || Number(hold.writerGeneration) > operation.fenceThroughGeneration) throw activeAccountingUnavailable();
  return hold;
}

async function requireOriginalRetirementAccounting(trx: Knex.Transaction, row: Record<string, unknown>, operation: ActiveCapacityRetirementOperation): Promise<void> {
  if (row.state !== (operation.kind === 'workspace.stop' ? 'stopped' : 'deleted')) throw activeAccountingUnavailable();
  const proof = OriginalNativeCapacityRetirementSchema.parse(accountingJson(row.capacityRetirementProof));
  assertActiveCapacityRetirement(operation, proof);
  for (const target of operation.retirements) {
    const hold = await accountingTargetHold(trx, operation, target);
    if (hold.accounting !== 'released' || hold.retirementOperationId !== operation.id || hold.retirementRequestDigest !== operation.requestDigest
      || !sameAccountingData(accountingJson(hold.retirementProof), proof) || !hold.releasedAt) throw activeAccountingUnavailable();
    requireAccountingConnection(hold.retirementConnection, operation.binding.machineId);
  }
  // Any additional still-held generation in the original fence remains an obligation, never a terminal refund.
  if (await trx(reservations).where({ computerId: operation.binding.computerId, userId: operation.binding.userId, workspaceId: operation.binding.workspaceId, accounting: 'held' })
    .where('writerGeneration', '<=', operation.fenceThroughGeneration).forUpdate().first('id')) throw activeAccountingUnavailable();
}

async function requireOriginalReservationAccounting(trx: Knex.Transaction, hold: Record<string, unknown>): Promise<void> {
  if (hold.hostRetirementId !== null && hold.hostRetirementId !== undefined) throw activeAccountingUnavailable();
  if (hold.accounting === 'held') {
    if (!['pending', 'provisioning', 'running', 'unknown'].includes(String(hold.startPhase))) throw activeAccountingUnavailable();
    for (const name of ['retirementOperationId', 'retirementRequestDigest', 'retirementProof', 'retirementConnection', 'releasedAt']) if (hold[name] !== null) throw activeAccountingUnavailable();
    return;
  }
  if (hold.accounting !== 'released' || typeof hold.retirementOperationId !== 'string') throw activeAccountingUnavailable();
  const row: Record<string, unknown> | undefined = await trx('workspace_machine_operations').where({ id: hold.retirementOperationId, operationVersion: 3 }).forUpdate().first();
  if (!row) {
    throw activeAccountingUnavailable();
  }
  const operation = activeAccountingOperation(row, String(hold.computerId));
  if (operation.kind === 'workspace.ensure') {
    throw activeAccountingUnavailable();
  }
  await requireOriginalAccountingActivation(trx, row, operation);
  if (!operation.retirements.some(target => target.reservationId === hold.id)) throw activeAccountingUnavailable();
  await requireOriginalRetirementAccounting(trx, row, operation);
}

function requireAccountingConnection(input: unknown, machineId: string): void {
  const row = z.object({ machineId: IdentitySchema, connectionId: IdentitySchema, generation: GenerationSchema, credentialEpoch: GenerationSchema }).strict().parse(accountingJson(input));
  if (row.machineId !== machineId) throw activeAccountingUnavailable();
}

function accountingJson(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) : value; }

function sameAccountingData(left: unknown, right: unknown): boolean {
  // Undefined is allowed only for the absence of a post-migration field in a historical scan input.
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return activeCapacityValueDigest(left) === activeCapacityValueDigest(right);
}

function activeAccountingUnavailable(): Error { return pendingCapacityUnavailable('Original active capacity accounting differs'); }

async function assertOriginalRetiredLegacyWriter(trx: Knex.Transaction, hold: Record<string, unknown>, writer: PossibleLegacyMachineCapacityWriter): Promise<void> {
  const b = writer.binding;
  if (!sameAccountingData([hold.computerId, hold.userId, hold.machineId, Number(hold.assignmentGeneration), hold.workspaceId, Number(hold.writerGeneration),
  hold.ensureOperationId, hold.requestDigest, hold.specDigest, hold.origin],
    [b.computerId, b.userId, b.machineId, b.assignmentGeneration, b.workspaceId, b.workspaceGeneration, writer.ensureOperationId, writer.requestDigest, writer.specDigest, 'reconciled-legacy'])
    || capacityInteger(hold.cpuMillis) !== BigInt(writer.cpuMillis) || capacityInteger(hold.memoryBytes) !== BigInt(writer.memoryBytes)) throw activeAccountingUnavailable();
  const reference = parseCaptureReference(hold.acceptanceConnection);
  if (reference.registrationId !== hold.policyId || reference.originalEnsure.operationId !== writer.ensureOperationId
    || reference.originalEnsure.requestDigest !== writer.requestDigest) throw activeAccountingUnavailable();
  const originalPolicy = await trx('workspace_machine_capacity_policies').where({ id: hold.policyId, revision: hold.policyRevision }).forUpdate().first();
  if (!originalPolicy) {
    throw activeAccountingUnavailable();
  }
  const policy = MachineCapacityPolicySchema.parse(accountingJson(originalPolicy.policy));
  if (originalPolicy.digest !== machineCapacityPolicyDigest(policy) || reference.observedConnection.machineId !== policy.assignment.machineId
    || policy.assignment.computerId !== writer.binding.computerId || policy.assignment.userId !== writer.binding.userId) throw activeAccountingUnavailable();
  await requireOriginalReservationAccounting(trx, hold);
}
