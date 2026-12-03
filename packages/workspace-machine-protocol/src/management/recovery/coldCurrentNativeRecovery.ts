import { compareOrdinalStrings } from '../../ordinal.js';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { z } from 'zod';
import { DigestSchema, GenerationSchema, IdentitySchema, MachineAssignmentSchema } from '../bindings.js';
import { MachineCapacityPolicySchema } from '../capacity/capacity.js';
import { machineCapacityPolicyDigest } from '../session/signing.js';
import { NativeCapacityStaticPolicySchema, originalNativeCapacityPolicyBytes } from '../capacity/activeCapacity.js';

/** Separate from historical coldRecovery variants. DATA until a genuine current A
 * signs the completion and its independent current catalog is read back. */
export const COLD_CURRENT_NATIVE_PLAN_BYTES = 262144;
export const COLD_CURRENT_NATIVE_COMPLETION_BYTES = 16384;
const id = IdentitySchema, sha = DigestSchema, generation = GenerationSchema;
const utc = z.string().datetime({ precision: 3 }).refine(value => new Date(value).toISOString() === value);
const count = z.number().int().min(0).max(1000000);
const etag = z.string().regex(/^"[^"\r\n]{1,254}"$/);
const publicKey = z.string().length(43).refine(value => {
  const raw = Buffer.from(value, 'base64url');
  return raw.length === 32 && raw.toString('base64url') === value;
});
const signature = z.string().length(86).refine(value => {
  const raw = Buffer.from(value, 'base64url');
  return raw.length === 64 && raw.toString('base64url') === value;
});
const path = z.string().min(2).max(2048).refine(value => value.startsWith('/') && !value.endsWith('/')
  && !value.includes('\\') && !value.includes('//') && !/[\u0000-\u001f\u007f]/.test(value) // eslint-disable-line no-control-regex -- Canonical protected paths reject controls.
  && !value.split('/').some(part => part === '.' || part === '..'));
const key = z.string().min(1).max(256).regex(/^[A-Za-z0-9_.:@/-]+$/);
const catalog = z.object({ revision: generation, etag, entrySha256: sha }).strict();
const root = z.object({ entries: count, sha256: sha }).strict();
const software = z.object({
  releaseId: id, manifestSha256: sha, descriptorSha256: sha, signatureSha256: sha,
  signingPublicKeySha256: sha, selectionSha256: sha, bootstrapStateSha256: sha,
  bootstrapManifestSha256: sha, installationReceiptSha256: sha, bootstrapReceiptSha256: sha
}).strict();
const data = z.object({ filesystemUuid: id, mountpoint: path, preservedRootSha256: sha }).strict();
const native = z.object({
  policy: NativeCapacityStaticPolicySchema, policySha256: sha, preparationEnteredSha256: sha, preparationSha256: sha, serviceSha256: sha,
  qualifiedPlatformSha256: sha, supervisorImageSha256: sha, workloadImageSha256: sha
}).strict();
const source = z.object({
  assignment: MachineAssignmentSchema, bootId: id, publicKeySha256: sha, credentialEpoch: generation,
  computerRevision: generation, policy: MachineCapacityPolicySchema, registrationId: id,
  registrationRowSha256: sha, identityStateSha256: sha, assignmentStateSha256: sha, configurationSha256: sha, software, native, data
}).strict();
/** SAME approved source subset used before SQL inspection. Revision/registration
 * and preserved filesystem roots are actual Q results, never prospective inputs. */
export const ColdCurrentNativeCaptureSourceSchema = source.omit({ computerRevision: true, registrationId: true, registrationRowSha256: true, data: true })
  .extend({ data: data.omit({ preservedRootSha256: true }) }).strict();
export type ColdCurrentNativeCaptureSource = z.infer<typeof ColdCurrentNativeCaptureSourceSchema>;

const target = z.object({
  recipientId: id, hostUuid: id, vmIds: z.array(id).min(1).max(9),
  bootId: id, principalPurpose: z.literal('recipient-backend'), principalCertificateSha256: sha, keyPossessionProofSha256: sha, enrollmentRequestSha256: sha,
  cleanRecipientQualificationSha256: sha, importEvidenceSha256: sha, publicKey: publicKey, credentialEpoch: generation,
  assignment: MachineAssignmentSchema, computerRevision: generation, policy: MachineCapacityPolicySchema,
  registrationId: id, identityStateSha256: sha, assignmentStateSha256: sha, configurationSha256: sha, software, native, data
}).strict();
const component = z.object({
  role: z.enum(['machine-data', 'application-db', 'redis', 'backend-configuration', 'blobs']),
  bytes: z.number().int().positive().safe(), sha256: sha
}).strict();
const backup = z.object({
  backupId: id, capturedAt: utc, consistentCutSha256: sha,
  encryptedArtifactSha256: sha, authenticatedManifestSha256: sha, components: z.array(component).length(5),
  sqlCatalog: root, filesystemCatalog: root, writers: root, effects: root, history: root,
  credentialRows: root, connectionRows: root, connectionHeadRows: root, heldWriterRows: root, authorityFiles: root
}).strict();
const retirement = z.object({
  retirementId: id, completedAt: utc, backupCutSha256: sha,
  finalCutSha256: sha, writers: root, effects: root, history: root,
  sourcePhysicalRetirementSha256: sha, originalOwnersClosedSha256: sha,
  acceptedRetirementCatalog: catalog
}).strict();

/** Complete, closed, ordered object map. It contains public identities and hashes,
 * never SQL text, credentials, source payload bytes or an instruction to execute. */
