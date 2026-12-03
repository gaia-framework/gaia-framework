import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineAssignmentSchema, WorkspaceBindingSchema } from '../bindings.js';
import {
  MachineCapacityBudgetSchema, MachineCapacityPolicySchema, MachineCapacityPolicyReferenceSchema,
  MachineCapacityRetirementTargetSchema, type MachineCapacityPolicy
} from './capacity.js';
import { MachineOperationSchema, MAX_MACHINE_FRAME_BYTES } from '../session/messages.js';
import { WorkspaceConnectionAuthoritySchema } from '../session/workspaceAuthority.js';
import { machineCapacityPolicyDigest, machineCapacitySpecDigest } from '../session/signing.js';

export const ACTIVE_CAPACITY_MAX_ROWS = 8192;
export const ACTIVE_CAPACITY_PAGE_ROWS = 32;
export const ACTIVE_CAPACITY_MAX_BYTES = 8 * 1024 * 1024;
export const NATIVE_CAPACITY_POLICY_MAX_BYTES = 16 * 1024;
const decimal = z.string().regex(/^(0|[1-9][0-9]*)$/).max(40);
const positiveDecimal = z.string().regex(/^[1-9][0-9]*$/).max(40);
const sha = DigestSchema;
const invocation = z.string().regex(/^[a-f0-9]{32}$/);
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const buildText = z.string().min(1).max(128).regex(/^[A-Za-z0-9._+~-]+$/);
const pid = z.number().int().min(1).max(0x7fffffff);
const nonnegativeInteger = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const utc = z.iso.datetime();

/** Independently selected static input. Actual config, boot and cgroup births are deliberately absent. */
export const NativeCapacityStaticPolicySchema = z.object({
  version: z.literal(1), profile: z.literal('linux-native-cgroup2-systemd-docker-v1'), installationId: identifier,
  total: MachineCapacityBudgetSchema, hostReserve: MachineCapacityBudgetSchema,
  build: z.object({
    kernelRelease: buildText, kernelImageSha256: sha,
    systemdVersion: buildText, systemdExecutableSha256: sha, dockerVersion: z.literal('29.1.3'),
    dockerExecutableSha256: sha, containerdExecutableSha256: sha, runcExecutableSha256: sha,
    nodeExecutableSha256: sha, agentReleaseSha256: sha, sliceTemplateSha256: sha,
    daemonConfigurationSha256: sha, independentlyQualifiedNativeProfileSha256: sha
  }).strict(),
  domain: z.object({
    cgroupVersion: z.literal(2), cgroupDriver: z.literal('systemd'),
    sliceUnit: z.literal('gaiaworkloads.slice'), cpuPeriodMicros: z.literal(100000), memorySwapMax: z.literal('0'),
    pidsMax: z.number().int().min(128).max(1_048_576)
  }).strict(),
}).strict();
export type NativeCapacityStaticPolicy = z.infer<typeof NativeCapacityStaticPolicySchema>;

export const OriginalCapacityNativeBirthSchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-original-native-capacity-birth-v1'),
  policySha256: sha, configurationSha256: sha, configDigest: sha, installationId: identifier, bootId: IdentitySchema,
  service: z.object({ invocationId: invocation, pid, startTicks: positiveDecimal }).strict(),
  cgroup: z.object({
    path: z.literal('/gaiaworkloads.slice'), dev: decimal, ino: positiveDecimal,
    cpuMax: z.tuple([positiveDecimal, z.literal('100000')]), memoryMax: positiveDecimal,
    memorySwapMax: z.literal('0'), pidsMax: positiveDecimal, ancestorEffectiveLimitsSha256: sha
  }).strict(),
  daemon: z.object({
    unit: z.literal('docker.service'), pid, startTicks: positiveDecimal, invocationId: invocation,
    dockerId: z.string().min(1).max(128).regex(/^[A-Za-z0-9:_-]+$/), endpointDev: decimal,
    endpointIno: positiveDecimal, configurationSha256: sha
  }).strict(),
}).strict();
export type OriginalCapacityNativeBirth = z.infer<typeof OriginalCapacityNativeBirthSchema>;

