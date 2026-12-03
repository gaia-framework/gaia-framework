import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import {
  MachineAssignmentSchema,
  MachineCapacityPolicySchema,
  GenerationSchema,
  machineCapacityPolicyDigest,
  COLD_CURRENT_NATIVE_FILE_ROLES,
  NativeCapacityStaticPolicySchema,
  originalNativeCapacityPolicyBytes,
  coldCurrentNativeDigest,
  ColdCurrentNativePlanSchema,
  type ColdCurrentNativePlan
} from '@gaia-framework/workspace-machine-protocol';
import { BackendConfigSchema } from '../../../../../../config/schema.js';
import { requireRecovery } from '../catalog/RecoveryCoordinator.js';
import {
  deploymentRecord,
  deploymentDigest,
  recoveryDeploymentDigest,
  type CurrentWholeTransformInputs,
  type RecoveryColdSourceRuntimeRecord
} from './RecoveryDeploymentPlan.js';
import { assertBoundPrivateFile, readAt } from '../bundle/RecoveryPrivateFiles.js';
import type { RecoveryOriginalCurrentSourceQ } from './RecoveryDeploymentHost.js';
import type { RecoveryCurrentSemanticSource } from '../authority/RecoveryColdSourceObserver.js';

type FileMap = ColdCurrentNativePlan['transformation']['files'][number];
type FileRole = FileMap['role'];
interface SourceFile extends NonNullable<FileMap['source']> {
  readonly role: FileRole;
  readonly rawBase64: string;
  readonly mutable: boolean;
}
interface SourceRow {
  readonly row: Record<string, unknown>;
  readonly rawBase64: string;
  readonly rowSha256: string;
}
interface PreparedSql {
  readonly relation: string;
  readonly key: string;
  readonly action: 'preserve' | 'update' | 'insert';
  readonly source: SourceRow | null;
  readonly changes: Readonly<Record<string, unknown>>;
}
interface PreparedFile {
  readonly map: FileMap;
  readonly payloadBase64: string | null;
}
export const CURRENT_WHOLE_PREPARATION_MAX_BYTES = 64 * 1024 * 1024;
/** No final plan, R readback, boot, origin acceptance, preparation or admission
 * can be obtained from this type. Finalization needs the genuine later owners. */
export interface RecoveryCurrentWholeDeploymentPreparation {
  readonly version: 1;
  readonly profile: 'gaia-current-whole-deployment-preparation-v1';
  readonly phase: 'deterministic-bytes-prepared-unadmitted';
  readonly finalMapReady: false;
  readonly operationId: string;
  readonly sourceStreamSha256: string;
  readonly physicalManifestSha256: string;
  readonly sourceBaseline: Readonly<Record<string, unknown>>;
  readonly sourceRuntime: Readonly<RecoveryColdSourceRuntimeRecord>;
  readonly recipient: Readonly<{
    assignment: ColdCurrentNativePlan['target']['assignment'];
    publicKey: string;
    credentialEpoch: number;
    computerRevision: number;
    policy: ColdCurrentNativePlan['target']['policy'];
    installationId: string;
  }>;
  readonly sql: readonly PreparedSql[];
  readonly files: readonly PreparedFile[];
  readonly backend: Readonly<Record<string, unknown>>;
  readonly sourceCensus: Readonly<Record<string, unknown>>;
  readonly requiredOriginalRecipientFacts: readonly string[];
}
export const CURRENT_WHOLE_PREPARATION_REQUIRED_FACTS = Object.freeze([
  'actual-independent-recipient-host-vm-boot-import-and-key-possession',
  'original-independent-preparation-permit-and-current-source-exclusion',
  'existing-format-pre-boot-denial-guard-and-live-original-preparation-inode-retention',
  'actual-recipient-native-preparation-after-the-exact-prepared-inputs',
  'actual-recipient-normal-backend-execution-and-configuration-FIRST',
  'actual-recipient-backend-authority-and-engine-Blob-materialization',
  'actual-recipient-normal-Blob-key-provider-domain-validation',
  'independently-qualified-complete-recipient-backend-and-agent-software-closures',
  'actual-typed-recipient-SQL-and-whole-filesystem-readback',
  'actual-authorized-pending-policy-registration-and-retired-source-authority-dispositions',
  'final-source-all-writer-retirement-and-original-owner-closure',
  'same-original-final-plan-attachment-and-independent-A-acceptance'
] as const);
const sha = (raw: Buffer) => createHash('sha256').update(raw).digest('hex');
const same = (a: unknown, b: unknown): boolean => {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value === null || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort(compareOrdinalStrings)
        .map((key) => [key, canonical(Reflect.get(value, key))])
    );
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
};
function object(value: unknown): Record<string, unknown> {
  requireRecovery(
    value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
    'Closed original object required'
  );
  return value as Record<string, unknown>;
}

function array(value: unknown, maximum = 512): unknown[] {
  requireRecovery(Array.isArray(value) && value.length <= maximum, 'Complete bounded original array required');
  return value;
}

function json(raw: Buffer, maximum = 262144): Record<string, unknown> {
  requireRecovery(raw.length > 0 && raw.length <= maximum, 'Bounded private material required');
  return object(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(raw)));
}

function bytes(value: unknown, maximum = 1048576): Buffer {
  requireRecovery(typeof value === 'string', 'Actual base64 original bytes required');
  const raw = Buffer.from(value, 'base64');
  requireRecovery(
    raw.length > 0 && raw.length <= maximum && raw.toString('base64') === value,
    'Canonical bounded original bytes required'
  );
  return raw;
}

function frozen<T>(input: T): T {
  if (input && typeof input === 'object') {
    Object.values(input).forEach(frozen);
    Object.freeze(input);
  }
  return input;
}