const sqlMap = z.object({
  relation: z.enum(['workspace_computers', 'workspace_execution_machines',
    'workspace_machine_capacity_policies', 'workspace_machine_capacity_registrations',
    'workspace_machine_credentials', 'workspace_machine_connections', 'workspace_machine_connection_heads',
    'workspace_machine_capacity_reservations', 'workspace_machine_operations', 'workspace_machine_routed_invocations']),
  sourceKey: key.nullable(), targetKey: key, sourceRowSha256: sha.nullable(), targetRowSha256: sha,
  disposition: z.enum(['preserve', 'computer-stopped', 'machine-new-key', 'policy-pending',
    'registration-pending', 'credential-retired', 'connection-closed', 'head-sealed', 'writer-retired'])
}).strict();
export const COLD_CURRENT_NATIVE_FILE_ROLES = [
  'agent-identity', 'agent-assignment', 'agent-configuration', 'native-policy', 'native-preparation-entered', 'native-preparation-result', 'agent-service',
  'offline-origin', 'accepted-origin', 'pending-policy', 'data-association', 'source-operation-history', 'source-capacity-history', 'workspace-owner', 'workspace-history',
  'software-selection', 'signed-descriptor', 'signed-signature', 'signed-manifest', 'installed-receipt', 'bootstrap-state', 'bootstrap-manifest', 'bootstrap-receipt',
  'backend-configuration', 'backend-execution', 'backend-authority', 'backend-unit', 'backend-software', 'backend-first-receipt',
  'engine-operational', 'postgres-configuration', 'redis-payload', 'blob-payload',
] as const;
const fileMetadata = { filesystemUuid: id, path, bytes: z.number().int().nonnegative().safe(), uid: z.number().int().nonnegative().safe(), gid: z.number().int().nonnegative().safe(), mode: z.number().int().min(0).max(0o7777) };
const fileLocation = z.object({ ...fileMetadata, sha256: sha }).strict();
const targetFileLocation = z.object({ ...fileMetadata, sha256: sha.nullable() }).strict();
const fileMap = z.object({
  role: z.enum(COLD_CURRENT_NATIVE_FILE_ROLES), action: z.enum(['preserve', 'replace', 'create', 'archive', 'absent-until-accepted']),
  phase: z.enum(['offline-origin-first', 'offline-transform', 'after-acceptance']), source: fileLocation.nullable(), target: targetFileLocation
}).strict();
const backendBindings = z.object({
  configurationSha256: sha, executionSha256: sha, authorityInstallationSha256: sha, validatedConfigurationSha256: sha,
  environmentSha256: sha, unitSha256: sha, softwareSha256: sha, tlsCertificateSha256: sha, tlsPrivateKeyMaterialSha256: sha, blobCredentialMaterialSha256: sha
}).strict();
const deployment = z.object({
  wholeTransformArtifact: z.object({ bytes: z.number().int().positive().safe().max(64 * 1024 * 1024), sha256: sha }).strict(),
  originalFileTreesSha256: sha, filesystemPartitionPolicySha256: sha, sourceBaselineSha256: sha, sourceProjectionSha256: sha,
  normalConfigurationRecipeSha256: sha, environmentRecipeSha256: sha, enginePreparationSha256: sha, associationReceiptSha256: sha,
  sourceBackend: backendBindings, targetBackend: backendBindings,
  backendFields: z.array(z.object({ path: z.enum(['objectStorage.azure.accountName', 'objectStorage.azure.accountKey', 'objectStorage.azure.recoveryOwned.role', 'objectStorage.azure.recoveryOwned.generation', 'objectStorage.azure.recoveryOwned.readOrigin', 'objectStorage.azure.recoveryOwned.tlsCertificate', 'objectStorage.azure.recoveryOwned.tlsPrivateKey']), sourceValueSha256: sha, targetValueSha256: sha }).strict()).length(7),
  unchangedBackendFieldsSha256: sha,
  embeddedMaterials: z.array(z.object({
    purpose: z.enum(['recipient-tls-certificate', 'recipient-tls-private-key', 'normal-blob-credential']),
    carrierRole: z.enum(['backend-configuration', 'backend-authority']), jsonPath: key, sha256: sha
  }).strict()).length(5),
  sourceAuthorityRoles: z.array(z.enum(COLD_CURRENT_NATIVE_FILE_ROLES)).min(1).max(32),
  originalAuthorityBlobRawSha256: sha,
}).strict();
const authority = z.object({
  deploymentId: id, enrollmentId: id, enrollmentSha256: sha,
  sourceRuntimeEnrollmentSha256: sha, issuerPublicKeySha256: sha, priorCatalog: catalog
}).strict();

export function coldCurrentNativeDigest(value: object): string {
  return createHash('sha256').update(JSON.stringify(value) + '\n').digest('hex');
}

function same(a: unknown, b: unknown): boolean { return JSON.stringify(a) === JSON.stringify(b); }

function issue(context: z.RefinementCtx, condition: boolean, message: string): void {
  if (!condition) context.addIssue({ code: 'custom', message });
}