export const ActiveCapacityReferenceSchema = z.object({
  version: z.literal(1), activationId: IdentitySchema,
  activationGeneration: GenerationSchema, policyDigest: sha, nativeBoundaryDigest: sha
}).strict();
export type ActiveCapacityReference = z.infer<typeof ActiveCapacityReferenceSchema>;
const envelope = {
  version: z.literal(3), id: IdentitySchema, binding: WorkspaceBindingSchema, requestDigest: sha,
  policy: MachineCapacityPolicyReferenceSchema, activation: ActiveCapacityReferenceSchema
};
const ensure = z.object({
  ...envelope, kind: z.literal('workspace.ensure'),
  reservation: z.object({ id: IdentitySchema, ensureOperationId: IdentitySchema }).strict(),
  specDigest: sha, spec: MachineOperationSchema.options[0].shape.spec
}).strict();
export const ActiveCapacityEnsureOperationSchema = ensure.superRefine((value, context) => {
  valid(value.policy.digest === value.activation.policyDigest, context, 'Active policy differs');
  valid(value.specDigest === machineCapacitySpecDigest(value.spec), context, 'Active resource specification differs');
  valid(value.requestDigest === activeCapacityOperationDigest(unsigned(value)), context, 'Active request digest differs');
});
export type ActiveCapacityEnsureOperation = z.infer<typeof ActiveCapacityEnsureOperationSchema>;
const targets = z.array(MachineCapacityRetirementTargetSchema).max(64);
const retirement = z.object({
  ...envelope, kind: z.enum(['workspace.stop', 'workspace.delete']),
  fenceThroughGeneration: GenerationSchema, retirements: targets
}).strict();
export const ActiveCapacityRetirementOperationSchema = retirement.superRefine((value, context) => {
  valid(value.policy.digest === value.activation.policyDigest, context, 'Active policy differs');
  retirementCoverage(value, context);
  valid(value.requestDigest === activeCapacityOperationDigest(unsigned(value)), context, 'Active request digest differs');
});
export type ActiveCapacityRetirementOperation = z.infer<typeof ActiveCapacityRetirementOperationSchema>;
export const ActiveCapacityOperationSchema = z.union([ActiveCapacityEnsureOperationSchema, ActiveCapacityRetirementOperationSchema]);
export type ActiveCapacityOperation = z.infer<typeof ActiveCapacityOperationSchema>;