function location(file: SourceFile): NonNullable<FileMap['source']> {
  return {
    filesystemUuid: file.filesystemUuid,
    path: file.path,
    bytes: file.bytes,
    sha256: file.sha256,
    uid: file.uid,
    gid: file.gid,
    mode: file.mode
  };
}

function sourceFile(input: unknown): SourceFile {
  const value = object(input),
    raw = bytes(value.rawBase64);
  requireRecovery(
    raw.length === value.bytes &&
      sha(raw) === value.sha256 &&
      typeof value.filesystemUuid === 'string' &&
      typeof value.path === 'string' &&
      value.path.startsWith('/') &&
      COLD_CURRENT_NATIVE_FILE_ROLES.includes(value.role as FileRole) &&
      typeof value.uid === 'number' &&
      typeof value.gid === 'number' &&
      typeof value.mode === 'number' &&
      typeof value.mutable === 'boolean',
    'SAME original file bytes and complete metadata required'
  );
  raw.fill(0);
  return value as unknown as SourceFile;
}

function row(input: unknown): SourceRow {
  const value = deploymentRecord(input, ['row', 'rawBase64', 'rowSha256']),
    raw = bytes(value.rawBase64),
    parsed = json(raw, 1048576);
  requireRecovery(
    sha(raw) === value.rowSha256 && same(parsed, value.row),
    'Exact PostgreSQL original row bytes/hash required'
  );
  raw.fill(0);
  return { row: parsed, rawBase64: String(value.rawBase64), rowSha256: deploymentDigest(value.rowSha256) };
}

function next(value: number): number {
  requireRecovery(
    Number.isSafeInteger(value) && value >= 1 && Number.isSafeInteger(value + 1),
    'Safe exact next generation required'
  );
  return value + 1;
}

function rawFile(file: SourceFile): Record<string, unknown> {
  const raw = bytes(file.rawBase64);
  try {
    return json(raw);
  } finally {
    raw.fill(0);
  }
}

function newMaterials(input: Readonly<{ recipientKey: Buffer; recipientTls: Buffer; recipientBlobKey: Buffer }>) {
  const key = createPrivateKey(input.recipientKey),
    privatePem = key.export({ format: 'pem', type: 'pkcs8' }).toString();
  requireRecovery(
    key.asymmetricKeyType === 'ed25519' && input.recipientKey.equals(Buffer.from(privatePem)),
    'Canonical genuine recipient Ed25519 PKCS8 PEM required'
  );
  const publicKey = createPublicKey(key).export({ format: 'jwk' }).x;
  requireRecovery(
    typeof publicKey === 'string' && Buffer.from(publicKey, 'base64url').length === 32,
    'Canonical recipient public key required'
  );
  const tls = deploymentRecord(json(input.recipientTls), ['certificateChain', 'privateKey']);
  requireRecovery(
    typeof tls.certificateChain === 'string' &&
      typeof tls.privateKey === 'string' &&
      input.recipientTls.equals(
        Buffer.from(JSON.stringify({ certificateChain: tls.certificateChain, privateKey: tls.privateKey }) + '\n')
      ),
    'Closed canonical recipient TLS material required'
  );
  const blobKey = input.recipientBlobKey.toString('utf8').trim(),
    decoded = Buffer.from(blobKey, 'base64');
  try {
    requireRecovery(
      decoded.length === 64 &&
        decoded.toString('base64') === blobKey &&
        (input.recipientBlobKey.equals(Buffer.from(blobKey)) ||
          input.recipientBlobKey.equals(Buffer.from(blobKey + '\n'))),
      'Canonical actual recipient Azure key required'
    );
    return {
      privatePem,
      publicKey,
      machineRawSha256: sha(Buffer.from(publicKey, 'base64url')),
      machineSpkiSha256: sha(createPublicKey(key).export({ format: 'der', type: 'spki' })),
      machinePrivateSha256: sha(key.export({ format: 'der', type: 'pkcs8' })),
      tls: { certificateChain: tls.certificateChain, privateKey: tls.privateKey },
      blobKey,
      blobKeyMaterialSha256: sha(decoded)
    };
  } finally {
    decoded.fill(0);
  }
}

function agentConfigDigest(value: Record<string, unknown>): string {
  const disk = object(value.disk),
    images = object(value.images),
    allowed = object(images.allowed);
  return sha(
    Buffer.from(
      JSON.stringify({
        version: value.version,
        endpoint: value.endpoint,
        caPem: value.caPem ?? null,
        disk: {
          mountpoint: disk.mountpoint,
          filesystemUuid: disk.filesystemUuid,
          minimumAvailableBytes: disk.minimumAvailableBytes
        },
        images: {
          architecture: images.architecture,
          allowed: { supervisor: allowed.supervisor, workload: allowed.workload }
        },
        capacity: value.capacity,
        pendingCapacityPolicyHandoff: true,
        nativeCapacityPolicySha256: value.nativeCapacityPolicySha256
      })
    )
  );
}
const allowedBackendFields = Object.freeze([
  'accountName',
  'accountKey',
  'role',
  'generation',
  'readOrigin',
  'tlsCertificate',
  'tlsPrivateKey'
]);
function backendMask(input: Record<string, unknown>): Record<string, unknown> {
  const output = structuredClone(input),
    azure = object(object(output.objectStorage).azure),
    recovery = object(azure.recoveryOwned);
  for (const field of allowedBackendFields) {
    delete (['accountName', 'accountKey'].includes(field) ? azure : recovery)[field];
  }
  return output;
}

/** Pure producer only. Inputs are DATA here; the effectful entry below requires
 * original private source/material/controller custody independently. */