function ordered(values: string[]): boolean {
  return values.every((value, i) => i === 0 || Buffer.compare(Buffer.from(values[i - 1]), Buffer.from(value)) < 0);
}
export const ColdCurrentNativePlanSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-cold-current-native-transformation-v1'), operationId: id,
  authority, source, target, backup, retirement, deployment,
  transformation: z.object({
    sourceSqlCatalogSha256: sha, targetSqlCatalogSha256: sha,
    sourceFilesystemCatalogSha256: sha, targetFilesystemCatalogSha256: sha,
    unchangedSql: root, unchangedFilesystem: root,
    sql: z.array(sqlMap).min(1).max(512), files: z.array(fileMap).min(1).max(512),
    sourceCredentialRows: count, sourceConnectionRows: count, sourceConnectionHeadRows: count,
    sourceHeldWriterRows: count, sourceAuthorityFiles: count, retainedHistorySha256: sha
  }).strict(),
}).strict().superRefine((p, context) => {
  const s = p.source, t = p.target, m = p.transformation;
  issue(context, same(s.assignment, s.policy.assignment) && s.registrationId === s.policy.id, 'Source policy/registration assignment differs');
  issue(context, t.assignment.userId === s.assignment.userId && t.assignment.computerId === s.assignment.computerId
    && t.assignment.machineId === s.assignment.machineId && t.assignment.assignmentGeneration === s.assignment.assignmentGeneration + 1
    && t.credentialEpoch === s.credentialEpoch + 1 && t.computerRevision === s.computerRevision + 1,
    'Recipient must be the exact next assignment, key epoch and Computer revision');
  issue(context, createHash('sha256').update(t.publicKey, 'utf8').digest('hex') !== s.publicKeySha256,
    'Recipient key must differ from the archived source key');
  issue(context, t.policy.id === p.operationId && t.registrationId === p.operationId && t.policy.revision === 1
    && same(t.policy.assignment, t.assignment) && same(t.policy.total, s.policy.total)
    && same(t.policy.placement, s.policy.placement) && t.policy.approvedSpecDigest === s.policy.approvedSpecDigest
    && t.policy.configDigest !== s.policy.configDigest && t.policy.id !== s.policy.id,
    'Current target requires a fresh revision-1 pending identity and unchanged approved capacity/profile');
  issue(context, new Set(t.vmIds).size === t.vmIds.length && ordered(t.vmIds), 'Recipient VM inventory must be unique and ordered');
  issue(context, t.bootId !== s.bootId, 'Restored recipient cannot adopt the archived source boot');
  issue(context, s.native.qualifiedPlatformSha256 === t.native.qualifiedPlatformSha256
    && s.native.supervisorImageSha256 === t.native.supervisorImageSha256
    && s.native.workloadImageSha256 === t.native.workloadImageSha256,
    'Cold transformation cannot invent platform/image qualification');
  issue(context, same(s.software, t.software), 'This cold variant preserves the complete genuine software/bootstrap/selection/receipt tuple');
  for (const owner of [s, t]) issue(context, owner.native.policySha256 === createHash('sha256').update(originalNativeCapacityPolicyBytes(owner.native.policy)).digest('hex')
    && same(owner.policy.total, owner.native.policy.total)
    && owner.native.policy.build.agentReleaseSha256 === owner.software.manifestSha256
    && owner.native.policy.build.independentlyQualifiedNativeProfileSha256 === owner.native.qualifiedPlatformSha256,
    'Exact native policy, software and genuine qualification joins differ');
  issue(context, same(t.native.policy, s.native.policy),
    'Cold restore must preserve the authenticated native installation identity and unchanged signed tree locations');
  issue(context, p.backup.components.map(row => row.role).join(',') === 'machine-data,application-db,redis,backend-configuration,blobs',
    'Exactly the five original capture components in fixed role order are required');
  issue(context, p.retirement.backupCutSha256 === p.backup.consistentCutSha256
    && p.retirement.finalCutSha256 !== p.backup.consistentCutSha256
    && Date.parse(p.retirement.completedAt) >= Date.parse(p.backup.capturedAt),
    'Backup consistency and later final all-writer retirement are distinct boundaries');
  issue(context, m.sourceSqlCatalogSha256 === p.backup.sqlCatalog.sha256
    && m.sourceFilesystemCatalogSha256 === p.backup.filesystemCatalog.sha256
    && m.retainedHistorySha256 === p.retirement.history.sha256, 'Transformation must join original capture and final history');
  issue(context, ordered(m.sql.map(row => row.relation + '/' + row.targetKey))
    && ordered(m.files.map(row => row.target.filesystemUuid + row.target.path))
    && new Set(m.sql.filter(row => row.sourceKey !== null).map(row => row.relation + '/' + row.sourceKey)).size === m.sql.filter(row => row.sourceKey !== null).length
    && m.files.every(row => row.source === null || m.files.filter(other => other.source !== null
      && other.source.filesystemUuid === row.source!.filesystemUuid && other.source.path === row.source!.path)
      .every(other => other === row || same(other.source, row.source)
        && ['archive,preserve', 'archive,replace'].includes([row.action, other.action].sort(compareOrdinalStrings).join(',')) && row.role === other.role)),
    'Maps must be unique and byte ordered, without source aliases');
  const sourceSql = m.sql.filter(row => row.sourceKey !== null).map(row => ({ relation: row.relation, key: row.sourceKey, sha256: row.sourceRowSha256 }));
  const targetSql = m.sql.map(row => ({ relation: row.relation, key: row.targetKey, sha256: row.targetRowSha256 }));
  const sourceFiles = [...new Map(m.files.filter(row => row.source !== null).map(row => [row.source!.filesystemUuid + row.source!.path, row.source!])).values()]
    .sort((a, b) => Buffer.compare(Buffer.from(a.filesystemUuid + a.path), Buffer.from(b.filesystemUuid + b.path)));
  issue(context, m.sourceSqlCatalogSha256 === coldCurrentNativeDigest({ unchanged: m.unchangedSql, transformed: sourceSql })
    && m.targetSqlCatalogSha256 === coldCurrentNativeDigest({ unchanged: m.unchangedSql, transformed: targetSql })
    && m.sourceFilesystemCatalogSha256 === coldCurrentNativeDigest({ unchanged: m.unchangedFilesystem, transformed: sourceFiles })
    && m.targetFilesystemCatalogSha256 === coldCurrentNativeDigest({ unchanged: m.unchangedFilesystem, transformed: m.files.filter(row => row.action !== 'absent-until-accepted').map(row => row.target) }),
    'Complete unchanged-domain roots and exact transformed object maps differ');
  issue(context, p.backup.sqlCatalog.entries === m.unchangedSql.entries + sourceSql.length
    && p.backup.filesystemCatalog.entries === m.unchangedFilesystem.entries + sourceFiles.length,
    'Complete source catalog counts must equal untouched objects plus unique mapped source objects');
  const expected: Record<string, string> = {
    'computer-stopped': 'workspace_computers', 'machine-new-key': 'workspace_execution_machines',
    'policy-pending': 'workspace_machine_capacity_policies', 'registration-pending': 'workspace_machine_capacity_registrations',
    'credential-retired': 'workspace_machine_credentials', 'connection-closed': 'workspace_machine_connections',
    'head-sealed': 'workspace_machine_connection_heads', 'writer-retired': 'workspace_machine_capacity_reservations'
  };
  for (const row of m.sql) issue(context, ['preserve', 'credential-retired', 'connection-closed', 'head-sealed', 'writer-retired'].includes(row.disposition)
    ? row.sourceRowSha256 === row.targetRowSha256 && row.sourceKey === row.targetKey && (row.disposition === 'preserve' || expected[row.disposition] === row.relation)
    : expected[row.disposition] === row.relation && row.sourceRowSha256 !== row.targetRowSha256,
    'Only exact declared current transformations may change a source row');
  for (const row of m.sql) issue(context, (row.sourceKey === null) === (row.sourceRowSha256 === null), 'Source row key/hash presence differs');
  for (const kind of ['computer-stopped', 'machine-new-key', 'policy-pending', 'registration-pending']) {
    const rows = m.sql.filter(row => row.disposition === kind);
    issue(context, rows.length === 1, 'Exactly one target owner/policy/registration mapping is required');
    if (rows.length === 1) {
      let key = p.operationId;
      if (kind === 'computer-stopped') key = t.assignment.computerId;
      else if (kind === 'machine-new-key') key = t.assignment.machineId;
      issue(context, rows[0].targetKey === key, 'Target mapping key differs');
    }
  }
  const registration = m.sql.find(row => row.disposition === 'registration-pending');
  const pendingPolicy = m.sql.find(row => row.disposition === 'policy-pending');
  const originalRegistration = m.sql.find(row => row.relation === 'workspace_machine_capacity_registrations' && row.disposition === 'preserve' && row.sourceKey === s.registrationId && row.targetKey === s.registrationId);
  issue(context, registration?.sourceKey === null && registration.sourceRowSha256 === null
    && originalRegistration?.sourceRowSha256 === s.registrationRowSha256 && originalRegistration.targetRowSha256 === s.registrationRowSha256
    && pendingPolicy?.sourceKey === null && pendingPolicy.sourceRowSha256 === null,
    'Fresh pending policy/registration cannot erase the exact preserved original registration');
  for (const [kind, entries] of [['credential-retired', m.sourceCredentialRows], ['connection-closed', m.sourceConnectionRows],
  ['head-sealed', m.sourceConnectionHeadRows], ['writer-retired', m.sourceHeldWriterRows]] as const) {
    const rows = m.sql.filter(row => row.disposition === kind);
    issue(context, rows.length === entries && rows.every(row => row.sourceRowSha256 !== null), 'Every source credential/route/head/writer requires its exact retirement mapping');
  }
  for (const [field, kind] of [['credentialRows', 'credential-retired'], ['connectionRows', 'connection-closed'],
  ['connectionHeadRows', 'head-sealed'], ['heldWriterRows', 'writer-retired']] as const) {
    const rows = m.sql.filter(row => row.disposition === kind).map(row => ({ key: row.sourceKey, sha256: row.sourceRowSha256 }));
    issue(context, p.backup[field].entries === rows.length && p.backup[field].sha256 === coldCurrentNativeDigest(rows),
      'Complete source authority/writer row inventory differs');
  }
  const d = p.deployment;
  issue(context, d.originalAuthorityBlobRawSha256 === p.authority.priorCatalog.entrySha256, 'Prior catalog entry binds the complete actual authority Blob canonical raw JSON plus LF, not a local append record');
  issue(context, same(s.data, t.data), 'Retained data UUID/mountpoint/complete preserved-root identity cannot change');
  for (const row of m.files) {
    issue(context, row.action === 'absent-until-accepted'
      ? row.phase === 'after-acceptance' && row.source === null && row.target.sha256 === null && row.target.bytes === 0
      : row.phase !== 'after-acceptance' && row.target.sha256 !== null && row.target.bytes > 0, 'Dynamic post-A slots must be absent, not prospective receipts');
    if (row.action === 'preserve') issue(context, same(row.source, row.target), 'Preserved file bytes/metadata/location differ');
    if (row.action === 'archive') issue(context, row.source !== null && row.target.sha256 === row.source.sha256 && row.target.bytes === row.source.bytes
      && row.target.uid === row.source.uid && row.target.gid === row.source.gid && row.target.mode === row.source.mode
      && row.target.path.startsWith(t.data.mountpoint + '/cold-recovery-history/' + p.operationId + '/source/'), 'Inactive source archive differs');
    if (row.action === 'replace') issue(context, row.source !== null && row.source.sha256 !== row.target.sha256, 'Replacement needs exact original and distinct target bytes');
    if (row.action === 'create') issue(context, row.source === null, 'New target file cannot omit an existing source object');
    issue(context, row.phase === 'offline-origin-first' ? row.role === 'offline-origin' && row.action === 'create' : row.role !== 'offline-origin', 'Offline origin must be durable before active writes');
  }
  const active = (role: typeof COLD_CURRENT_NATIVE_FILE_ROLES[number]) => m.files.filter(row => row.role === role && row.action !== 'archive');
  for (const role of COLD_CURRENT_NATIVE_FILE_ROLES) issue(context, (['source-operation-history', 'source-capacity-history'].includes(role) ? m.files.filter(row => row.role === role && row.action === 'archive') : active(role)).length >= 1, 'Complete deployment map is missing a required role');
  const sourceInput = '/var/lib/gaia-machine-installations/' + s.native.policy.installationId + '/input';
  const targetInput = '/var/lib/gaia-machine-installations/' + t.native.policy.installationId + '/input';
  const fixed: ReadonlyArray<readonly [typeof COLD_CURRENT_NATIVE_FILE_ROLES[number], string, string, string, string]> = [
    ['agent-identity', s.data.mountpoint + '/machine-agent/identity/machine.json', s.data.mountpoint + '/machine-agent/identity/machine.json', s.identityStateSha256, t.identityStateSha256],
    ['agent-assignment', s.data.mountpoint + '/machine-agent/identity/assignment.json', s.data.mountpoint + '/machine-agent/identity/assignment.json', s.assignmentStateSha256, t.assignmentStateSha256],
    ['agent-configuration', sourceInput + '/config.json', targetInput + '/config.json', s.configurationSha256, t.configurationSha256],
    ['native-policy', sourceInput + '/native-capacity.json', targetInput + '/native-capacity.json', s.native.policySha256, t.native.policySha256],
    ['native-preparation-entered', sourceInput + '/native-capacity-preparation-entered.json', targetInput + '/native-capacity-preparation-entered.json', s.native.preparationEnteredSha256, t.native.preparationEnteredSha256],
    ['native-preparation-result', sourceInput + '/native-capacity-prepared.json', targetInput + '/native-capacity-prepared.json', s.native.preparationSha256, t.native.preparationSha256],
    ['agent-service', sourceInput + '/service.json', targetInput + '/service.json', s.native.serviceSha256, t.native.serviceSha256],
    ['backend-configuration', '/etc/gaia-recovery/backend/config.yaml', '/etc/gaia-recovery/backend/config.yaml', d.sourceBackend.configurationSha256, d.targetBackend.configurationSha256],
    ['backend-execution', '/etc/gaia-recovery/backend/execution.json', '/etc/gaia-recovery/backend/execution.json', d.sourceBackend.executionSha256, d.targetBackend.executionSha256],
    ['backend-authority', '/etc/gaia/recovery-owned-machine-authority.json', '/etc/gaia/recovery-owned-machine-authority.json', d.sourceBackend.authorityInstallationSha256, d.targetBackend.authorityInstallationSha256],
  ];
  for (const [role, sourcePath, targetPath, oldSha, newSha] of fixed) {
    const rows = active(role);
    issue(context, rows.length === 1 && rows[0].source?.path === sourcePath
      && rows[0].source.sha256 === oldSha && rows[0].target.path === targetPath && rows[0].target.sha256 === newSha, 'Exact source/target authority carrier binding differs');
  }
  for (const [role, value] of [['software-selection', t.software.selectionSha256], ['signed-descriptor', t.software.descriptorSha256], ['signed-signature', t.software.signatureSha256],
  ['signed-manifest', t.software.manifestSha256], ['installed-receipt', t.software.installationReceiptSha256], ['bootstrap-state', t.software.bootstrapStateSha256],
  ['bootstrap-manifest', t.software.bootstrapManifestSha256], ['bootstrap-receipt', t.software.bootstrapReceiptSha256], ['backend-unit', d.targetBackend.unitSha256], ['backend-software', d.targetBackend.softwareSha256]] as const) {
    const rows = active(role);
    issue(context, rows.length === 1 && rows[0].action === 'preserve' && rows[0].target.sha256 === value, 'Qualified software/bootstrap/unit carriers must be preserved exactly');
    if (role === 'backend-unit' || role === 'backend-software') issue(context, (role === 'backend-unit' ? d.sourceBackend.unitSha256 : d.sourceBackend.softwareSha256) === value, 'Preserved backend carrier must join BOTH source and target commitments');
  }
  for (const role of ['accepted-origin', 'pending-policy', 'backend-first-receipt'] as const) issue(context, active(role).length === 1 && active(role)[0].action === 'absent-until-accepted', 'Post-A receipt must be explicit absent slot');
  issue(context, active('accepted-origin')[0]?.target.path === targetInput + '/cold-accepted-origin.json',
    'Post-A accepted origin must reserve the physical target installation input');
  const origin = active('offline-origin');
  issue(context, origin.length === 1 && origin[0].target.path === targetInput + '/cold-offline-origin.json',
    'Offline origin must bind the physical target installation input');
  const association = active('data-association');
  issue(context, association.length === 1 && association[0].action === 'create' && association[0].target.path === targetInput + '/cold-data-association/' + p.operationId + '.json'
    && association[0].target.sha256 === d.associationReceiptSha256, 'Current purpose-specific data association receipt differs');
  const archive = m.files.filter(row => row.action === 'archive');
  issue(context, archive.length === m.sourceAuthorityFiles && archive.length === p.backup.authorityFiles.entries
    && coldCurrentNativeDigest(archive.map(row => row.source)) === p.backup.authorityFiles.sha256, 'Complete original authority archive differs');
  issue(context, ordered(d.sourceAuthorityRoles) && new Set(d.sourceAuthorityRoles).size === d.sourceAuthorityRoles.length
    && ['agent-identity', 'agent-assignment', 'agent-configuration', 'native-policy', 'native-preparation-entered', 'native-preparation-result', 'agent-service', 'backend-configuration', 'backend-execution', 'backend-authority', 'source-operation-history', 'source-capacity-history'].every(role => d.sourceAuthorityRoles.includes(role as typeof d.sourceAuthorityRoles[number])), 'Complete source authority role classification differs');
  for (const row of m.files.filter(row => d.sourceAuthorityRoles.includes(row.role))) for (const object of [row.source, row.target.sha256 === null ? null : row.target]) if (object) {
    const backendGroupRead = ['backend-configuration', 'backend-execution', 'backend-authority'].includes(row.role) && object.gid === 10001 && object.mode === 0o440;
    issue(context, object.uid === 0 && (row.role === 'backend-authority' ? backendGroupRead : backendGroupRead || object.gid === 0 && [0o400, 0o600].includes(object.mode)), 'Authority carrier protection differs');
  }
  for (const role of d.sourceAuthorityRoles) for (const row of active(role)) issue(context, row.source !== null && archive.filter(a => a.role === role && same(a.source, row.source)).length === 1, 'Every exact original authority input requires inactive archive before replacement');
  const fields = ['objectStorage.azure.accountKey', 'objectStorage.azure.accountName', 'objectStorage.azure.recoveryOwned.generation', 'objectStorage.azure.recoveryOwned.readOrigin', 'objectStorage.azure.recoveryOwned.role', 'objectStorage.azure.recoveryOwned.tlsCertificate', 'objectStorage.azure.recoveryOwned.tlsPrivateKey'];
  issue(context, same(d.backendFields.map(row => row.path), fields) && d.backendFields.every(row => row.sourceValueSha256 !== row.targetValueSha256), 'Backend recipe changes exactly the seven approved fields');
  const expectedMaterials = [['recipient-tls-certificate', 'backend-authority', 'tls.cert'], ['recipient-tls-certificate', 'backend-configuration', 'objectStorage.azure.recoveryOwned.tlsCertificate'],
  ['recipient-tls-private-key', 'backend-authority', 'tls.key'], ['recipient-tls-private-key', 'backend-configuration', 'objectStorage.azure.recoveryOwned.tlsPrivateKey'], ['normal-blob-credential', 'backend-configuration', 'objectStorage.azure.accountKey']];
  issue(context, same(d.embeddedMaterials.map(row => [row.purpose, row.carrierRole, row.jsonPath]), expectedMaterials), 'TLS/Blob authority must bind actual approved carrier cells, not fictitious key files');
  const materialDigests = {
    'recipient-tls-certificate': d.targetBackend.tlsCertificateSha256,
    'recipient-tls-private-key': d.targetBackend.tlsPrivateKeyMaterialSha256,
    'normal-blob-credential': d.targetBackend.blobCredentialMaterialSha256,
  };
  for (const row of d.embeddedMaterials) {
    issue(context, row.sha256 === materialDigests[row.purpose], 'Embedded authority material binding differs');
  }
  issue(context, Buffer.byteLength(JSON.stringify(p) + '\n') <= COLD_CURRENT_NATIVE_PLAN_BYTES, 'Complete plan exceeds fixed byte cap');
});
export type ColdCurrentNativePlan = z.infer<typeof ColdCurrentNativePlanSchema>;
export function coldCurrentNativePlanBytes(input: unknown): Buffer { return bounded(ColdCurrentNativePlanSchema.parse(input), COLD_CURRENT_NATIVE_PLAN_BYTES); }