export const ActiveCapacityHeldWriterSchema = z.object({
  reservationId: IdentitySchema, ensureOperationId: IdentitySchema,
  binding: WorkspaceBindingSchema, requestDigest: sha, specDigest: sha, cpuMillis: positiveDecimal, memoryBytes: positiveDecimal,
  origin: z.enum(['accepted-v2', 'reconciled-legacy', 'accepted-active-v3']),
  startPhase: z.enum(['pending', 'provisioning', 'running', 'unknown'])
}).strict();
export type ActiveCapacityHeldWriter = z.infer<typeof ActiveCapacityHeldWriterSchema>;
export const ActiveCapacityCurrentSchema = z.object({
  assignment: MachineAssignmentSchema, connectionId: IdentitySchema,
  connectionGeneration: GenerationSchema, credentialEpoch: GenerationSchema,
  routeOwnerInstanceId: z.string().min(1).max(255), routeRegistrationId: z.string().min(1).max(255),
  powerEpoch: nonnegativeInteger, deadlineUtc: utc
}).strict();
export const CapacityChallengeHeaderSchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-native-active-capacity-challenge-v1'),
  activationId: IdentitySchema, challenge: sha, policy: MachineCapacityPolicySchema, policyDigest: sha,
  heldSetRevision: positiveDecimal, heldSetSha256: sha, rowCount: z.number().int().min(0).max(ACTIVE_CAPACITY_MAX_ROWS),
  pageCount: z.number().int().min(0).max(ACTIVE_CAPACITY_MAX_ROWS / ACTIVE_CAPACITY_PAGE_ROWS),
  aggregateBytes: z.number().int().min(2).max(ACTIVE_CAPACITY_MAX_BYTES), current: ActiveCapacityCurrentSchema,
}).strict().superRefine((value, context) => {
  valid(value.policyDigest === machineCapacityPolicyDigest(value.policy), context, 'Challenge policy differs');
  valid(same(value.policy.assignment, value.current.assignment), context, 'Challenge assignment differs');
  valid(value.pageCount === Math.ceil(value.rowCount / ACTIVE_CAPACITY_PAGE_ROWS), context, 'Challenge page count differs');
});
export type CapacityChallengeHeader = z.infer<typeof CapacityChallengeHeaderSchema>;
export const CapacityChallengePageSchema = z.object({
  version: z.literal(1), activationId: IdentitySchema,
  heldSetRevision: positiveDecimal, ordinal: z.number().int().min(0).max(255),
  rows: z.array(ActiveCapacityHeldWriterSchema).min(1).max(ACTIVE_CAPACITY_PAGE_ROWS)
}).strict();
export type CapacityChallengePage = z.infer<typeof CapacityChallengePageSchema>;
export const OriginalNativeCapacityReadySchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-original-native-capacity-ready-v1'),
  activationId: IdentitySchema, challenge: sha, heldSetRevision: positiveDecimal, heldSetSha256: sha,
  nativeBoundaryDigest: sha, completeWriterInventorySha256: sha, protectedSourceSha256: sha,
  originalNativeBirth: OriginalCapacityNativeBirthSchema, originalDurableArmSha256: sha
}).strict();
export type OriginalNativeCapacityReady = z.infer<typeof OriginalNativeCapacityReadySchema>;
export const CommittedCapacityActivationSchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-sql-committed-native-capacity-v1'),
  reference: ActiveCapacityReferenceSchema, heldSetRevision: positiveDecimal, heldSetSha256: sha,
  current: ActiveCapacityCurrentSchema, nativeReadySha256: sha, committedAt: utc
}).strict();
export type CommittedCapacityActivation = z.infer<typeof CommittedCapacityActivationSchema>;
export const OriginalNativeCapacityActiveSchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-original-native-capacity-active-v1'),
  reference: ActiveCapacityReferenceSchema, committedActivationSha256: sha, nativeBoundaryDigest: sha,
  originalDurableActiveSha256: sha
}).strict().superRefine((value, context) => {
  valid(value.reference.nativeBoundaryDigest === value.nativeBoundaryDigest, context, 'Native active boundary differs');
});
export type OriginalNativeCapacityActive = z.infer<typeof OriginalNativeCapacityActiveSchema>;
export const OriginalNativeCapacityRetirementSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-original-active-capacity-retirement-v1'), operationId: IdentitySchema, requestDigest: sha,
  reference: ActiveCapacityReferenceSchema, binding: WorkspaceBindingSchema, fenceThroughGeneration: GenerationSchema,
  targets, admissionReceiptSha256: sha, resourceReceiptSha256: sha,
  cgroupEmptyScopes: z.array(z.object({
    containerId: z.string().regex(/^[a-f0-9]{64}$/), role: z.enum(['supervisor', 'workload']),
    cgroupDev: decimal, cgroupIno: positiveDecimal, populated: z.literal(0), pid: z.literal(0),
    exitCode: z.number().int().min(0).max(255)
  }).strict()).max(128), acceptedLifetimesSettledSha256: sha,
}).strict().superRefine((value, context) => {
  retirementCoverage({ ...value, retirements: value.targets }, context);
  const ids = value.cgroupEmptyScopes.map(row => row.containerId);
  const scopes = value.cgroupEmptyScopes.map(row => JSON.stringify([row.cgroupDev, row.cgroupIno]));
  valid(new Set(ids).size === ids.length && new Set(scopes).size === scopes.length, context, 'Duplicate retired physical resource');
});
export type OriginalNativeCapacityRetirement = z.infer<typeof OriginalNativeCapacityRetirementSchema>;

