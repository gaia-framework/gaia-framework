import { MachineAssignmentSchema } from '../bindings.js';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
/* Exact retained source-FIRST declarations only. No historical cold-native grant/admission stack. */


export const COLD_MACHINE_FRAME_BYTES = 16384;

const identifier = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/);

const digest = z.string().regex(/^[a-f0-9]{64}$/);

const generation = z.number().int().positive().safe();

const etag = z.string().regex(/^"[^"\r\n]{1,254}"$/);

const date = z.string().datetime({ precision: 3 }).refine(value => new Date(value).toISOString() === value);

const signature = z.string().length(86).refine(value => {
  const bytes = Buffer.from(value, 'base64url');
  return bytes.length === 64 && bytes.toString('base64url') === value;
});

const publicKey = z.string().length(43).refine(value => {
  try {
    const bytes = Buffer.from(value, 'base64url');
    return bytes.length === 32 && bytes.toString('base64url') === value
      && createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: value }, format: 'jwk' }).asymmetricKeyType === 'ed25519';
  } catch { return false; }
});

const nativeDecimal = z.string().regex(/^(0|[1-9][0-9]*)$/).max(32);

function boundedCanonical(value: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(value), 'utf8');
  if (bytes.length === 0 || bytes.length > COLD_MACHINE_FRAME_BYTES) throw new Error('Cold machine transcript exceeds fixed bound');
  return bytes;
}

/** Shared HTTP shape only. Actual producer digest/factory/origin/env uniqueness, bounded own
 * JSON and original service/TLS/nonce/custody checks remain mandatory at the adapter. */
const coldConfigurationText = z.string().regex(/^[^\u0000]*$/);

const coldConfigurationNativeId = z.number().int().min(0).max(4294967295);

export const ColdSourceConfigurationRecordSchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-actual-normal-configuration-v1'),
  loadOrdinal: z.number().int().positive().safe(), factory: z.enum(['createConfig', 'createConfigService', 'loadConfigObjectFromFiles', 'createConfigFromFiles', 'createConfigServiceFromFiles']),
  origin: z.enum(['files', 'object']), process: z.object({
    pid: z.number().int().min(1).max(2147483647), ppid: z.number().int().min(0).max(2147483647),
    executable: coldConfigurationText, argv: z.array(coldConfigurationText).min(1), execArgv: z.array(coldConfigurationText),
    platform: z.string().regex(/^[a-z0-9-]{1,20}$/), nodeVersion: z.string().regex(/^v[0-9]+\.[0-9]+\.[0-9]+$/),
    credentials: z.discriminatedUnion('availability', [
      z.object({
        availability: z.literal('observed'), platform: z.literal('linux'), uid: coldConfigurationNativeId, euid: coldConfigurationNativeId,
        gid: coldConfigurationNativeId, egid: coldConfigurationNativeId, groups: z.array(coldConfigurationNativeId).max(4096)
      }).strict(),
      z.object({ availability: z.literal('unavailable'), platform: coldConfigurationText, uid: z.null(), euid: z.null(), gid: z.null(), egid: z.null(), groups: z.null() }).strict(),
    ])
  }).strict(), cwd: coldConfigurationText, environment: z.array(z.object({ name: z.string().min(1).regex(/^[^=\u0000]+$/), value: coldConfigurationText }).strict()),
  loadOptions: z.object({
    basePath: coldConfigurationText.optional(), envName: coldConfigurationText.optional(), argv: z.array(coldConfigurationText).optional(),
    strictFiles: z.boolean().optional(), safeErrors: z.boolean().optional(), strictPaths: z.boolean().optional(), strictGetters: z.boolean().optional(),
    immutable: z.boolean().optional(), cache: z.boolean().optional()
  }).strict(),
  originalObjectInput: z.union([z.null(), z.record(z.string(), z.unknown())]), validated: z.record(z.string(), z.unknown()), validatedSha256: digest,
}).strict().meta({ id: 'ColdSourceConfigurationRecord', description: 'Complete private original first-load record. Validated and original object trees are arbitrary JSON mappings under the actual producer256KiB/node/depth budget; they are not public credentials or authority. Runtime recomputes validated SHA, enforces factory/origin and recovery-owned mode, exact unique env/groups and independently authenticated original provenance.' });