export function parseColdCurrentNativePlanBytes(raw: Uint8Array): ColdCurrentNativePlan {
  return parseCanonical(raw, ColdCurrentNativePlanSchema, COLD_CURRENT_NATIVE_PLAN_BYTES);
}

export const ColdCurrentNativeCompletionSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-cold-current-native-accepted-completion-v1'), phase: z.literal('accepted-pending-native-publication'),
  operationId: id, deploymentId: id, enrollmentId: id, enrollmentSha256: sha, recipientId: id,
  recipientPrincipalCertificateSha256: sha, recipientPublicKeySha256: sha, assignment: MachineAssignmentSchema,
  planSha256: sha, backupCutSha256: sha, finalRetirementSha256: sha, transformationSha256: sha,
  targetReadbackSha256: sha, registrationId: id, policySha256: sha, preparationSha256: sha,
  softwareSha256: sha, dataSha256: sha, priorCatalog: catalog, acceptedCatalog: catalog, acceptedAt: utc,
}).strict();
export type ColdCurrentNativeCompletion = z.infer<typeof ColdCurrentNativeCompletionSchema>;
export const ColdCurrentNativeSignedCompletionSchema = z.object({ completion: ColdCurrentNativeCompletionSchema, signature }).strict();
export type ColdCurrentNativeSignedCompletion = z.infer<typeof ColdCurrentNativeSignedCompletionSchema>;
/** A's catalog stores this record BEFORE producing the signed CAS readback.
 * Excluding the result ETag and entry hash avoids any self-referential hash. */