export function deriveCurrentWholeDeploymentPreparation(
  input: Readonly<{
    operationId: string;
    baseline: Readonly<Record<string, unknown>>;
    sourceRuntime: Readonly<RecoveryColdSourceRuntimeRecord>;
    selection: Readonly<CurrentWholeTransformInputs>;
    materials: Readonly<{ recipientKey: Buffer; recipientTls: Buffer; recipientBlobKey: Buffer }>;
    authority: Readonly<{
      recipientAccount: string;
      recipientReadOrigin: string;
      recipientCertificateSha256: string;
      recipientGeneration: number;
      authority: Readonly<{ revision: number; etag: string; entrySha256: string }>;
    }>;
  }>
): RecoveryCurrentWholeDeploymentPreparation {
  const baseline = input.baseline,
    source = object(baseline.source) as unknown as ColdCurrentNativePlan['source'],
    payload = object(baseline.payload),
    slots = object(payload.slots),
    catalog = object(baseline.catalog),
    sourceSql = object(payload.sql);
  requireRecovery(input.sourceRuntime.version === 2, 'Genuine complete original V2 source FIRST required');
  const service = input.sourceRuntime.backend.service;
  requireRecovery(
    sha(originalNativeCapacityPolicyBytes(NativeCapacityStaticPolicySchema.parse(source.native.policy))) ===
      source.native.policySha256,
    'Exact independently qualified original native static policy required'
  );
  requireRecovery(
    service.machineId === source.assignment.machineId &&
      service.computerId === source.assignment.computerId &&
      service.assignmentGeneration === source.assignment.assignmentGeneration,
    'Original FIRST and execution source assignment differ'
  );
  const sourceValidated = object(input.sourceRuntime.backend.record.validated),
    normal = object(slots.normalConfiguration);
  const loadOptions = object(input.sourceRuntime.backend.record.loadOptions),
    configDirectory = '/etc/gaia-recovery/backend';
  requireRecovery(
    input.sourceRuntime.backend.record.origin === 'files' &&
      input.sourceRuntime.backend.record.factory === 'createConfigServiceFromFiles' &&
      (loadOptions.basePath === configDirectory ||
        (loadOptions.basePath === undefined &&
          input.sourceRuntime.backend.record.environment.some(
            (cell) => cell.name === 'GAIA_FRAMEWORK_CONFIG_DIR' && cell.value === configDirectory
          ))),
    'This bounded producer requires the actual original single-file normal backend configuration layout'
  );
  requireRecovery(
    sha(Buffer.from(JSON.stringify(sourceValidated))) === normal.validatedSha256,
    'SAME actual normal FIRST validated tree required'
  );
  const originals = array(slots.authorityFiles).map(sourceFile),
    byRole = (role: FileRole) => originals.filter((file) => file.role === role),
    one = (role: FileRole) => {
      const files = byRole(role);
      requireRecovery(files.length === 1, 'Exactly one actual source carrier required for ' + role);
      return files[0];
    };
  requireRecovery(
    new Set(originals.map((file) => file.filesystemUuid + file.path)).size === originals.length,
    'Complete original authority file aliases refused'
  );
  for (const [role, expected] of [
    ['agent-identity', source.identityStateSha256],
    ['agent-assignment', source.assignmentStateSha256],
    ['agent-configuration', source.configurationSha256],
    ['native-policy', source.native.policySha256],
    ['agent-service', source.native.serviceSha256]
  ] as const)
    requireRecovery(one(role).sha256 === expected, 'SAME authenticated original source carrier binding required');
  const material = newMaterials(input.materials),
    publicRaw = material.publicKey;
  requireRecovery(
    typeof publicRaw === 'string' &&
      Buffer.from(publicRaw, 'base64url').length === 32 &&
      // Captured native source identity uses UTF8 public-key TEXT; recipient signing
      // identity and the independent issuer comparisons use decoded bytes elsewhere.
      sha(Buffer.from(publicRaw, 'utf8')) !== source.publicKeySha256,
    'New recipient key must differ from source'
  );
  const machinePublic = [material.machineRawSha256, material.machineSpkiSha256];
  requireRecovery(
    array(catalog.sourceKeyInventory, 4096).every((value) => {
      const key = object(value);
      return (
        !machinePublic.includes(String(key.publicKeySha256)) &&
        key.secretMaterialSha256 !== material.machinePrivateSha256
      );
    }),
    'New recipient key must differ from every original source key domain'
  );
  const assignment = MachineAssignmentSchema.parse({
      ...source.assignment,
      assignmentGeneration: next(source.assignment.assignmentGeneration)
    }),
    epoch = next(source.credentialEpoch),
    revision = next(source.computerRevision),
    inputRoot = '/var/lib/gaia-machine-installations/' + source.native.policy.installationId + '/input',
    oldConfig = rawFile(one('agent-configuration')),
    newConfig = { ...oldConfig, endpoint: input.selection.recipientEndpoint };
  requireRecovery(
    same(oldConfig.capacity, source.policy.total) &&
      oldConfig.pendingCapacityPolicyHandoff === true &&
      oldConfig.nativeCapacityPolicySha256 === source.native.policySha256 &&
      oldConfig.guiDelivery === undefined,
    'Exact approved native-only configuration required'
  );
  requireRecovery(
    agentConfigDigest(oldConfig) === source.policy.configDigest,
    'Exact original native configuration digest required'
  );
  const policy = MachineCapacityPolicySchema.parse({
    ...source.policy,
    id: input.operationId,
    revision: 1,
    assignment,
    configDigest: agentConfigDigest(newConfig)
  });
  requireRecovery(
    policy.configDigest !== source.policy.configDigest,
    'A new pending target policy requires its exact distinct intended configuration'
  );
  const generated = new Map<FileRole, Buffer>(),
    encode = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');
  generated.set(
    'agent-identity',
    encode({ version: 1, machineId: assignment.machineId, publicKey: publicRaw, privateKey: material.privatePem })
  );
  generated.set('agent-assignment', encode(assignment));
  generated.set('agent-configuration', encode(newConfig));
  const oldService = rawFile(one('agent-service'));
  requireRecovery(
    oldService.installationId === source.native.policy.installationId &&
      same(oldService.assignment, source.assignment) &&
      oldService.configurationSha256 === source.configurationSha256,
    'Original service assignment/configuration differs'
  );
  generated.set(
    'agent-service',
    encode({
      ...oldService,
      assignment,
      publicKey: publicRaw,
      configurationSha256: sha(generated.get('agent-configuration')!)
    })
  );
  const { tls, blobKey } = material;
  const targetValidated = structuredClone(sourceValidated),
    azure = object(object(targetValidated.objectStorage).azure),
    recovery = object(azure.recoveryOwned),
    oldAzure = object(object(sourceValidated.objectStorage).azure),
    oldRecovery = object(oldAzure.recoveryOwned);
  requireRecovery(
    oldAzure.mode === 'recovery-owned' &&
      oldRecovery.role === 'source' &&
      oldAzure.accountName !== input.authority.recipientAccount &&
      typeof oldRecovery.generation === 'string' &&
      /^[1-9]\d*$/.test(oldRecovery.generation) &&
      input.authority.recipientGeneration === next(Number(oldRecovery.generation)) &&
      oldAzure.accountKey !== blobKey &&
      (oldAzure.connectionString === undefined ||
        oldAzure.connectionString === null ||
        oldAzure.connectionString === ''),
    'Exact supported source Azure mode and independently new recipient material required'
  );
  azure.accountName = input.authority.recipientAccount;
  azure.accountKey = blobKey;
  recovery.role = 'recipient';
  recovery.generation = String(input.authority.recipientGeneration);
  recovery.readOrigin = input.authority.recipientReadOrigin;
  recovery.tlsCertificate = tls.certificateChain;
  recovery.tlsPrivateKey = tls.privateKey;
  requireRecovery(
    same(backendMask(sourceValidated), backendMask(targetValidated)),
    'Only the existing seven backend field contributions may change'
  );
  requireRecovery(
    BackendConfigSchema.safeParse(targetValidated).success,
    'Intended complete recipient configuration fails the maintained schema'
  );
  // This bounded recipe supports file-based source config. Arbitrary environment
  // overrides are not silently removed or presumed to contribute no source fields.
  requireRecovery(
    input.sourceRuntime.backend.record.environment.every(
      (cell) => cell.name !== 'GAIA_CONFIG' && !cell.name.startsWith('GAIA_CONFIG_')
    ),
    'Environment configuration overlays require an original qualified contribution recipe'
  );
  generated.set('backend-configuration', encode(targetValidated));
  const preparedFiles: PreparedFile[] = [],
    append = (map: FileMap, raw: Buffer | null) => {
      const exact = ColdCurrentNativePlanSchema.shape.transformation.shape.files.element.parse(map);
      requireRecovery(
        raw === null || (raw.length === exact.target.bytes && sha(raw) === exact.target.sha256),
        'Actual prepared bytes must match exact shared map metadata'
      );
      preparedFiles.push({ map: exact, payloadBase64: raw?.toString('base64') ?? null });
    };
  const preserved = new Set<FileRole>([
    'native-policy',
    'software-selection',
    'signed-descriptor',
    'signed-signature',
    'signed-manifest',
    'installed-receipt',
    'bootstrap-state',
    'bootstrap-manifest',
    'bootstrap-receipt',
    'backend-unit',
    'backend-software'
  ]);
  one('backend-unit');
  one('backend-software');
  for (const original of originals) {
    const from = location(original),
      archive = source.data.mountpoint + '/cold-recovery-history/' + input.operationId + '/source' + original.path;
    if (preserved.has(original.role))
      append(
        { role: original.role, action: 'preserve', phase: 'offline-transform', source: from, target: { ...from } },
        null
      );
    if (original.mutable || original.role === 'native-policy')
      append(
        {
          role: original.role,
          action: 'archive',
          phase: 'offline-transform',
          source: from,
          target: { ...from, path: archive }
        },
        bytes(original.rawBase64)
      );
    const replacement = generated.get(original.role);
    if (replacement) {
      requireRecovery(byRole(original.role).length === 1, 'Replacement carrier is ambiguous');
      append(
        {
          role: original.role,
          action: 'replace',
          phase: 'offline-transform',
          source: from,
          target: { ...from, bytes: replacement.length, sha256: sha(replacement) }
        },
        replacement
      );
    } else if (original.role === 'workspace-owner') {
      const owner = rawFile(original);
      requireRecovery(
        owner.machineId === assignment.machineId &&
          owner.computerId === assignment.computerId &&
          owner.userId === assignment.userId &&
          owner.assignmentGeneration === source.assignment.assignmentGeneration,
        'Exact original workspace owner required'
      );
      const raw = encode({ ...owner, assignmentGeneration: assignment.assignmentGeneration });
      append(
        {
          role: original.role,
          action: 'replace',
          phase: 'offline-transform',
          source: from,
          target: { ...from, bytes: raw.length, sha256: sha(raw) }
        },
        raw
      );
    } else if (!original.mutable && !preserved.has(original.role))
      throw new Error('Unclassified complete source carrier');
  }
  const inputFilesystem = one('agent-configuration').filesystemUuid;
  const addCreated = (role: FileRole, path: string, value: unknown) => {
    const raw = encode(value);
    append(
      {
        role,
        action: 'create',
        phase: role === 'offline-origin' ? 'offline-origin-first' : 'offline-transform',
        source: null,
        target: {
          filesystemUuid: inputFilesystem,
          path,
          bytes: raw.length,
          sha256: sha(raw),
          uid: 0,
          gid: 0,
          mode: 0o600
        }
      },
      raw
    );
  };
  addCreated('offline-origin', inputRoot + '/cold-offline-origin.json', {
    version: 1,
    purpose: 'cold-current-native-offline-preparation',
    operationId: input.operationId,
    sourceStreamSha256: baseline.streamSha256,
    physicalManifestSha256: baseline.physicalManifestSha256,
    assignment,
    recipientPublicKeySha256: sha(Buffer.from(publicRaw, 'base64url')),
    credentialEpoch: epoch,
    offlineOnly: true,
    admissionGranted: false
  });
  addCreated('data-association', inputRoot + '/cold-data-association/' + input.operationId + '.json', {
    version: 1,
    purpose: 'cold-current-native-data-association',
    operationId: input.operationId,
    assignment,
    filesystemUuid: source.data.filesystemUuid,
    mountpoint: source.data.mountpoint,
    preservedRootSha256: source.data.preservedRootSha256,
    sourceStreamSha256: baseline.streamSha256
  });
  const absent = (role: FileRole, filesystemUuid: string, path: string, gid = 0, mode = 0o600) =>
    append(
      {
        role,
        action: 'absent-until-accepted',
        phase: 'after-acceptance',
        source: null,
        target: { filesystemUuid, path, bytes: 0, sha256: null, uid: 0, gid, mode }
      },
      null
    );
  absent('accepted-origin', inputFilesystem, inputRoot + '/cold-accepted-origin.json');
  absent(
    'pending-policy',
    source.data.filesystemUuid,
    source.data.mountpoint + '/machine-agent/machine-capacity/policy.json'
  );
  absent(
    'backend-first-receipt',
    one('backend-configuration').filesystemUuid,
    '/etc/gaia-recovery/backend/first.json',
    10001,
    0o440
  );
  const sql: PreparedSql[] = [],
    seen = new Set<string>();
  const appendRow = (relation: string, original: SourceRow, changes: Readonly<Record<string, unknown>> = {}) => {
    const key =
      String(original.row.id ?? original.row.machineId) +
      (relation === 'workspace_machine_capacity_policies' ? '/' + String(original.row.revision) : '');
    requireRecovery(
      key !== 'undefined' && !seen.has(relation + '/' + key),
      'Unique complete original SQL row required'
    );
    seen.add(relation + '/' + key);
    sql.push({ relation, key, action: Object.keys(changes).length ? 'update' : 'preserve', source: original, changes });
  };
  for (const [group, relation] of [
    ['registrations', 'workspace_machine_capacity_registrations'],
    ['policies', 'workspace_machine_capacity_policies'],
    ['credentials', 'workspace_machine_credentials'],
    ['connections', 'workspace_machine_connections'],
    ['heads', 'workspace_machine_connection_heads'],
    ['reservations', 'workspace_machine_capacity_reservations'],
    ['operations', 'workspace_machine_operations'],
    ['routed', 'workspace_machine_routed_invocations']
  ] as const) {
    for (const value of array(sourceSql[group])) appendRow(relation, row(value));
  }
  appendRow('workspace_computers', row(sourceSql.computer), {
    status: 'stopped',
    revision,
    assignmentGeneration: assignment.assignmentGeneration
  });
  appendRow('workspace_execution_machines', row(sourceSql.machine), {
    publicKey: publicRaw,
    credentialEpoch: epoch,
    assignmentGeneration: assignment.assignmentGeneration
  });
  requireRecovery(seen.size === array(sourceSql.rows).length, 'Every exact selected original SQL row must occur once');
  requireRecovery(
    !sql.some((entry) => entry.source?.row.id === input.operationId),
    'Fresh operation cannot reuse a source SQL identity'
  );
  // These are typed intended values, not invented PostgreSQL row hashes or an
  // owner-approved registration. The original R adapter must type/read them and
  // obtain the actual independent offline approval before a final map exists.
  sql.push({
    relation: 'workspace_machine_capacity_policies',
    key: input.operationId,
    action: 'insert',
    source: null,
    changes: {
      id: input.operationId,
      revision: 1,
      ...assignment,
      cpuMillis: policy.total.cpuMillis,
      memoryBytes: String(policy.total.memoryBytes),
      policy,
      digest: machineCapacityPolicyDigest(policy),
      configDigest: policy.configDigest,
      approvedSpecDigest: policy.approvedSpecDigest,
      profileId: policy.placement.profileId,
      profileRevision: policy.placement.profileRevision
    }
  });
  sql.push({
    relation: 'workspace_machine_capacity_registrations',
    key: input.operationId,
    action: 'insert',
    source: null,
    changes: { id: input.operationId, ...assignment, policyId: input.operationId, policyRevision: 1, phase: 'pending' }
  });
  sql.sort((a, b) => Buffer.compare(Buffer.from(a.relation + '/' + a.key), Buffer.from(b.relation + '/' + b.key)));
  preparedFiles.sort((a, b) =>
    Buffer.compare(
      Buffer.from(a.map.target.filesystemUuid + a.map.target.path),
      Buffer.from(b.map.target.filesystemUuid + b.map.target.path)
    )
  );
  requireRecovery(
    preparedFiles.length <= 512 &&
      new Set(preparedFiles.map((file) => file.map.target.filesystemUuid + file.map.target.path)).size ===
        preparedFiles.length,
    'Complete bounded target file intent cannot alias or truncate'
  );
  const output: RecoveryCurrentWholeDeploymentPreparation = {
    version: 1,
    profile: 'gaia-current-whole-deployment-preparation-v1',
    phase: 'deterministic-bytes-prepared-unadmitted',
    finalMapReady: false,
    operationId: input.operationId,
    sourceStreamSha256: String(baseline.streamSha256),
    physicalManifestSha256: String(baseline.physicalManifestSha256),
    sourceBaseline: baseline,
    sourceRuntime: input.sourceRuntime,
    recipient: {
      assignment,
      publicKey: publicRaw,
      credentialEpoch: epoch,
      computerRevision: revision,
      policy,
      installationId: source.native.policy.installationId
    },
    sql,
    files: preparedFiles,
    backend: {
      sourceValidatedSha256: normal.validatedSha256,
      targetIntendedValidatedSha256: sha(Buffer.from(JSON.stringify(targetValidated))),
      unchangedBackendFieldsSha256: recoveryDeploymentDigest(backendMask(sourceValidated)),
      allowedChangedFields: allowedBackendFields,
      environment: input.sourceRuntime.backend.record.environment,
      actualTargetExecutionObserved: false,
      sourceAuthority: input.authority.authority,
      recipientTlsCertificateSha256: input.authority.recipientCertificateSha256
    },
    sourceCensus: {
      sqlRows: seen.size,
      sqlSlots: array(sourceSql.rows).length,
      protectedSourceFiles: originals.length,
      protectedSourceFilesSha256: recoveryDeploymentDigest(originals),
      archivedAuthorityFiles: {
        entries: preparedFiles.filter((file) => file.map.action === 'archive').length,
        sha256: coldCurrentNativeDigest(
          preparedFiles.filter((file) => file.map.action === 'archive').map((file) => file.map.source)
        )
      },
      relationRoots: catalog.immutableRelations,
      filesystemRoots: catalog.immutableFileTrees,
      originalFileTrees: catalog.originalFileTrees,
      filesystemPartitionPolicy: catalog.filesystemPartitionPolicy,
      indices: baseline.indices,
      effects: baseline.effects,
      keyInventory: catalog.sourceKeyInventory,
      history: object(payload.native).namespaces
    },
    requiredOriginalRecipientFacts: CURRENT_WHOLE_PREPARATION_REQUIRED_FACTS
  };
  requireRecovery(
    Buffer.byteLength(JSON.stringify(output) + '\n') <= CURRENT_WHOLE_PREPARATION_MAX_BYTES,
    'Whole private preparation artifact exceeds fixed cap'
  );

  return frozen(output);
}

