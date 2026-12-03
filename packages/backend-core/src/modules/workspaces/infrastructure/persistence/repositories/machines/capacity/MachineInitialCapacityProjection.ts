import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { Knex } from 'knex';
import { CapacityChallengeHeaderSchema, CommittedCapacityActivationSchema, OriginalNativeCapacityReadySchema,
  OriginalNativeCapacityActiveSchema, activeCapacityValueDigest, activeCapacityNativeBoundaryDigest } from '@gaia-framework/workspace-machine-protocol';
import type { PendingMachineCapacityApproval } from '../../../../../domain/models/machines/MachineCapacityRegistration.js';
import { capacityInteger } from '../../../../../domain/models/machines/MachineCapacityAuthority.js';
import { assertInitialNativeCapacityDomain } from './InitialNativeCapacityDomain.js';
import { assertInitialDispositionPolicySet } from './KnexMachineInitialArmDispositionRepository.js';

type Row = Record<string, unknown>;
export interface InitialCapacityPublicationProjection { status: 'active' | 'sealed' | 'reconciliation-required'; activationGeneration: number | null }

/** One repeatable-read snapshot only. This read model never returns a dispatch certificate or private native bytes. */
export async function readInitialCapacityPublication(transaction: Knex.Transaction, approval: PendingMachineCapacityApproval | undefined,
  machine: Row | undefined, assignmentGeneration: number): Promise<InitialCapacityPublicationProjection | undefined> {
  if (!approval || !machine || !await transaction.schema.hasTable('workspace_machine_capacity_active_generations')) return undefined;
  const policy = approval.policy, assignment = policy.assignment;
  if (assignment.machineId !== machine.id || assignment.assignmentGeneration !== assignmentGeneration) return undefined;
  await assertInitialNativeCapacityDomain(transaction, assignment.computerId, assignment.machineId);
  const row: Row | undefined = await transaction('workspace_machine_capacity_active_generations')
    .where({ computerId: assignment.computerId }).orderBy('activationGeneration', 'desc').first();
  if (!row) return undefined;
  const unavailable: InitialCapacityPublicationProjection = { status: 'reconciliation-required', activationGeneration: null };
  try {
    const policies: Row[] = await transaction('workspace_machine_capacity_policies').where({ computerId: assignment.computerId });
    await assertInitialDispositionPolicySet(transaction, { id: String(machine.id), computerId: assignment.computerId,
      userId: assignment.userId, assignmentGeneration, credentialEpoch: Number(machine.credentialEpoch), publicKey: String(machine.publicKey) }, policy, policies);
  } catch { return unavailable; }
  if (!['active', 'sealed'].includes(String(row.state)) || typeof row.publicationId !== 'string' || !row.publicationId) return unavailable;
  const active = OriginalNativeCapacityActiveSchema.safeParse(json(row.nativeActiveReceipt));
  const committed = CommittedCapacityActivationSchema.safeParse(json(row.committedActivation));
  const ready = OriginalNativeCapacityReadySchema.safeParse(json(row.nativeReady));
  if (!active.success || !committed.success || !ready.success) return unavailable;
  const reference = active.data.reference;
  const generation = capacityInteger(row.activationGeneration);
  if (generation < 1n || generation > BigInt(Number.MAX_SAFE_INTEGER)) return unavailable;
  if (!same([row.machineId, row.userId, row.assignmentGeneration, row.policyId, row.policyRevision, row.policyDigest,
    row.activationId, row.nativeBoundaryDigest], [assignment.machineId, assignment.userId, assignmentGeneration,
    policy.id, policy.revision, approval.policyDigest, reference.activationId, reference.nativeBoundaryDigest])
    || Number(generation) !== reference.activationGeneration || reference.policyDigest !== approval.policyDigest
    || !same(reference, committed.data.reference)
    || row.nativeActiveSha256 !== activeCapacityValueDigest(active.data)
    || active.data.committedActivationSha256 !== activeCapacityValueDigest(committed.data)
    || committed.data.nativeReadySha256 !== activeCapacityValueDigest(ready.data)
    || ready.data.nativeBoundaryDigest !== activeCapacityNativeBoundaryDigest(ready.data.originalNativeBirth)
    || ready.data.nativeBoundaryDigest !== reference.nativeBoundaryDigest
    || active.data.nativeBoundaryDigest !== reference.nativeBoundaryDigest
    || ready.data.originalNativeBirth.configDigest !== policy.configDigest) return unavailable;
  const challenge = await transaction('workspace_machine_capacity_active_challenges').where({ id: row.activationId,
    computerId: assignment.computerId }).first('header');
  if (!challenge) return unavailable;
  const header = CapacityChallengeHeaderSchema.safeParse(json(challenge.header));
  if (!header.success || !same(header.data.policy, policy) || !same(header.data.current, committed.data.current)
    || header.data.policyDigest !== approval.policyDigest || header.data.activationId !== reference.activationId
    || ready.data.activationId !== reference.activationId || ready.data.challenge !== header.data.challenge
    || ready.data.heldSetRevision !== header.data.heldSetRevision || ready.data.heldSetSha256 !== header.data.heldSetSha256
    || committed.data.heldSetRevision !== ready.data.heldSetRevision || committed.data.heldSetSha256 !== ready.data.heldSetSha256
    || committed.data.current.powerEpoch !== 0) return unavailable;
  const { deadlineUtc: _deadline, ...originalRoute } = committed.data.current;
  if (!same(json(row.currentRoute), originalRoute)) return unavailable;
  if (row.state === 'sealed') return { status: 'sealed', activationGeneration: Number(generation) };
  if (!await currentPublishedRoute(transaction, machine, originalRoute)) return unavailable;

  return { status: 'active', activationGeneration: Number(generation) };
}

async function currentPublishedRoute(transaction: Knex.Transaction, machine: Row,
  route: Omit<ReturnType<typeof CommittedCapacityActivationSchema.parse>['current'], 'deadlineUtc'>): Promise<boolean> {
  const head = await transaction('workspace_machine_connection_heads').where({ machineId: machine.id }).first();
  if (head?.dispatchState !== 'active' || head.handoverId !== null
    || head.connectionId !== route.connectionId || capacityInteger(head.generation) !== BigInt(route.connectionGeneration)
    || capacityInteger(machine.credentialEpoch) !== BigInt(route.credentialEpoch)) return false;
  const session = await transaction('workspace_machine_connections').where({ machineId: machine.id,
    connectionId: route.connectionId, generation: route.connectionGeneration, credentialEpoch: route.credentialEpoch,
    assignmentGeneration: route.assignment.assignmentGeneration }).whereNull('closedAt').first();
  if (session?.protocolVersion !== 3 || session.routeOwnerInstanceId !== route.routeOwnerInstanceId
    || session.routeRegistrationId !== route.routeRegistrationId || !session.credentialId) return false;
  const credential = await transaction('workspace_machine_credentials').where({ id: session.credentialId, machineId: machine.id,
    credentialEpoch: route.credentialEpoch }).first('expiresAt');
  const now = (await transaction.raw('select clock_timestamp() as now')).rows[0].now as Date;

  return Boolean(credential && new Date(credential.expiresAt).getTime() > now.getTime()
    && new Date(session.expiresAt).getTime() > now.getTime());
}

function json(value: unknown): unknown { return typeof value === 'string' ? JSON.parse(value) as unknown : value; }

function same(left: unknown, right: unknown): boolean {
  const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareOrdinalStrings(a, b))) : item);
  return canonical(left) === canonical(right);
}