export function coldCurrentNativeAcceptedRecordBytes(input: unknown): Buffer {
  const { acceptedCatalog, ...body } = ColdCurrentNativeCompletionSchema.parse(input);
  return bounded({ ...body, catalogRevision: acceptedCatalog.revision }, COLD_CURRENT_NATIVE_COMPLETION_BYTES);
}

/** A machine signature/v3 credential cannot attest independent A's catalog CAS.
 * This explicit purpose binds the new map/pending-registration semantics; it
 * cannot be interpreted as any historical cold grant or ordinary ACTIVE proof. */
export function coldCurrentNativeCompletionSigningBytes(input: unknown): Buffer {
  return Buffer.concat([Buffer.from('GAIA-COLD-CURRENT-NATIVE-COMPLETION-1\0'),
  bounded(ColdCurrentNativeCompletionSchema.parse(input), COLD_CURRENT_NATIVE_COMPLETION_BYTES)]);
}

export function coldCurrentNativeSignedCompletionBytes(input: unknown): Buffer {
  return bounded(ColdCurrentNativeSignedCompletionSchema.parse(input), COLD_CURRENT_NATIVE_COMPLETION_BYTES);
}

export function parseColdCurrentNativeSignedCompletionBytes(raw: Uint8Array): ColdCurrentNativeSignedCompletion {
  return parseCanonical(raw, ColdCurrentNativeSignedCompletionSchema, COLD_CURRENT_NATIVE_COMPLETION_BYTES);
}
/** Supplied ONLY by the eventual protected independent-A reader, not restored SQL
 * or a caller-authored receipt. This pure contract does not manufacture it. */