/** Persisted DATA decoder. Parsing cannot register original source/material
 * custody and cannot convert this deliberately incomplete object to a plan. */
export function parseCurrentWholeDeploymentPreparation(raw: Uint8Array): RecoveryCurrentWholeDeploymentPreparation {
  const bytes_ = Buffer.from(raw);
  requireRecovery(
    bytes_.length > 0 && bytes_.length <= CURRENT_WHOLE_PREPARATION_MAX_BYTES,
    'Bounded private preparation bytes required'
  );
  try {
    const value = deploymentRecord(json(bytes_, CURRENT_WHOLE_PREPARATION_MAX_BYTES), [
      'version',
      'profile',
      'phase',
      'finalMapReady',
      'operationId',
      'sourceStreamSha256',
      'physicalManifestSha256',
      'sourceBaseline',
      'sourceRuntime',
      'recipient',
      'sql',
      'files',
      'backend',
      'sourceCensus',
      'requiredOriginalRecipientFacts'
    ]);
    requireRecovery(
      value.version === 1 &&
        value.profile === 'gaia-current-whole-deployment-preparation-v1' &&
        value.phase === 'deterministic-bytes-prepared-unadmitted' &&
        value.finalMapReady === false &&
        bytes_.equals(Buffer.from(JSON.stringify(value) + '\n')),
      'Canonical incomplete preparation DATA required'
    );
    const recipient = deploymentRecord(value.recipient, [
        'assignment',
        'publicKey',
        'credentialEpoch',
        'computerRevision',
        'policy',
        'installationId'
      ]),
      assignment = MachineAssignmentSchema.parse(recipient.assignment),
      policy = MachineCapacityPolicySchema.parse(recipient.policy),
      source = object(object(value.sourceBaseline).source),
      sourceAssignment = MachineAssignmentSchema.parse(source.assignment),
      sourceEpoch = GenerationSchema.parse(source.credentialEpoch),
      sourceRevision = GenerationSchema.parse(source.computerRevision);
    requireRecovery(
      same(assignment, policy.assignment) &&
        policy.id === value.operationId &&
        policy.revision === 1 &&
        typeof recipient.publicKey === 'string' &&
        /^[A-Za-z0-9_-]{43}$/.test(recipient.publicKey) &&
        Buffer.from(recipient.publicKey, 'base64url').length === 32 &&
        Buffer.from(recipient.publicKey, 'base64url').toString('base64url') === recipient.publicKey &&
        sha(Buffer.from(recipient.publicKey, 'utf8')) !== source.publicKeySha256 &&
        recipient.installationId === object(object(source.native).policy).installationId &&
        same({ ...sourceAssignment, assignmentGeneration: next(sourceAssignment.assignmentGeneration) }, assignment) &&
        recipient.credentialEpoch === next(sourceEpoch) &&
        recipient.computerRevision === next(sourceRevision) &&
        same(value.requiredOriginalRecipientFacts, CURRENT_WHOLE_PREPARATION_REQUIRED_FACTS),
      'Exact intended recipient policy and still-required original facts differ'
    );
    for (const field of ['sourceStreamSha256', 'physicalManifestSha256']) deploymentDigest(value[field]);
    requireRecovery(
      object(value.sourceBaseline).streamSha256 === value.sourceStreamSha256 &&
        object(value.sourceBaseline).physicalManifestSha256 === value.physicalManifestSha256,
      'Complete original source bindings differ'
    );
    const files = array(value.files),
      targets = new Set<string>();
    for (const input of files) {
      const file = deploymentRecord(input, ['map', 'payloadBase64']),
        map = ColdCurrentNativePlanSchema.shape.transformation.shape.files.element.parse(file.map),
        identity = map.target.filesystemUuid + map.target.path;
      requireRecovery(!targets.has(identity), 'Duplicate intended target file');
      targets.add(identity);
      if (file.payloadBase64 !== null) {
        const payload = bytes(file.payloadBase64, CURRENT_WHOLE_PREPARATION_MAX_BYTES);
        requireRecovery(
          payload.length === map.target.bytes && sha(payload) === map.target.sha256,
          'Prepared payload differs from exact map bytes'
        );
        payload.fill(0);
      } else
        requireRecovery(
          map.action === 'preserve' || map.action === 'absent-until-accepted',
          'A written file needs its actual payload bytes'
        );
      if (map.action === 'preserve')
        requireRecovery(
          map.source !== null && same(map.source, map.target),
          'Preserved source file location/metadata cannot change'
        );
      if (map.action === 'replace')
        requireRecovery(
          map.source !== null && map.source.sha256 !== map.target.sha256,
          'Replacement must bind its exact distinct original'
        );
      if (map.action === 'archive')
        requireRecovery(
          map.source !== null &&
            same({ ...map.source, path: map.target.path }, map.target) &&
            map.target.path.startsWith(
              String(object(source.data).mountpoint) +
                '/cold-recovery-history/' +
                String(value.operationId) +
                '/source/'
            ),
          'Inactive source archive must retain exact original bytes/protection'
        );
      if (map.action === 'create') requireRecovery(map.source === null, 'Created file cannot omit an original object');
      if (['native-preparation-entered', 'native-preparation-result'].includes(map.role))
        requireRecovery(
          map.action === 'archive',
          'Actual target preparation facts must come from the later original R owner'
        );
      if (map.action === 'absent-until-accepted')
        requireRecovery(
          map.phase === 'after-acceptance' &&
            map.target.sha256 === null &&
            map.target.bytes === 0 &&
            file.payloadBase64 === null,
          'Post-A records must remain absent, never prospective bytes'
        );
    }
    const sql = array(value.sql),
      keys = new Set<string>();
    for (const input of sql) {
      const planned = deploymentRecord(input, ['relation', 'key', 'action', 'source', 'changes']),
        rowSchema = ColdCurrentNativePlanSchema.shape.transformation.shape.sql.element;
      rowSchema.shape.relation.parse(planned.relation);
      rowSchema.shape.targetKey.parse(planned.key);
      requireRecovery(
        ['preserve', 'update', 'insert'].includes(String(planned.action)),
        'Closed intended SQL action required'
      );
      const identity = String(planned.relation) + '/' + String(planned.key);
      requireRecovery(!keys.has(identity), 'Duplicate intended SQL row');
      keys.add(identity);
      const changes = object(planned.changes);
      requireRecovery(
        planned.action === 'insert' ? planned.source === null : planned.source !== null,
        'Exact original before-row presence required'
      );
      if (planned.source !== null) {
        const original = row(planned.source),
          key =
            String(original.row.id ?? original.row.machineId) +
            (planned.relation === 'workspace_machine_capacity_policies' ? '/' + String(original.row.revision) : '');
        requireRecovery(key === planned.key, 'Intended SQL key must bind the exact original raw row');
      }
      if (planned.action === 'preserve')
        requireRecovery(Object.keys(changes).length === 0, 'Preserved SQL data cannot carry changes');
      if (planned.action === 'update') {
        if (planned.relation === 'workspace_computers') {
          deploymentRecord(changes, ['status', 'revision', 'assignmentGeneration']);
          requireRecovery(
            planned.key === assignment.computerId &&
              changes.status === 'stopped' &&
              changes.revision === recipient.computerRevision,
            'Only the intended stopped current Computer may change'
          );
        } else {
          requireRecovery(
            planned.relation === 'workspace_execution_machines',
            'Only declared current owners may change'
          );
          deploymentRecord(changes, ['publicKey', 'credentialEpoch', 'assignmentGeneration']);
          requireRecovery(
            planned.key === assignment.machineId &&
              changes.publicKey === recipient.publicKey &&
              changes.credentialEpoch === recipient.credentialEpoch,
            'Only the intended current machine key/epoch may change'
          );
        }
        requireRecovery(
          changes.assignmentGeneration === assignment.assignmentGeneration,
          'Exact intended next assignment required'
        );
      }
      if (planned.action === 'insert') {
        requireRecovery(
          planned.key === value.operationId && changes.id === value.operationId,
          'Only the fresh intended operation can be inserted'
        );
        if (planned.relation === 'workspace_machine_capacity_policies') {
          deploymentRecord(changes, [
            'id',
            'revision',
            'machineId',
            'computerId',
            'userId',
            'assignmentGeneration',
            'cpuMillis',
            'memoryBytes',
            'policy',
            'digest',
            'configDigest',
            'approvedSpecDigest',
            'profileId',
            'profileRevision'
          ]);
          requireRecovery(
            same(MachineCapacityPolicySchema.parse(changes.policy), policy) &&
              changes.digest === machineCapacityPolicyDigest(policy) &&
              changes.configDigest === policy.configDigest &&
              changes.cpuMillis === policy.total.cpuMillis &&
              changes.memoryBytes === String(policy.total.memoryBytes),
            'Exact intended pending policy values required'
          );
        } else {
          requireRecovery(
            planned.relation === 'workspace_machine_capacity_registrations',
            'Only intended policy/registration can be inserted'
          );
          deploymentRecord(changes, [
            'id',
            'machineId',
            'computerId',
            'userId',
            'assignmentGeneration',
            'policyId',
            'policyRevision',
            'phase'
          ]);
          requireRecovery(
            changes.policyId === policy.id && changes.policyRevision === 1 && changes.phase === 'pending',
            'Exact intended pending registration required'
          );
        }
        requireRecovery(
          changes.machineId === assignment.machineId &&
            changes.computerId === assignment.computerId &&
            changes.userId === assignment.userId &&
            changes.assignmentGeneration === assignment.assignmentGeneration,
          'Intended pending owner fields differ'
        );
      }
    }
    requireRecovery(
      object(value.backend).actualTargetExecutionObserved === false &&
        object(value.sourceCensus).sqlRows === sql.filter((row) => object(row).source !== null).length,
      'Preparation cannot invent target execution or omit an original mapped row'
    );
    return frozen(value as unknown as RecoveryCurrentWholeDeploymentPreparation);
  } finally {
    bytes_.fill(0);
  }
}