const observed = z.object({
  operationId: IdentitySchema, requestDigest: sha,
  state: z.enum(['accepted', 'running', 'stopped', 'deleted', 'outcome_unknown', 'rejected']),
  code: z.enum(['ok', 'stale_generation', 'binding_conflict', 'storage_unavailable', 'image_rejected',
    'operation_conflict', 'capacity_unavailable', 'internal_error']).optional(),
  retirement: OriginalNativeCapacityRetirementSchema.optional()
}).strict();
export const ActiveCapacityObservationSchema = observed.superRefine((value, context) => {
  valid((value.state === 'stopped' || value.state === 'deleted') === Boolean(value.retirement), context, 'Retirement terminal proof differs');
  if (value.retirement) valid(value.retirement.operationId === value.operationId
    && value.retirement.requestDigest === value.requestDigest, context, 'Retirement operation differs');
});
export type ActiveCapacityObservation = z.infer<typeof ActiveCapacityObservationSchema>;
const server = { version: z.literal(4), id: IdentitySchema, credentialEpoch: GenerationSchema };
export const ActiveCapacityServerFrameSchema = z.union([
  z.object({ ...server, kind: z.literal('capacity.activate-begin'), header: CapacityChallengeHeaderSchema }).strict(),
  z.object({ ...server, kind: z.literal('capacity.activate-page'), page: CapacityChallengePageSchema }).strict(),
  z.object({ ...server, kind: z.literal('capacity.activate-end'), activationId: IdentitySchema, heldSetRevision: positiveDecimal }).strict(),
  z.object({ ...server, kind: z.literal('capacity.activate-commit'), activation: CommittedCapacityActivationSchema }).strict(),
  z.object({ ...server, kind: z.literal('capacity.activate-published'), reference: ActiveCapacityReferenceSchema, nativeActiveSha256: sha }).strict(),
  z.object({
    ...server, kind: z.literal('capacity.operation-dispatch'), operation: ActiveCapacityOperationSchema,
    authority: WorkspaceConnectionAuthoritySchema.optional()
  }).strict().superRefine((value, context) => {
    valid((value.operation.kind === 'workspace.ensure') === Boolean(value.authority), context, 'Active supervisor authority differs');
    if (value.authority) valid(value.authority.workspaceId === value.operation.binding.workspaceId
      && value.authority.generation === value.operation.binding.workspaceGeneration, context, 'Active supervisor binding differs');
  }),
]);
export type ActiveCapacityServerFrame = z.infer<typeof ActiveCapacityServerFrameSchema>;
const agent = { version: z.literal(4), id: IdentitySchema, credential: z.string().min(32).max(2048), assignment: MachineAssignmentSchema };
export const ActiveCapacityAgentFrameSchema = z.union([
  z.object({ ...agent, kind: z.literal('capacity.activate-request'), policyDigest: sha }).strict(),
  z.object({ ...agent, kind: z.literal('capacity.native-ready'), ready: OriginalNativeCapacityReadySchema }).strict(),
  z.object({ ...agent, kind: z.literal('capacity.native-active'), active: OriginalNativeCapacityActiveSchema }).strict(),
  z.object({ ...agent, kind: z.literal('capacity.active-observed'), observation: ActiveCapacityObservationSchema }).strict(),
  z.object({
    ...agent, kind: z.literal('capacity.activation-refused'), activationId: IdentitySchema,
    code: z.literal('capacity_unavailable')
  }).strict(),
]);
export type ActiveCapacityAgentFrame = z.infer<typeof ActiveCapacityAgentFrameSchema>;

/** A bounded complete challenge buffer. It validates DATA only and grants no native/SQL authority. */
export class ActiveCapacityChallengePages {
  readonly #header: CapacityChallengeHeader;
  readonly #pages: CapacityChallengePage[] = [];
  #rows = 0;
  #bytes = 2;
  #ended = false;
  #broken = false;