/** Historical startup context DATA from the genuine FIRST process. Neither this
 * schema nor a signed upload creates current A, R, service or native authority. */
export const ColdSourceExecutionContextSchema = z.object({
  version: z.literal(1), profile: z.literal('gaia-qualified-original-backend-environment-context-v1'),
  backendRecordSha256: digest, unit: z.string().min(1).max(255).regex(/^[A-Za-z0-9_.@\\-]+\.service$/), bootId: identifier,
  invocationId: z.string().regex(/^[a-f0-9]{32}$/), controlGroup: z.string().min(1).max(4096).regex(/^\//),
  systemdExecTask: z.object({ pid: z.number().int().min(1).max(2147483647), startTimeTicks: nativeDecimal }).strict(),
  nodeTask: z.object({ pid: z.number().int().min(1).max(2147483647), startTimeTicks: nativeDecimal }).strict(),
  stdout: z.object({ kind: z.enum(['pipe', 'journal', 'other']), dev: nativeDecimal, ino: nativeDecimal }).strict(),
  stderr: z.object({ kind: z.enum(['pipe', 'journal', 'other']), dev: nativeDecimal, ino: nativeDecimal }).strict(),
  journal: z.object({ descriptor: z.enum(['stdout', 'stderr']), dev: nativeDecimal, ino: nativeDecimal }).strict().nullable(),
}).strict();

export type ColdSourceExecutionContext = z.infer<typeof ColdSourceExecutionContextSchema>;

export function coldSourceExecutionContextBytes(input: unknown): Buffer {
  const value = ColdSourceExecutionContextSchema.parse(input), bytes = Buffer.from(JSON.stringify(value) + '\n');
  if (bytes.length > 16384 || Buffer.byteLength(value.controlGroup) > 4096 || /[\x00-\x1f\x7f]/.test(value.controlGroup) || value.nodeTask.startTimeTicks === '0' || value.controlGroup.includes('\0') || value.controlGroup.includes('\\')
    || value.controlGroup.split('/').slice(1).some(part => !part || part === '.' || part === '..')
    || value.controlGroup.split('/').at(-1) !== value.unit
    || value.systemdExecTask.pid !== value.nodeTask.pid || value.systemdExecTask.startTimeTicks !== value.nodeTask.startTimeTicks)
    throw new Error('Original direct source execution context refused');
  if (value.journal !== null) {
    const stream = value.journal.descriptor === 'stderr' ? value.stderr : value.stdout;
    if (stream.kind !== 'journal' || stream.dev !== value.journal.dev || stream.ino !== value.journal.ino
      || value.stderr.kind === 'journal' && value.journal.descriptor !== 'stderr') throw new Error('Original journal association refused');
  }
  else if (value.stdout.kind === 'journal' || value.stderr.kind === 'journal') throw new Error('Original journal association missing');
  return bytes;
}

export const ColdSourceConfigurationChallengeRequestV2Schema = z.object({
  version: z.literal(2), enrollmentId: identifier, sourceVmId: identifier,
  requestNonce: digest, configurationRecordSha256: digest, executionContextSha256: digest
}).strict();

export const ColdSourceConfigurationUploadRequestV2Schema = z.object({
  version: z.literal(2), profile: z.literal('gaia-original-source-configuration-upload-v2'),
  enrollmentId: identifier, nonce: digest, record: ColdSourceConfigurationRecordSchema, executionContext: ColdSourceExecutionContextSchema
}).strict();

export function coldSourceConfigurationUploadV2Bytes(input: unknown): Buffer {
  const value = ColdSourceConfigurationUploadRequestV2Schema.parse(input), context = coldSourceExecutionContextBytes(value.executionContext),
    originalRecord = input !== null && typeof input === 'object' ? Reflect.get(input, 'record') : undefined;
  // Shared shape validation must not rewrite arbitrary genuine FIRST tree keys.
  // The actual producer loan and A maintained record parser remain separate checks.
  try {
    if (value.executionContext.backendRecordSha256 !== createHash('sha256').update(JSON.stringify(originalRecord) + '\n').digest('hex'))
      throw new Error('Original source context/FIRST association refused');
    const bytes = Buffer.from(JSON.stringify({ ...value, record: originalRecord }) + '\n');
    if (bytes.length > 262144) {
      throw new Error('Complete source upload exceeds unchanged body cap');
    }
    return bytes;
  } finally { context.fill(0); }
}

export const ColdSourceConfigurationChallengeV2Schema = z.object({
  version: z.literal(2), deploymentId: identifier, enrollmentId: identifier, sourceVmId: identifier,
  profile: z.literal('gaia-source-configuration-challenge-v2'), requestNonce: digest, uploadNonce: digest, configurationRecordSha256: digest,
  executionContextSha256: digest, issuedAt: date, expiresAt: date
}).strict();

export const ColdSourceConfigurationActiveV2Schema = z.object({
  version: z.literal(2), deploymentId: identifier, enrollmentId: identifier, sourceVmId: identifier,
  profile: z.literal('gaia-source-configuration-active-v2'), uploadNonce: digest, configurationRecordSha256: digest, executionContextSha256: digest,
  validatedSha256: digest, sourceRuntimeInputSha256: digest, enrollmentSha256: digest, authorityRevision: generation, authorityEtag: etag, issuedAt: date, expiresAt: date
}).strict();

export const ColdConfigurationIssuerPayloadV2Schema = z.discriminatedUnion('profile', [ColdSourceConfigurationChallengeV2Schema, ColdSourceConfigurationActiveV2Schema]);

export type ColdConfigurationIssuerPayloadV2 = z.infer<typeof ColdConfigurationIssuerPayloadV2Schema>;

export const ColdSignedConfigurationIssuerMessageV2Schema = z.object({ payload: ColdConfigurationIssuerPayloadV2Schema, signature }).strict();

export function coldConfigurationIssuerV2Bytes(input: unknown): Buffer {
  return Buffer.concat([Buffer.from('GAIA-COLD-CONFIGURATION-ISSUER-2\0'), boundedCanonical(ColdConfigurationIssuerPayloadV2Schema.parse(input))]);
}

export function verifyColdConfigurationIssuerMessageV2(raw: Uint8Array, issuerPublicKey: string): ColdConfigurationIssuerPayloadV2 {
  if (!raw.byteLength || raw.byteLength > COLD_MACHINE_FRAME_BYTES) throw new Error('Cold configuration issuer V2 exceeds fixed bound');
  const signed = ColdSignedConfigurationIssuerMessageV2Schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
  if (!Buffer.from(JSON.stringify(signed) + '\n').equals(Buffer.from(raw))) throw new Error('Noncanonical cold configuration issuer V2');
  const issuer = publicKey.parse(issuerPublicKey);
  if (!verify(null, coldConfigurationIssuerV2Bytes(signed.payload), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: issuer }, format: 'jwk' }), Buffer.from(signed.signature, 'base64url'))) {
    throw new Error('Independent configuration issuer V2 signature differs');
  }

  return signed.payload;
}