export const ColdCurrentNativeAuthorityReadbackSchema = z.object({
  deploymentId: id, enrollmentId: id,
  enrollmentSha256: sha, issuerPublicKey: publicKey, operationId: id, recipientId: id,
  principalCertificateSha256: sha, currentCatalog: catalog, signedCompletionSha256: sha
}).strict();
export type ColdCurrentNativeAuthorityReadback = z.infer<typeof ColdCurrentNativeAuthorityReadbackSchema>;
export function assertColdCurrentNativeCompletion(plan: ColdCurrentNativePlan, input: ColdCurrentNativeSignedCompletion,
  readback: ColdCurrentNativeAuthorityReadback, targetReadbackSha256: string): void {
  const p = ColdCurrentNativePlanSchema.parse(plan), signed = ColdCurrentNativeSignedCompletionSchema.parse(input),
    a = ColdCurrentNativeAuthorityReadbackSchema.parse(readback), c = signed.completion;
  const issuerSha = createHash('sha256').update(Buffer.from(a.issuerPublicKey, 'base64url')).digest('hex');
  if (issuerSha !== p.authority.issuerPublicKeySha256 || a.deploymentId !== p.authority.deploymentId
    || a.enrollmentId !== p.authority.enrollmentId || a.enrollmentSha256 !== p.authority.enrollmentSha256
    || a.operationId !== p.operationId || a.recipientId !== p.target.recipientId
    || a.principalCertificateSha256 !== p.target.principalCertificateSha256
    || !same(a.currentCatalog, c.acceptedCatalog)
    || a.signedCompletionSha256 !== coldCurrentNativeDigest(signed)
    || !verify(null, coldCurrentNativeCompletionSigningBytes(c), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: a.issuerPublicKey }, format: 'jwk' }), Buffer.from(signed.signature, 'base64url')))
    throw new Error('Independent current A completion/readback differs');
  const expected = {
    version: 1, profile: 'gaia-cold-current-native-accepted-completion-v1', phase: 'accepted-pending-native-publication',
    operationId: p.operationId, deploymentId: p.authority.deploymentId, enrollmentId: p.authority.enrollmentId,
    enrollmentSha256: p.authority.enrollmentSha256, recipientId: p.target.recipientId,
    recipientPrincipalCertificateSha256: p.target.principalCertificateSha256,
    recipientPublicKeySha256: createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex'),
    assignment: p.target.assignment, planSha256: coldCurrentNativeDigest(p), backupCutSha256: p.backup.consistentCutSha256,
    finalRetirementSha256: coldCurrentNativeDigest(p.retirement), transformationSha256: coldCurrentNativeDigest(p.transformation),
    targetReadbackSha256: sha.parse(targetReadbackSha256), registrationId: p.target.registrationId,
    policySha256: machineCapacityPolicyDigest(p.target.policy), preparationSha256: p.target.native.preparationSha256,
    softwareSha256: coldCurrentNativeDigest(p.target.software), dataSha256: coldCurrentNativeDigest(p.target.data),
    priorCatalog: p.authority.priorCatalog, acceptedCatalog: c.acceptedCatalog, acceptedAt: c.acceptedAt
  };
  if (!same(c, expected) || c.acceptedCatalog.revision !== c.priorCatalog.revision + 1
    || c.acceptedCatalog.entrySha256 !== createHash('sha256').update(coldCurrentNativeAcceptedRecordBytes(c)).digest('hex')
    || c.acceptedCatalog.etag === c.priorCatalog.etag || Date.parse(c.acceptedAt) < Date.parse(p.retirement.completedAt))
    throw new Error('Accepted A completion does not bind the exact current-native transformation');
}
export const ColdCurrentNativePendingOriginSchema = z.object({
  version: z.literal(1),
  purpose: z.literal('cold-current-native'), operationId: id, completionSha256: sha,
  registrationId: id, policySha256: sha, phase: z.literal('pending-unreconciled')
}).strict()
  .refine(value => value.operationId === value.registrationId);
export type ColdCurrentNativePendingOrigin = z.infer<typeof ColdCurrentNativePendingOriginSchema>;

/** Before final acceptance, only A's original protected append owner can approve
 * the exact fixed OFFLINE map. This does not issue credentials or admit v3. */
export const ColdCurrentNativeOfflineIntentSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-cold-current-native-offline-intent-v1'), operationId: id,
  deploymentId: id, enrollmentId: id, enrollmentSha256: sha, sourceRuntimeEnrollmentSha256: sha,
  recipientId: id, recipientPrincipalCertificateSha256: sha, recipientPublicKeySha256: sha,
  planSha256: sha, backupCutSha256: sha, finalRetirementSha256: sha, transformationSha256: sha,
  priorCatalog: catalog, approvedAt: utc, originalTaskDeadlineUtc: utc,
  offlineOnly: z.literal(true), admissionGranted: z.literal(false),
}).strict().refine(value => Date.parse(value.originalTaskDeadlineUtc) > Date.parse(value.approvedAt));
export const ColdCurrentNativeSignedOfflineIntentSchema = z.object({ intent: ColdCurrentNativeOfflineIntentSchema, signature }).strict();
export type ColdCurrentNativeSignedOfflineIntent = z.infer<typeof ColdCurrentNativeSignedOfflineIntentSchema>;
export function coldCurrentNativeOfflineIntentSigningBytes(input: unknown): Buffer {
  return Buffer.concat([Buffer.from('GAIA-COLD-CURRENT-NATIVE-OFFLINE-INTENT-1\0'),
  bounded(ColdCurrentNativeOfflineIntentSchema.parse(input), COLD_CURRENT_NATIVE_COMPLETION_BYTES)]);
}

export function coldCurrentNativeOfflineIntentBytes(input: unknown): Buffer {
  return bounded(ColdCurrentNativeSignedOfflineIntentSchema.parse(input), COLD_CURRENT_NATIVE_COMPLETION_BYTES);
}

export function parseColdCurrentNativeOfflineIntentBytes(raw: Uint8Array): ColdCurrentNativeSignedOfflineIntent {
  return parseCanonical(raw, ColdCurrentNativeSignedOfflineIntentSchema, COLD_CURRENT_NATIVE_COMPLETION_BYTES);
}

export function assertColdCurrentNativeOfflineIntent(input: ColdCurrentNativePlan, signedInput: ColdCurrentNativeSignedOfflineIntent,
  issuerPublicKey: string, now: number): void {
  const p = ColdCurrentNativePlanSchema.parse(input), signed = ColdCurrentNativeSignedOfflineIntentSchema.parse(signedInput), i = signed.intent,
    issuer = publicKey.parse(issuerPublicKey);
  const expected = {
    version: 1, profile: 'gaia-cold-current-native-offline-intent-v1', operationId: p.operationId,
    deploymentId: p.authority.deploymentId, enrollmentId: p.authority.enrollmentId, enrollmentSha256: p.authority.enrollmentSha256,
    sourceRuntimeEnrollmentSha256: p.authority.sourceRuntimeEnrollmentSha256, recipientId: p.target.recipientId,
    recipientPrincipalCertificateSha256: p.target.principalCertificateSha256,
    recipientPublicKeySha256: createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex'),
    planSha256: coldCurrentNativeDigest(p), backupCutSha256: p.backup.consistentCutSha256,
    finalRetirementSha256: coldCurrentNativeDigest(p.retirement), transformationSha256: coldCurrentNativeDigest(p.transformation),
    priorCatalog: p.authority.priorCatalog, approvedAt: i.approvedAt, originalTaskDeadlineUtc: i.originalTaskDeadlineUtc,
    offlineOnly: true, admissionGranted: false
  };
  if (!Number.isFinite(now) || Date.parse(i.approvedAt) > now || Date.parse(i.originalTaskDeadlineUtc) <= now
    || Date.parse(i.approvedAt) < Date.parse(p.retirement.completedAt) || !same(i, expected)
    || createHash('sha256').update(Buffer.from(issuer, 'base64url')).digest('hex') !== p.authority.issuerPublicKeySha256
    || !verify(null, coldCurrentNativeOfflineIntentSigningBytes(i), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: issuer }, format: 'jwk' }), Buffer.from(signed.signature, 'base64url')))
    throw new Error('Original independent A offline transformation intent differs or expired');
}
export const ColdCurrentNativeOfflineOriginSchema = z.object({
  version: z.literal(1),
  purpose: z.literal('cold-current-native-offline'), operationId: id, planSha256: sha, intentSha256: sha,
  registrationId: id, admissionGranted: z.literal(false)
}).strict().refine(value => value.operationId === value.registrationId);

/** One additive read-only operation on the existing A listener. It cannot
 * create/approve either intent or completion, and is not machine authentication. */
