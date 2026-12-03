import { createHash } from 'node:crypto';
import { z } from 'zod';
import { DigestSchema, IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';
import {
  assertColdCurrentNativeCompletion, ColdCurrentNativePlanSchema, ColdCurrentNativePendingOriginSchema,
  coldCurrentNativeDigest, type ColdCurrentNativePlan, type ColdCurrentNativeAuthorityReadback,
  type ColdCurrentNativeSignedCompletion, type ColdCurrentNativePendingOrigin
} from './coldCurrentNativeRecovery.js';

const sha = DigestSchema;
export const COLD_CURRENT_NATIVE_READBACK_BYTES = 524288;
const phase = { version: z.literal(1), profile: z.literal('gaia-cold-current-native-prefix-v1'), operationId: IdentitySchema, planSha256: sha };
/** Prefixes are retained factual records, not permission to replay effects. */
export const ColdCurrentNativePrefixSchema = z.discriminatedUnion('phase', [
  z.object({ ...phase, phase: z.literal('intent') }).strict(),
  z.object({ ...phase, phase: z.literal('transformed'), targetReadbackSha256: sha }).strict(),
  z.object({ ...phase, phase: z.literal('accepted'), targetReadbackSha256: sha, completionSha256: sha }).strict(),
  z.object({ ...phase, phase: z.literal('published-pending'), targetReadbackSha256: sha, completionSha256: sha }).strict(),
]);
export type ColdCurrentNativePrefix = z.infer<typeof ColdCurrentNativePrefixSchema>;
export const ColdCurrentNativeReadbackSchema = z.object({
  unchangedSql: z.object({ entries: z.number().int().nonnegative().max(1000000), sha256: sha }).strict(),
  unchangedFilesystem: z.object({ entries: z.number().int().nonnegative().max(1000000), sha256: sha }).strict(),
  sql: z.array(z.object({
    relation: z.string().min(1).max(128).regex(/^[a-z_]+$/),
    key: z.string().min(1).max(256).regex(/^[A-Za-z0-9_.:@/-]+$/), sha256: sha.nullable()
  }).strict()).max(1024),
  files: z.array(z.object({
    filesystemUuid: IdentitySchema, path: z.string().min(2).max(2048), sha256: sha.nullable(),
    bytes: z.number().int().nonnegative().safe().nullable(), uid: z.number().int().nonnegative().safe().nullable(), gid: z.number().int().nonnegative().safe().nullable(), mode: z.number().int().min(0).max(0o7777).nullable()
  }).strict()).max(1024),
  targetAuthority: z.object({
    assignment: MachineAssignmentSchema, bootId: IdentitySchema, publicKeySha256: sha,
    registrationId: IdentitySchema, policySha256: sha, preparationSha256: sha, softwareSha256: sha, dataSha256: sha,
    liveSourceCredentials: z.literal(0), openSourceConnections: z.literal(0), dispatchableSourceHeads: z.literal(0),
    heldSourceWriters: z.literal(0), policyPhase: z.literal('pending-unreconciled'), admissionGranted: z.literal(false)
  }).strict().nullable(),
}).strict().refine(value => Buffer.byteLength(JSON.stringify(value) + '\n') <= COLD_CURRENT_NATIVE_READBACK_BYTES,
  'Complete factual current-native readback exceeds fixed byte cap');
export type ColdCurrentNativeReadback = z.infer<typeof ColdCurrentNativeReadbackSchema>;
export type Immutable<T> = T extends readonly (infer V)[] ? readonly Immutable<V>[] : T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T;
export type ColdCurrentNativeAssessment = Immutable<{
  action: 'write-intent' | 'continue-original-map' | 'record-transformed'
  | 'publish-pending' | 'readback-only'; planSha256: string; targetReadbackSha256: string | null;
  origin: ColdCurrentNativePendingOrigin | null
}>;

/** Pure comparison only. The eventual owning readers must produce complete maps
 * from protected SQL/FD observations. Nothing here opens a file, starts a service,
 * emits a frame, runs SQL, updates authority, or turns DTOs into a capability. */
export function assessColdCurrentNativeTransformation(input: ColdCurrentNativePlan, inputPrefix: ColdCurrentNativePrefix | null,
  inputObserved: ColdCurrentNativeReadback, accepted?: { signed: ColdCurrentNativeSignedCompletion; currentA: ColdCurrentNativeAuthorityReadback }): ColdCurrentNativeAssessment {
  const p = ColdCurrentNativePlanSchema.parse(input), prefix = inputPrefix === null ? null : ColdCurrentNativePrefixSchema.parse(inputPrefix),
    observed = ColdCurrentNativeReadbackSchema.parse(inputObserved), planSha256 = coldCurrentNativeDigest(p);
  if (prefix && (prefix.operationId !== p.operationId || prefix.planSha256 !== planSha256)) refuse();
  if (JSON.stringify(observed.unchangedSql) !== JSON.stringify(p.transformation.unchangedSql)
    || JSON.stringify(observed.unchangedFilesystem) !== JSON.stringify(p.transformation.unchangedFilesystem)) refuse();
  for (const keys of [observed.sql.map(row => row.relation + '/' + row.key), observed.files.map(row => row.filesystemUuid + row.path)])
    if (keys.some((key, i) => i > 0 && Buffer.compare(Buffer.from(keys[i - 1]), Buffer.from(key)) >= 0)) refuse();
  let old = 0, target = 0;
  const sql = new Map(observed.sql.map(row => [row.relation + '/' + row.key, row.sha256]));
  if (sql.size !== observed.sql.length) refuse();
  const expectedSql = new Set<string>();
  for (const row of p.transformation.sql) {
    const targetKey = row.relation + '/' + row.targetKey, sourceKey = row.sourceKey === null ? null : row.relation + '/' + row.sourceKey;
    expectedSql.add(targetKey);
    if (sourceKey) expectedSql.add(sourceKey);
    if (!sql.has(targetKey) || sourceKey !== null && !sql.has(sourceKey)) refuse();
    const actual = sql.get(targetKey), prior = sourceKey === null ? null : sql.get(sourceKey);
    const retainedSource = sourceKey !== null && p.transformation.sql.find(other => other !== row
      && other.relation + '/' + other.targetKey === sourceKey);
    if (actual === row.targetRowSha256 && (sourceKey === null || sourceKey === targetKey
      || prior === (retainedSource ? retainedSource.targetRowSha256 : null))) {
      if (!['preserve', 'credential-retired', 'connection-closed', 'head-sealed', 'writer-retired'].includes(row.disposition)) target++;
    } else if ((sourceKey === targetKey ? actual === row.sourceRowSha256 : actual === null && (sourceKey === null || prior === row.sourceRowSha256))) {
      if (!['preserve', 'credential-retired', 'connection-closed', 'head-sealed', 'writer-retired'].includes(row.disposition)) old++;
    } else refuse();
  }
  if (sql.size !== expectedSql.size || [...sql.keys()].some(key => !expectedSql.has(key)) || old > 0 && target > 0) refuse(); // SQL transaction is atomic.
  const files = new Map(observed.files.map(row => [row.filesystemUuid + row.path, row]));
  if (files.size !== observed.files.length) refuse();
  const expectedFiles = new Set<string>();
  let originPresent = false, activeWrites = target > 0;
  const matches = (actual: ColdCurrentNativeReadback['files'][number] | undefined, expected: ColdCurrentNativePlan['transformation']['files'][number]['target'] | null): boolean =>
    actual !== undefined && (expected === null || expected.sha256 === null
      ? actual.sha256 === null && actual.bytes === null && actual.uid === null && actual.gid === null && actual.mode === null
      : actual.sha256 === expected.sha256 && actual.bytes === expected.bytes && actual.uid === expected.uid && actual.gid === expected.gid && actual.mode === expected.mode);
  for (const row of p.transformation.files) {
    const targetKey = row.target.filesystemUuid + row.target.path, sourceKey = row.source === null ? null : row.source.filesystemUuid + row.source.path;
    expectedFiles.add(targetKey);
    if (sourceKey) expectedFiles.add(sourceKey);
    if (!files.has(targetKey) || sourceKey !== null && !files.has(sourceKey)) refuse();
    const actual = files.get(targetKey), prior = sourceKey === null ? undefined : files.get(sourceKey), replacedSource = sourceKey === null ? undefined :
      p.transformation.files.find(other => other !== row && other.target.filesystemUuid + other.target.path === sourceKey);
    if (row.action === 'absent-until-accepted') {
      if (!matches(actual, null)) {
        const archived = p.transformation.files.find(other => other.action === 'archive' && other.source !== null && other.source.filesystemUuid + other.source.path === targetKey);
        if (!archived || !matches(actual, archived.source)) {
          refuse();
        }
        old++;
      }
      continue;
    }
    // An inactive archive is complete when the same exact live location is intentionally preserved.
    const preservedSource = replacedSource?.action === 'preserve' && row.source !== null
      && replacedSource.target.filesystemUuid === row.source.filesystemUuid && replacedSource.target.path === row.source.path
      && matches(prior, replacedSource.target);
    if (row.action === 'archive' && matches(actual, row.target) && matches(prior, row.source) && !preservedSource) {
      old++;
      continue;
    }
    if (matches(actual, row.target) && (sourceKey === null || sourceKey === targetKey || matches(prior, replacedSource?.target ?? null))) {
      if (row.action !== 'preserve') {
        target++;
        if (row.role === 'offline-origin') originPresent = true; else if (row.action !== 'archive') activeWrites = true;
      }
    } else if ((sourceKey === targetKey ? matches(actual, row.source) : matches(actual, null) && (sourceKey === null || matches(prior, row.source)))) {
      if (row.action !== 'preserve') old++;
    } else refuse();
  }
  if (files.size !== expectedFiles.size || [...files.keys()].some(key => !expectedFiles.has(key)) || activeWrites && !originPresent) refuse();
  if (prefix === null) {
    if (target || observed.targetAuthority !== null || accepted) refuse();
    return result({ action: 'write-intent', planSha256, targetReadbackSha256: null, origin: null });
  }
  if (old) {
    if (prefix.phase !== 'intent' || accepted || observed.targetAuthority !== null) refuse();
    return result({ action: 'continue-original-map', planSha256, targetReadbackSha256: null, origin: null });
  }
  const authority = observed.targetAuthority;
  if (!authority || JSON.stringify(authority.assignment) !== JSON.stringify(p.target.assignment)
    || authority.bootId !== p.target.bootId
    || authority.publicKeySha256 !== createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex')
    || authority.registrationId !== p.target.registrationId || authority.policySha256 !== machineCapacityPolicyDigest(p.target.policy)
    || authority.preparationSha256 !== p.target.native.preparationSha256
    || authority.softwareSha256 !== coldCurrentNativeDigest(p.target.software) || authority.dataSha256 !== coldCurrentNativeDigest(p.target.data)) refuse();
  const targetReadbackSha256 = coldCurrentNativeDigest(observed);
  if (prefix.phase !== 'intent' && prefix.targetReadbackSha256 !== targetReadbackSha256) refuse();
  if (prefix.phase === 'intent' || prefix.phase === 'transformed' && !accepted)
    return result({ action: 'record-transformed', planSha256, targetReadbackSha256, origin: null });
  if (!accepted) refuse();
  assertColdCurrentNativeCompletion(p, accepted.signed, accepted.currentA, targetReadbackSha256);
  const completionSha256 = coldCurrentNativeDigest(accepted.signed);
  if ('completionSha256' in prefix && prefix.completionSha256 !== completionSha256) refuse();
  const origin = ColdCurrentNativePendingOriginSchema.parse({
    version: 1, purpose: 'cold-current-native',
    operationId: p.operationId, completionSha256, registrationId: p.target.registrationId,
    policySha256: machineCapacityPolicyDigest(p.target.policy), phase: 'pending-unreconciled'
  });

  return result({ action: prefix.phase === 'published-pending' ? 'readback-only' : 'publish-pending', planSha256, targetReadbackSha256, origin });
}

function result(value: {
  action: ColdCurrentNativeAssessment['action']; planSha256: string;
  targetReadbackSha256: string | null; origin: ColdCurrentNativePendingOrigin | null
}): ColdCurrentNativeAssessment { return freeze(value); }

function freeze<T>(value: T): Immutable<T> {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value as Immutable<T>;
}

function refuse(): never { throw new Error('Original current-native cold transformation prefix/readback differs'); }