/* Exact existing strict V2 source-FIRST admin DATA codecs. */

const userIdentity = MachineAssignmentSchema.shape.userId;


/** Public wire references are DATA only; private listener/Host custody must join actual held objects. */
const coldEnrollmentRecordReference = z.object({
  path: z.string().min(1).max(4096).refine(value =>
    value.startsWith('/') && !value.includes('\\') && !value.includes('\0') && !value.endsWith('/')
    && value.split('/').slice(1).every(part => part !== '' && part !== '.' && part !== '..')), sha256: digest
}).strict();

export const ColdSourceRuntimeQualificationReferenceSchema = z.object({
  reference: coldEnrollmentRecordReference,
  bytes: z.number().int().positive().safe().max(1024 * 1024), original: z.object({
    dev: nativeDecimal, ino: nativeDecimal,
    ctimeNs: nativeDecimal, mtimeNs: nativeDecimal, uid: z.literal(0), gid: z.literal(0), mode: z.literal(0o400), nlink: z.literal(1)
  }).strict()
}).strict();

export const ColdSourceRuntimeEnrollmentRequestSchema = z.object({
  version: z.literal(2),
  profile: z.literal('gaia-source-runtime-enrollment-request-v2'), administrationId: identifier, bootstrapAttemptId: identifier,
  uploadNonce: digest, configurationRecordSha256: digest, uploadReceipt: coldEnrollmentRecordReference,
  uploadRequestBodySha256: digest, staticEnrollmentSha256: digest,
  qualificationTemplate: ColdSourceRuntimeQualificationReferenceSchema,
  sourcePrincipal: z.object({
    machineId: identifier, computerId: identifier, userId: userIdentity,
    publicKeySha256: digest, assignmentGeneration: generation
  }).strict(), action: z.literal('initial-source-enrollment-v1')
}).strict();