  constructor(input: CapacityChallengeHeader) { this.#header = deepFreeze(CapacityChallengeHeaderSchema.parse(input)); }

  get header(): CapacityChallengeHeader { return this.#header; }

  add(input: CapacityChallengePage): void {
    if (this.#ended || this.#broken) throw unavailable();
    try {
      const page = CapacityChallengePageSchema.parse(input);
      if (page.activationId !== this.#header.activationId || page.heldSetRevision !== this.#header.heldSetRevision
        || page.ordinal !== this.#pages.length || page.ordinal >= this.#header.pageCount
        || page.ordinal + 1 < this.#header.pageCount && page.rows.length !== ACTIVE_CAPACITY_PAGE_ROWS) throw unavailable();
      let nextRows = this.#rows, nextBytes = this.#bytes;
      for (const row of page.rows) {
        const charge = Buffer.byteLength(JSON.stringify(row)) + (nextRows ? 1 : 0);
        if (nextRows + 1 > this.#header.rowCount || nextBytes + charge > this.#header.aggregateBytes
          || nextBytes + charge > ACTIVE_CAPACITY_MAX_BYTES) throw unavailable();
        nextBytes += charge;
        nextRows++;
      }
      this.#pages.push(deepFreeze(page));
      this.#bytes = nextBytes;
      this.#rows = nextRows;
    } catch (error) {
      this.#broken = true;
      throw error;
    }
  }

  finish(activationId: string, heldSetRevision: string): readonly ActiveCapacityHeldWriter[] {
    if (this.#ended || this.#broken) {
      throw unavailable();
    }
    this.#ended = true;
    if (activationId !== this.#header.activationId || heldSetRevision !== this.#header.heldSetRevision
      || this.#pages.length !== this.#header.pageCount || this.#rows !== this.#header.rowCount
      || this.#bytes !== this.#header.aggregateBytes) throw unavailable();
    const result = this.#pages.flatMap(page => page.rows);
    assertActiveCapacityHeldSet(this.#header.policy, result);
    if (activeCapacityHeldSetDigest(result) !== this.#header.heldSetSha256) throw unavailable();

    return deepFreeze(result);
  }
}

export function assertActiveCapacityHeldSet(policy: MachineCapacityPolicy, input: readonly ActiveCapacityHeldWriter[]): void {
  const parsed = MachineCapacityPolicySchema.parse(policy);
  if (input.length > ACTIVE_CAPACITY_MAX_ROWS) throw unavailable();
  let previous = '';
  const bindings = new Set<string>(), ensures = new Set<string>();
  for (const inputRow of input) {
    const row = ActiveCapacityHeldWriterSchema.parse(inputRow), binding = JSON.stringify(row.binding);
    if (row.reservationId <= previous || row.binding.computerId !== parsed.assignment.computerId
      || row.binding.userId !== parsed.assignment.userId || bindings.has(binding) || ensures.has(row.ensureOperationId)) throw unavailable();
    previous = row.reservationId;
    bindings.add(binding);
    ensures.add(row.ensureOperationId);
  }
}

export function activeCapacityHeldSetDigest(input: readonly ActiveCapacityHeldWriter[]): string {
  return domainDigest('gaia-machine-active-capacity-held-set/v1', input.map(row => ActiveCapacityHeldWriterSchema.parse(row)));
}

export function activeCapacityNativeBoundaryDigest(input: OriginalCapacityNativeBirth): string {
  return domainDigest('gaia-machine-original-native-capacity-boundary/v1', OriginalCapacityNativeBirthSchema.parse(input));
}

export function activeCapacityOperationDigest(input: unknown): string {
  try {
    if (!input || typeof input !== 'object' || !('kind' in input)) throw unavailable();
    const parsed = input.kind === 'workspace.ensure' ? ensure.omit({ requestDigest: true }).parse(input)
      : retirement.omit({ requestDigest: true }).parse(input);
    return domainDigest('gaia-machine-active-capacity-operation/v3', parsed);
  } catch { throw unavailable(); }
}

export function activeCapacityValueDigest(input: unknown): string { return domainDigest('gaia-machine-active-capacity-value/v1', input); }

export function encodeActiveCapacityServerFrame(value: ActiveCapacityServerFrame): string { return boundedFrame(ActiveCapacityServerFrameSchema.parse(value)); }

export function encodeActiveCapacityAgentFrame(value: ActiveCapacityAgentFrame): string { return boundedFrame(ActiveCapacityAgentFrameSchema.parse(value)); }

export function parseActiveCapacityServerFrame(value: string): ActiveCapacityServerFrame { return parseFrame(value, ActiveCapacityServerFrameSchema); }

export function parseActiveCapacityAgentFrame(value: string): ActiveCapacityAgentFrame { return parseFrame(value, ActiveCapacityAgentFrameSchema); }

export function originalNativeCapacityPolicyBytes(input: NativeCapacityStaticPolicy): Buffer {
  const bytes = Buffer.from(JSON.stringify(NativeCapacityStaticPolicySchema.parse(input)));
  if (bytes.length > NATIVE_CAPACITY_POLICY_MAX_BYTES) {
    throw unavailable();
  }
  return bytes;
}

export function parseOriginalNativeCapacityPolicyBytes(input: Uint8Array): NativeCapacityStaticPolicy {
  if (input.byteLength > NATIVE_CAPACITY_POLICY_MAX_BYTES) throw unavailable();
  try {
    const bytes = Buffer.from(input), parsed = NativeCapacityStaticPolicySchema.parse(JSON.parse(bytes.toString('utf8')) as unknown);
    if (!bytes.equals(originalNativeCapacityPolicyBytes(parsed))) {
      throw unavailable();
    }
    return parsed;
  } catch { throw unavailable(); }
}

export function assertActiveCapacityRetirement(operationInput: ActiveCapacityRetirementOperation, proofInput: OriginalNativeCapacityRetirement): void {
  const operation = ActiveCapacityRetirementOperationSchema.parse(operationInput), proof = OriginalNativeCapacityRetirementSchema.parse(proofInput);
  if (proof.operationId !== operation.id || proof.requestDigest !== operation.requestDigest
    || !same(proof.reference, operation.activation) || !same(proof.binding, operation.binding)
    || proof.fenceThroughGeneration !== operation.fenceThroughGeneration || !same(proof.targets, operation.retirements)) throw unavailable();
}

function retirementCoverage(value: {
  binding: WorkspaceBinding; fenceThroughGeneration: number;
  retirements: readonly { reservationId: string; ensureOperationId: string; workspaceGeneration: number; specDigest: string }[]
}, context: z.RefinementCtx): void {
  valid(value.binding.workspaceGeneration <= value.fenceThroughGeneration, context, 'Requested generation exceeds fence');
  const ids = new Set<string>(), ensures = new Set<string>();
  for (const target of value.retirements) {
    valid(target.workspaceGeneration <= value.fenceThroughGeneration && !ids.has(target.reservationId)
      && !ensures.has(target.ensureOperationId), context, 'Retirement coverage differs');
    ids.add(target.reservationId);
    ensures.add(target.ensureOperationId);
  }
}

function domainDigest(domain: string, value: unknown): string { return createHash('sha256').update(JSON.stringify([domain, value])).digest('hex'); }

function boundedFrame(value: unknown): string {
  const raw = JSON.stringify(value);
  if (Buffer.byteLength(raw) > MAX_MACHINE_FRAME_BYTES) {
    throw unavailable();
  }
  return raw;
}

function parseFrame<T>(raw: string, schema: z.ZodType<T>): T {
  if (Buffer.byteLength(raw) > MAX_MACHINE_FRAME_BYTES) throw unavailable();
  try {
    const value = schema.parse(JSON.parse(raw) as unknown);
    if (boundedFrame(value) !== raw) {
      throw unavailable();
    }
    return value;
  }
  catch { throw unavailable(); }
}

function valid(value: boolean, context: z.RefinementCtx, message: string): void { if (!value) context.addIssue({ code: 'custom', message }); }

function same(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }

function unsigned<T extends { requestDigest: string }>(input: T): Omit<T, 'requestDigest'> {
  const { requestDigest: _digest, ...value } = input;
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) {
      deepFreeze(item);
    }
    Object.freeze(value);
  }
  return value;
}

function unavailable(): Error { return new Error('Active machine capacity is unavailable'); }
type WorkspaceBinding = z.infer<typeof WorkspaceBindingSchema>;

const nativePhaseBase = { version: z.literal(1), profile: z.literal('gaia-original-native-capacity-phase-v1'), activationId: IdentitySchema };
export const NativeCapacityPhaseRecordSchema = z.discriminatedUnion('kind', [
  z.object({ ...nativePhaseBase, kind: z.literal('header'), header: CapacityChallengeHeaderSchema }).strict(),
  z.object({ ...nativePhaseBase, kind: z.literal('page'), page: CapacityChallengePageSchema }).strict(),
  z.object({
    ...nativePhaseBase, kind: z.literal('arm'), headerSha256: sha, pagesSha256: sha, heldSetSha256: sha,
    nativeBirth: OriginalCapacityNativeBirthSchema, completeWriterInventorySha256: sha, protectedSourceSha256: sha
  }).strict(),
  z.object({ ...nativePhaseBase, kind: z.literal('active'), armSha256: sha, commit: CommittedCapacityActivationSchema }).strict(),
  z.object({
    ...nativePhaseBase, kind: z.literal('sealed'), activeSha256: sha,
    reason: z.enum(['renewal', 'power', 'disconnected', 'stop']), physical: z.object({ connectionId: IdentitySchema, generation: GenerationSchema, credentialEpoch: GenerationSchema }).strict()
  }).strict(),
]).superRefine((value, context) => {
  if (value.kind === 'header') valid(value.activationId === value.header.activationId, context, 'Native header identity differs');
  if (value.kind === 'page') valid(value.activationId === value.page.activationId, context, 'Native page identity differs');
  if (value.kind === 'active') valid(value.activationId === value.commit.reference.activationId, context, 'Native active identity differs');
});
export type NativeCapacityPhaseRecord = z.infer<typeof NativeCapacityPhaseRecordSchema>;
export function nativeCapacityPhaseName(input: NativeCapacityPhaseRecord): string {
  const record = NativeCapacityPhaseRecordSchema.parse(input);
  return record.activationId + '.' + (record.kind === 'page' ? 'page-' + String(record.page.ordinal).padStart(3, '0') : record.kind) + '.json';
}

export function nativeCapacityPhaseBytes(input: NativeCapacityPhaseRecord): Buffer {
  const bytes = Buffer.from(JSON.stringify(NativeCapacityPhaseRecordSchema.parse(input)) + '\n');
  if (bytes.length > 65536) {
    throw unavailable();
  }
  return bytes;
}

export function parseNativeCapacityPhaseBytes(bytes: Uint8Array, name: string): NativeCapacityPhaseRecord {
  if (bytes.byteLength > 65536) throw unavailable();
  const raw = Buffer.from(bytes), record = NativeCapacityPhaseRecordSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)) as unknown);
  if (nativeCapacityPhaseName(record) !== name || !raw.equals(nativeCapacityPhaseBytes(record))) {
    throw unavailable();
  }
  return record;
}

/** Pure DATA derivation only; an actual owning writer must supply the positive durable arm-byte observation. */
export function nativeCapacityReadyData(headerInput: CapacityChallengeHeader, armInput: NativeCapacityPhaseRecord, originalArmSha256: string): OriginalNativeCapacityReady {
  const header = CapacityChallengeHeaderSchema.parse(headerInput), arm = NativeCapacityPhaseRecordSchema.parse(armInput);
  DigestSchema.parse(originalArmSha256);
  if (arm.kind !== 'arm' || arm.activationId !== header.activationId || arm.heldSetSha256 !== header.heldSetSha256) throw unavailable();
  return OriginalNativeCapacityReadySchema.parse({
    version: 1, profile: 'gaia-original-native-capacity-ready-v1', activationId: header.activationId, challenge: header.challenge,
    heldSetRevision: header.heldSetRevision, heldSetSha256: header.heldSetSha256, nativeBoundaryDigest: activeCapacityNativeBoundaryDigest(arm.nativeBirth),
    completeWriterInventorySha256: arm.completeWriterInventorySha256, protectedSourceSha256: arm.protectedSourceSha256,
    originalNativeBirth: arm.nativeBirth, originalDurableArmSha256: originalArmSha256
  });
}