export const COLD_CURRENT_NATIVE_QUERY_PATH = '/v1/cold-authority/current-native-completion';
export const COLD_CURRENT_NATIVE_QUERY_BYTES = 2048;
export const COLD_CURRENT_NATIVE_REPLY_BYTES = 32768;
export const ColdCurrentNativeCompletionQuerySchema = z.object({
  version: z.literal(1),
  purpose: z.literal('read-current-native-completion'), enrollmentId: id, operationId: id, recipientId: id,
  recipientPublicKeySha256: sha, nonce: sha
}).strict();
export type ColdCurrentNativeCompletionQuery = z.infer<typeof ColdCurrentNativeCompletionQuerySchema>;
export const ColdCurrentNativeCompletionReplyPayloadSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-cold-current-native-completion-readback-v1'), nonce: sha, requestSha256: sha,
  signedCompletion: ColdCurrentNativeSignedCompletionSchema, currentA: ColdCurrentNativeAuthorityReadbackSchema,
  issuedAt: utc, expiresAt: utc
}).strict().refine(value => Date.parse(value.expiresAt) > Date.parse(value.issuedAt)
  && Date.parse(value.expiresAt) - Date.parse(value.issuedAt) <= 30000);
export const ColdCurrentNativeCompletionReplySchema = z.object({ payload: ColdCurrentNativeCompletionReplyPayloadSchema, signature }).strict();
export type ColdCurrentNativeCompletionReply = z.infer<typeof ColdCurrentNativeCompletionReplySchema>;
export function coldCurrentNativeCompletionQueryBytes(input: unknown): Buffer {
  return bounded(ColdCurrentNativeCompletionQuerySchema.parse(input), COLD_CURRENT_NATIVE_QUERY_BYTES);
}

export function parseColdCurrentNativeCompletionQueryBytes(raw: Uint8Array): ColdCurrentNativeCompletionQuery {
  return parseCanonical(raw, ColdCurrentNativeCompletionQuerySchema, COLD_CURRENT_NATIVE_QUERY_BYTES);
}

export function coldCurrentNativeCompletionReplySigningBytes(input: unknown): Buffer {
  return Buffer.concat([Buffer.from('GAIA-COLD-CURRENT-NATIVE-READBACK-1\0'),
  bounded(ColdCurrentNativeCompletionReplyPayloadSchema.parse(input), COLD_CURRENT_NATIVE_REPLY_BYTES)]);
}

export function coldCurrentNativeCompletionReplyBytes(input: unknown): Buffer {
  return bounded(ColdCurrentNativeCompletionReplySchema.parse(input), COLD_CURRENT_NATIVE_REPLY_BYTES);
}

export function verifyColdCurrentNativeCompletionReply(raw: Uint8Array, input: ColdCurrentNativeCompletionQuery,
  plan: ColdCurrentNativePlan, issuerPublicKey: string, now: number): ColdCurrentNativeCompletionReply {
  const reply = parseCanonical(raw, ColdCurrentNativeCompletionReplySchema, COLD_CURRENT_NATIVE_REPLY_BYTES),
    request = ColdCurrentNativeCompletionQuerySchema.parse(input), p = ColdCurrentNativePlanSchema.parse(plan), issuer = publicKey.parse(issuerPublicKey), body = reply.payload;
  if (!Number.isFinite(now) || body.nonce !== request.nonce
    || body.requestSha256 !== createHash('sha256').update(coldCurrentNativeCompletionQueryBytes(request)).digest('hex')
    || request.enrollmentId !== p.authority.enrollmentId || request.operationId !== p.operationId
    || request.recipientId !== p.target.recipientId || request.recipientPublicKeySha256 !== body.signedCompletion.completion.recipientPublicKeySha256
    || body.currentA.issuerPublicKey !== issuer || Date.parse(body.issuedAt) > now || Date.parse(body.expiresAt) <= now
    || !verify(null, coldCurrentNativeCompletionReplySigningBytes(body), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: issuer }, format: 'jwk' }), Buffer.from(reply.signature, 'base64url')))
    throw new Error('Actual nonce-bound independent A current completion reply differs');
  assertColdCurrentNativeCompletion(p, body.signedCompletion, body.currentA, body.signedCompletion.completion.targetReadbackSha256);
  return reply;
}

function bounded(value: object, maximum: number): Buffer {
  const raw = Buffer.from(JSON.stringify(value) + '\n');
  if (raw.length > maximum) throw new Error('Current-native cold record exceeds fixed byte cap');
  return raw;
}

function parseCanonical<T>(raw: Uint8Array, schema: z.ZodType<T>, maximum: number): T {
  if (!raw.byteLength || raw.byteLength > maximum) throw new Error('Current-native cold input byte cap differs');
  const value = schema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
  if (!bounded(value as object, maximum).equals(Buffer.from(raw))) throw new Error('Canonical current-native cold JSON plus one LF required');
  return value;
}

/** Earlier than the final transform plan: independent A permits only local recipient
 * preparation against observed import inputs. No target preparation digest exists yet. */
export const COLD_CURRENT_NATIVE_PREPARATION_BYTES = 65536;
export const COLD_CURRENT_NATIVE_STATE_NAMES = ['fences', 'identity', 'machine-capacity', 'machine-capacity-active',
  'machine-capacity-armed', 'machine-capacity-reconciled', 'operations', 'workspace-admission-fences', 'workspaces'] as const;
export const ColdCurrentNativePreparationTrustSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-cold-current-native-preparation-trust-v1'), issuerPublicKey: publicKey,
  deploymentId: id, enrollmentId: id, enrollmentSha256: sha, sourceRuntimeEnrollmentSha256: sha,
  recipientId: id, hostUuid: id, vmId: id, cleanRecipientQualificationSha256: sha, operatorManifestSha256: sha
}).strict();
export type ColdCurrentNativePreparationTrust = z.infer<typeof ColdCurrentNativePreparationTrustSchema>;
const preparationRecipient = z.object({
  recipientId: id, hostUuid: id, vmId: id, bootId: id,
  principalCertificateSha256: sha, keyPossessionProofSha256: sha, importEvidenceSha256: sha,
  publicKey, credentialEpoch: generation, assignment: MachineAssignmentSchema,
  configurationSha256: sha, configDigest: sha, serviceSha256: sha, nativePolicy: NativeCapacityStaticPolicySchema,
  nativePolicySha256: sha, software, data, preservedStateSha256: sha,
  stateNamespaces: z.array(z.enum(COLD_CURRENT_NATIVE_STATE_NAMES)).min(1).max(COLD_CURRENT_NATIVE_STATE_NAMES.length),
}).strict();
export const ColdCurrentNativePreparationPermitSchema = z.object({
  version: z.literal(1),
  profile: z.literal('gaia-cold-current-native-preparation-permit-v1'), purpose: z.literal('prepare-imported-recipient-native-capacity'),
  operationId: id, deploymentId: id, enrollmentId: id, enrollmentSha256: sha, sourceRuntimeEnrollmentSha256: sha,
  issuerPublicKeySha256: sha, cleanRecipientQualificationSha256: sha, operatorManifestSha256: sha,
  physicalManifestSha256: sha, sourceStreamSha256: sha, preparedPayloadSha256: sha,
  sourceExclusionSha256: sha, source, recipient: preparationRecipient,
  issuedAt: utc, expiresAt: utc, offlineOnly: z.literal(true), admissionGranted: z.literal(false),
}).strict().superRefine((value, context) => {
  const s = value.source, r = value.recipient;
  issue(context, same(s.assignment, s.policy.assignment) && s.registrationId === s.policy.id
    && s.native.policySha256 === createHash('sha256').update(originalNativeCapacityPolicyBytes(s.native.policy)).digest('hex')
    && s.native.policy.build.agentReleaseSha256 === s.software.manifestSha256
    && s.native.policy.build.independentlyQualifiedNativeProfileSha256 === s.native.qualifiedPlatformSha256
    && same(s.policy.total, s.native.policy.total), 'Exact captured source policy/software/assignment commitments required');
  issue(context, ordered(r.stateNamespaces) && r.stateNamespaces.includes('identity'), 'Complete ordered recipient state namespaces required');
  issue(context, same(r.nativePolicy, s.native.policy) && r.nativePolicySha256 === s.native.policySha256
    && same(r.software, s.software) && same(r.data, s.data), 'Preparation preserves static policy, signed software and retained data');
  issue(context, r.configurationSha256 !== s.configurationSha256 && r.configDigest !== s.policy.configDigest
    && r.serviceSha256 !== s.native.serviceSha256 && r.bootId !== s.bootId, 'Preparation requires genuine new recipient config, service and boot');
  issue(context, same({ ...r.assignment, assignmentGeneration: s.assignment.assignmentGeneration }, s.assignment)
    && r.assignment.assignmentGeneration === s.assignment.assignmentGeneration + 1 && r.credentialEpoch === s.credentialEpoch + 1,
    'Preparation recipient must be the exact next assignment and key epoch');
  const keySha = createHash('sha256').update(Buffer.from(r.publicKey, 'base64url')).digest('hex'),
    keyTextSha = createHash('sha256').update(r.publicKey, 'utf8').digest('hex');
  issue(context, keyTextSha !== s.publicKeySha256 && value.issuerPublicKeySha256 !== keySha,
    'Independent A and recipient/source keys must be distinct');
  const start = Date.parse(value.issuedAt), end = Date.parse(value.expiresAt);
  issue(context, end > start && end - start <= 3600000, 'One finite preparation permit, at most one hour');
  issue(context, Buffer.byteLength(JSON.stringify(value) + '\n') <= COLD_CURRENT_NATIVE_PREPARATION_BYTES, 'Preparation permit exceeds bound');
});
export type ColdCurrentNativePreparationPermit = z.infer<typeof ColdCurrentNativePreparationPermitSchema>;
export const ColdCurrentNativeSignedPreparationPermitSchema = z.object({ permit: ColdCurrentNativePreparationPermitSchema, signature }).strict();
export type ColdCurrentNativeSignedPreparationPermit = z.infer<typeof ColdCurrentNativeSignedPreparationPermitSchema>;
export function coldCurrentNativePreparationSigningBytes(input: unknown): Buffer {
  return Buffer.concat([Buffer.from('GAIA-COLD-CURRENT-NATIVE-PREPARATION-1\0'),
  bounded(ColdCurrentNativePreparationPermitSchema.parse(input), COLD_CURRENT_NATIVE_PREPARATION_BYTES)]);
}

export function coldCurrentNativePreparationPermitBytes(input: unknown): Buffer {
  return bounded(ColdCurrentNativeSignedPreparationPermitSchema.parse(input), COLD_CURRENT_NATIVE_PREPARATION_BYTES);
}

export function parseColdCurrentNativePreparationPermitBytes(raw: Uint8Array): ColdCurrentNativeSignedPreparationPermit {
  return parseCanonical(raw, ColdCurrentNativeSignedPreparationPermitSchema, COLD_CURRENT_NATIVE_PREPARATION_BYTES);
}

/** The trust object must come from the independent clean R bootstrap, never the
 * imported source or the signed permit itself. This pure check proves no custody. */
export function assertColdCurrentNativePreparationPermit(input: unknown, trustInput: unknown, now: number): ColdCurrentNativePreparationPermit {
  const signed = ColdCurrentNativeSignedPreparationPermitSchema.parse(input), p = signed.permit,
    t = ColdCurrentNativePreparationTrustSchema.parse(trustInput), r = p.recipient;
  if (!Number.isFinite(now) || Date.parse(p.issuedAt) > now || Date.parse(p.expiresAt) <= now
    || p.issuerPublicKeySha256 !== createHash('sha256').update(Buffer.from(t.issuerPublicKey, 'base64url')).digest('hex')
    || createHash('sha256').update(t.issuerPublicKey, 'utf8').digest('hex') === p.source.publicKeySha256
    || !same([p.deploymentId, p.enrollmentId, p.enrollmentSha256, p.sourceRuntimeEnrollmentSha256, r.recipientId, r.hostUuid, r.vmId, p.cleanRecipientQualificationSha256, p.operatorManifestSha256],
      [t.deploymentId, t.enrollmentId, t.enrollmentSha256, t.sourceRuntimeEnrollmentSha256, t.recipientId, t.hostUuid, t.vmId, t.cleanRecipientQualificationSha256, t.operatorManifestSha256])
    || !verify(null, coldCurrentNativePreparationSigningBytes(p), createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: t.issuerPublicKey }, format: 'jwk' }), Buffer.from(signed.signature, 'base64url')))
    throw new Error('Independent A cold native preparation permit differs or expired');
  return p;
}

/** Stable raw-record census; descriptor/inode custody remains the local reader's job. */
export const ColdCurrentNativePreparationStateSchema = z.object({
  namespaces: z.array(z.object({
    name: z.enum(COLD_CURRENT_NATIVE_STATE_NAMES), files: z.array(z.object({
      name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/),
      bytes: z.number().int().min(1).max(1048576), sha256: sha
    }).strict()).max(1024),
  }).strict()).min(1).max(COLD_CURRENT_NATIVE_STATE_NAMES.length)
}).strict().superRefine((value, context) => {
  issue(context, ordered(value.namespaces.map(row => row.name)) && value.namespaces.some(row => row.name === 'identity'),
    'Complete unique ordered preparation namespaces required');
  issue(context, value.namespaces.every(row => ordered(row.files.map(file => file.name)) && row.files.every(file => !file.name.includes('..')
    && (row.name === 'identity' || file.bytes <= 65536)))
    && value.namespaces.filter(row => row.name === 'identity').every(row => same(row.files.map(file => file.name), ['assignment.json', 'machine.json']))
    && value.namespaces.reduce((sum, row) => sum + row.files.length, 0) <= 1024
    && value.namespaces.reduce((sum, row) => sum + row.files.reduce((bytes, file) => bytes + file.bytes, 0), 0) <= 8388608,
    'Complete bounded raw preparation history census required');
});
export function coldCurrentNativePreparationStateDigest(input: unknown): string {
  return coldCurrentNativeDigest(ColdCurrentNativePreparationStateSchema.parse(input));
}

/** Pre-boot DATA renderer for the existing denial-only maintenance guard. It
 * contains no permit, start ticket or launch claim and needs no future R facts. */
export function coldCurrentNativePreparationGuardBytes(input: unknown): Buffer {
  const r = z.object({ operationId: id, installationId: id, selectionSha256: sha, releaseId: id, manifestSha256: sha }).strict().parse(input);
  return Buffer.from(JSON.stringify({
    version: 1, operationId: r.operationId, action: 'upgrade', installationId: r.installationId,
    expectedSelectionSha256: r.selectionSha256, target: { version: 1, releaseId: r.releaseId, manifestSha256: r.manifestSha256 }
  }) + '\n');
}