const originalPreparations = new WeakMap<
  RecoveryCurrentWholeDeploymentPreparation,
  { loan: RecoveryOriginalCurrentSourceQ; source: RecoveryCurrentSemanticSource }
>();
const enteredOriginalPreparations = new WeakSet<RecoveryOriginalCurrentSourceQ>();
export async function prepareOriginalCurrentWholeDeployment(
  loan: RecoveryOriginalCurrentSourceQ,
  source: RecoveryCurrentSemanticSource
) {
  const host = await import('./RecoveryDeploymentHost.js'),
    observer = await import('../authority/RecoveryColdSourceObserver.js');
  await host.assertOriginalCurrentSourceQ(loan);
  requireRecovery(
    !enteredOriginalPreparations.has(loan),
    'Original whole preparation is one-shot; no replay or adoption'
  );
  enteredOriginalPreparations.add(loan);
  await observer.assertOriginalCurrentSemanticSource(source, loan);
  const current = await host.readOriginalCurrentSourceQ(loan),
    baseline = await observer.readOriginalCurrentWholeTransformBaseline(source, loan);

  return host.withOriginalCurrentWholeTransformInputs(loan, async (originals) => {
    const material = {} as Record<'recipientKey' | 'recipientTls' | 'recipientBlobKey', Buffer>;
    try {
      for (const role of ['recipientKey', 'recipientTls', 'recipientBlobKey'] as const) {
        const original = originals.materials.get(role)!;
        await assertBoundPrivateFile(original.file, original.binding);
        material[role] = await readAt(original.file, original.binding.bytes, 0);
      }
      const selected = newMaterials(material),
        sourceStorage = object(object(object(originals.sourceRuntime.backend.record.validated).objectStorage).azure),
        sourceBlobGeneration = Number(object(sourceStorage.recoveryOwned).generation);
      const authority = await host.qualifyOriginalCurrentWholeTransformMaterials(loan, {
        machinePublicKeySha256: selected.machineRawSha256,
        machinePrivateKey: selected.privatePem,
        sourceBlobGeneration,
        tlsCertificate: selected.tls.certificateChain,
        tlsPrivateKey: selected.tls.privateKey,
        blobKeyMaterialSha256: selected.blobKeyMaterialSha256,
        sourceKeys: array(object(baseline.catalog).sourceKeyInventory, 4096).map((value) => {
          const key = object(value);
          return {
            publicKeySha256: key.publicKeySha256 === null ? null : deploymentDigest(key.publicKeySha256),
            secretMaterialSha256: key.secretMaterialSha256 === null ? null : deploymentDigest(key.secretMaterialSha256)
          };
        }),
        sourceAssignmentGeneration: source.source.assignment.assignmentGeneration
      });
      const prepared = deriveCurrentWholeDeploymentPreparation({
        operationId: current.selection.instruction.operationId,
        baseline,
        sourceRuntime: originals.sourceRuntime,
        selection: originals.selection,
        materials: material,
        authority
      });
      const raw = Buffer.from(JSON.stringify(prepared) + '\n');
      let result: RecoveryCurrentWholeDeploymentPreparation;
      try {
        result = parseCurrentWholeDeploymentPreparation(raw);
      } finally {
        raw.fill(0);
      }
      originalPreparations.set(result, { loan, source });
      await assertOriginalCurrentWholeDeploymentPreparation(result, loan);
      return host.withOriginalCurrentSourceQCatalog(loan, (catalog) =>
        catalog.publishOriginalCurrentWholeDeploymentPreparation(loan, result)
      );
    } finally {
      Object.values(material).forEach((raw) => raw.fill(0));
    }
  });
}

export async function assertOriginalCurrentWholeDeploymentPreparation(
  value: RecoveryCurrentWholeDeploymentPreparation,
  loan: RecoveryOriginalCurrentSourceQ
): Promise<void> {
  const original = originalPreparations.get(value);
  requireRecovery(original && original.loan === loan, 'SAME original private whole-preparation before getters');
  const host = await import('./RecoveryDeploymentHost.js'),
    observer = await import('../authority/RecoveryColdSourceObserver.js');
  await host.assertOriginalCurrentSourceQ(loan);
  await observer.assertOriginalCurrentSemanticSource(original.source, loan);
  requireRecovery(
    value.finalMapReady === false && value.phase === 'deterministic-bytes-prepared-unadmitted',
    'Preparation cannot claim final transformation or admission'
  );
}