export type ColdSourceRuntimeEnrollmentRequest = z.infer<typeof ColdSourceRuntimeEnrollmentRequestSchema>;

export function coldSourceRuntimeEnrollmentRequestBytes(input: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(ColdSourceRuntimeEnrollmentRequestSchema.parse(input)) + '\n');
  if (bytes.length > COLD_MACHINE_FRAME_BYTES) throw new Error('Source runtime enrollment request exceeds metadata bound');
  return bytes;
}

export function parseColdSourceRuntimeEnrollmentRequest(raw: Uint8Array): ColdSourceRuntimeEnrollmentRequest {
  if (raw.byteLength === 0 || raw.byteLength > COLD_MACHINE_FRAME_BYTES) throw new Error('Source runtime enrollment request exceeds metadata bound');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw), parsed = ColdSourceRuntimeEnrollmentRequestSchema.parse(JSON.parse(text));
  if (!coldSourceRuntimeEnrollmentRequestBytes(parsed).equals(Buffer.from(raw))) throw new Error('Noncanonical source runtime enrollment request');
  return parsed; // Admin TLS/key-domain/one-use/current authority checks are separate mandatory steps.
}

export const ColdSourceRuntimeEnrollmentResponseSchema = z.object({
  version: z.literal(2), status: z.literal('source-enrolled'), administrationId: identifier,
  bootstrapAttemptId: identifier, configurationRecordSha256: digest, enrollmentSha256: digest, sourceRuntimeInputSha256: digest,
  authorityRevision: z.literal(1), authorityEtag: etag
}).strict().meta({ id: 'ColdSourceRuntimeEnrollmentResponse' });
export const ColdSourceActiveMachinePrincipalSchema = z.object({ computerId: identifier, userId: userIdentity, machinePublicKeySha256: digest, assignmentGeneration: generation, currentPrincipalRevision: generation, state: z.literal('source-active'), binding: z.null(), admission: z.null() }).strict();
export function coldSourceRuntimeEnrollmentResponseBytes(input: unknown): Buffer {
  const bytes = Buffer.from(JSON.stringify(ColdSourceRuntimeEnrollmentResponseSchema.parse(input)) + '\n');
  if (bytes.length > COLD_MACHINE_FRAME_BYTES) {
    throw new Error('Source enrollment response exceeds metadata bound');
  }
  return bytes;
}
