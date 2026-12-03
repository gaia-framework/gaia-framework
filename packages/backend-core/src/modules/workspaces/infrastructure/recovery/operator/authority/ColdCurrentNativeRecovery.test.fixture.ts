import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import {
  MachineCapacityPolicySchema,
  NativeCapacityStaticPolicySchema,
  originalNativeCapacityPolicyBytes,
  machineCapacityPolicyDigest,
  ColdCurrentNativePlanSchema,
  ColdCurrentNativeCompletionSchema,
  ColdCurrentNativeAuthorityReadbackSchema,
  coldCurrentNativeDigest as digest,
  coldCurrentNativeCompletionSigningBytes,
  coldCurrentNativeAcceptedRecordBytes,
  type ColdCurrentNativePlan,
  ColdCurrentNativeReadbackSchema,
  type ColdCurrentNativeReadback
} from '@gaia-framework/workspace-machine-protocol';

export const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
export const hash = (text: string) => createHash('sha256').update(text).digest('hex');
export function fixture() {
  const issuer = generateKeyPairSync('ed25519'),
    recipient = generateKeyPairSync('ed25519');
  const issuerPublicKey = String(issuer.publicKey.export({ format: 'jwk' }).x),
    recipientPublicKey = String(recipient.publicKey.export({ format: 'jwk' }).x);
  const assignment = { machineId: id(2), computerId: id(3), userId: 'owner', assignmentGeneration: 1 };
  const policy = MachineCapacityPolicySchema.parse({
    version: 1,
    id: id(4),
    revision: 1,
    assignment,
    configDigest: hash('source-config'),
    total: { cpuMillis: 2000, memoryBytes: 2147483648 },
    placement: { profileId: 'native', profileRevision: 'qualified' },
    approvedSpecDigest: hash('spec')
  });
  const software = {
    releaseId: id(5),
    manifestSha256: hash('manifest'),
    descriptorSha256: hash('descriptor'),
    signatureSha256: hash('signature'),
    signingPublicKeySha256: hash('publisher'),
    selectionSha256: hash('source-selection'),
    bootstrapStateSha256: hash('bootstrap-state'),
    bootstrapManifestSha256: hash('bootstrap-manifest'),
    installationReceiptSha256: hash('installed'),
    bootstrapReceiptSha256: hash('bootstrap-receipt')
  };
  const nativePolicy = NativeCapacityStaticPolicySchema.parse({
    version: 1,
    profile: 'linux-native-cgroup2-systemd-docker-v1',
    installationId: id(6),
    total: policy.total,
    hostReserve: { cpuMillis: 1000, memoryBytes: 1073741824 },
    build: {
      kernelRelease: '6.8.0-test',
      kernelImageSha256: hash('kernel'),
      systemdVersion: '255',
      systemdExecutableSha256: hash('systemd'),
      dockerVersion: '29.1.3',
      dockerExecutableSha256: hash('docker'),
      containerdExecutableSha256: hash('containerd'),
      runcExecutableSha256: hash('runc'),
      nodeExecutableSha256: hash('node'),
      agentReleaseSha256: software.manifestSha256,
      sliceTemplateSha256: hash('slice'),
      daemonConfigurationSha256: hash('daemon'),
      independentlyQualifiedNativeProfileSha256: hash('qualification')
    },
    domain: {
      cgroupVersion: 2,
      cgroupDriver: 'systemd',
      sliceUnit: 'gaiaworkloads.slice',
      cpuPeriodMicros: 100000,
      memorySwapMax: '0',
      pidsMax: 4096
    }
  });
  const operationId = id(1),
    native = {
      policy: nativePolicy,
      policySha256: createHash('sha256').update(originalNativeCapacityPolicyBytes(nativePolicy)).digest('hex'),
      preparationEnteredSha256: hash('old-prep-entered'),
      preparationSha256: hash('old-prep'),
      serviceSha256: hash('old-service'),
      qualifiedPlatformSha256: hash('qualification'),
      supervisorImageSha256: hash('supervisor'),
      workloadImageSha256: hash('workload')
    };
  const source = {
    assignment,
    bootId: id(19),
    publicKeySha256: hash('old-key'),
    credentialEpoch: 1,
    computerRevision: 1,
    policy,
    registrationId: policy.id,
    registrationRowSha256: hash('old-registration'),
    identityStateSha256: hash('old-identity'),
    assignmentStateSha256: hash('old-assignment'),
    configurationSha256: hash('old-config-bytes'),
    software,
    native,
    data: { filesystemUuid: id(7), mountpoint: '/srv/gaia-data', preservedRootSha256: hash('complete-data-root') }
  };
  const targetPolicy = MachineCapacityPolicySchema.parse({
    ...policy,
    id: operationId,
    assignment: { ...assignment, assignmentGeneration: 2 },
    configDigest: hash('new-config')
  });
  const nextNativePolicy = nativePolicy;
  const target = {
    recipientId: id(8),
    hostUuid: id(9),
    vmIds: [id(10)],
    bootId: id(20),
    principalPurpose: 'recipient-backend',
    principalCertificateSha256: hash('recipient-principal'),
    keyPossessionProofSha256: hash('key-proof'),
    enrollmentRequestSha256: hash('request'),
    cleanRecipientQualificationSha256: hash('clean-recipient'),
    importEvidenceSha256: hash('import'),
    publicKey: recipientPublicKey,
    credentialEpoch: 2,
    assignment: targetPolicy.assignment,
    computerRevision: 2,
    policy: targetPolicy,
    registrationId: operationId,
    identityStateSha256: hash('new-identity'),
    assignmentStateSha256: hash('new-assignment'),
    configurationSha256: hash('new-config-bytes'),
    software,
    native: {
      ...native,
      policy: nextNativePolicy,
      policySha256: createHash('sha256').update(originalNativeCapacityPolicyBytes(nextNativePolicy)).digest('hex'),
      preparationEnteredSha256: hash('new-prep-entered'),
      preparationSha256: hash('new-prep'),
      serviceSha256: hash('new-service')
    },
    data: { ...source.data }
  };
  const sql = [
    {
      relation: 'workspace_computers',
      sourceKey: assignment.computerId,
      targetKey: assignment.computerId,
      sourceRowSha256: hash('old-computer'),
      targetRowSha256: hash('new-computer'),
      disposition: 'computer-stopped'
    },
    {
      relation: 'workspace_execution_machines',
      sourceKey: assignment.machineId,
      targetKey: assignment.machineId,
      sourceRowSha256: hash('old-machine'),
      targetRowSha256: hash('new-machine'),
      disposition: 'machine-new-key'
    },
    {
      relation: 'workspace_machine_capacity_policies',
      sourceKey: null,
      targetKey: operationId,
      sourceRowSha256: null,
      targetRowSha256: hash('new-policy'),
      disposition: 'policy-pending'
    },
    {
      relation: 'workspace_machine_capacity_policies',
      sourceKey: policy.id,
      targetKey: policy.id,
      sourceRowSha256: hash('old-policy'),
      targetRowSha256: hash('old-policy'),
      disposition: 'preserve'
    },
    {
      relation: 'workspace_machine_capacity_registrations',
      sourceKey: null,
      targetKey: operationId,
      sourceRowSha256: null,
      targetRowSha256: hash('new-registration'),
      disposition: 'registration-pending'
    },
    {
      relation: 'workspace_machine_capacity_registrations',
      sourceKey: policy.id,
      targetKey: policy.id,
      sourceRowSha256: source.registrationRowSha256,
      targetRowSha256: source.registrationRowSha256,
      disposition: 'preserve'
    },
    {
      relation: 'workspace_machine_credentials',
      sourceKey: id(11),
      targetKey: id(11),
      sourceRowSha256: hash('old-credential'),
      targetRowSha256: hash('old-credential'),
      disposition: 'credential-retired'
    },
    {
      relation: 'workspace_machine_connections',
      sourceKey: id(12),
      targetKey: id(12),
      sourceRowSha256: hash('old-connection'),
      targetRowSha256: hash('old-connection'),
      disposition: 'connection-closed'
    },
    {
      relation: 'workspace_machine_connection_heads',
      sourceKey: assignment.machineId,
      targetKey: assignment.machineId,
      sourceRowSha256: hash('old-head'),
      targetRowSha256: hash('old-head'),
      disposition: 'head-sealed'
    },
    {
      relation: 'workspace_machine_capacity_reservations',
      sourceKey: id(13),
      targetKey: id(13),
      sourceRowSha256: hash('held'),
      targetRowSha256: hash('held'),
      disposition: 'writer-retired'
    },
    {
      relation: 'workspace_machine_routed_invocations',
      sourceKey: id(14),
      targetKey: id(14),
      sourceRowSha256: hash('unknown-history'),
      targetRowSha256: hash('unknown-history'),
      disposition: 'preserve'
    }
  ].sort((a, b) =>
    Buffer.compare(Buffer.from(a.relation + '/' + a.targetKey), Buffer.from(b.relation + '/' + b.targetKey))
  );
  const backend = (prefix: string) => ({
    configurationSha256: hash(prefix + '-backend-config'),
    executionSha256: hash(prefix + '-execution'),
    authorityInstallationSha256: hash(prefix + '-authority'),
    validatedConfigurationSha256: hash(prefix + '-validated'),
    environmentSha256: hash(prefix + '-environment'),
    unitSha256: hash('backend-unit'),
    softwareSha256: hash('backend-software'),
    tlsCertificateSha256: hash(prefix + '-tls-cert'),
    tlsPrivateKeyMaterialSha256: hash(prefix + '-tls-key'),
    blobCredentialMaterialSha256: hash(prefix + '-blob-key')
  });
  const sourceBackend = backend('source'),
    targetBackend = backend('target'),
    priorCatalog = { revision: 7, etag: '"prior"', entrySha256: hash('prior-authority-raw') };
  const deployment = {
    wholeTransformArtifact: { bytes: 1, sha256: hash('complete-private-whole-transform') },
    originalFileTreesSha256: hash('original-trees'),
    filesystemPartitionPolicySha256: hash('partitions'),
    sourceBaselineSha256: hash('baseline'),
    sourceProjectionSha256: hash('projection'),
    normalConfigurationRecipeSha256: hash('normal-render-recipe'),
    environmentRecipeSha256: hash('env-recipe'),
    enginePreparationSha256: hash('engines'),
    associationReceiptSha256: hash('new-association'),
    sourceBackend,
    targetBackend,
    backendFields: [
      'objectStorage.azure.accountKey',
      'objectStorage.azure.accountName',
      'objectStorage.azure.recoveryOwned.generation',
      'objectStorage.azure.recoveryOwned.readOrigin',
      'objectStorage.azure.recoveryOwned.role',
      'objectStorage.azure.recoveryOwned.tlsCertificate',
      'objectStorage.azure.recoveryOwned.tlsPrivateKey'
    ].map((path) => ({ path, sourceValueSha256: hash('old-' + path), targetValueSha256: hash('new-' + path) })),
    unchangedBackendFieldsSha256: hash('all-other-effective-config-fields'),
    embeddedMaterials: [
      ['recipient-tls-certificate', 'backend-authority', 'tls.cert', targetBackend.tlsCertificateSha256],
      [
        'recipient-tls-certificate',
        'backend-configuration',
        'objectStorage.azure.recoveryOwned.tlsCertificate',
        targetBackend.tlsCertificateSha256
      ],
      ['recipient-tls-private-key', 'backend-authority', 'tls.key', targetBackend.tlsPrivateKeyMaterialSha256],
      [
        'recipient-tls-private-key',
        'backend-configuration',
        'objectStorage.azure.recoveryOwned.tlsPrivateKey',
        targetBackend.tlsPrivateKeyMaterialSha256
      ],
      [
        'normal-blob-credential',
        'backend-configuration',
        'objectStorage.azure.accountKey',
        targetBackend.blobCredentialMaterialSha256
      ]
    ].map(([purpose, carrierRole, jsonPath, sha256]) => ({ purpose, carrierRole, jsonPath, sha256 })),
    sourceAuthorityRoles: [
      'agent-identity',
      'agent-assignment',
      'agent-configuration',
      'native-policy',
      'native-preparation-entered',
      'native-preparation-result',
      'agent-service',
      'backend-configuration',
      'backend-execution',
      'backend-authority',
      'source-operation-history',
      'source-capacity-history'
    ].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
    originalAuthorityBlobRawSha256: priorCatalog.entrySha256
  };
  type Entry = {
    role: string;
    action: string;
    phase: string;
    source: {
      filesystemUuid: string;
      path: string;
      sha256: string;
      bytes: number;
      uid: number;
      gid: number;
      mode: number;
    } | null;
    target: {
      filesystemUuid: string;
      path: string;
      sha256: string | null;
      bytes: number;
      uid: number;
      gid: number;
      mode: number;
    };
  };
  const files: Entry[] = [],
    location = (path: string, sha256: string) => ({
      filesystemUuid: source.data.filesystemUuid,
      path,
      bytes: 1,
      uid: 0,
      gid: 0,
      mode: 0o400,
      sha256
    });
  const sourceInput = '/var/lib/gaia-machine-installations/' + source.native.policy.installationId + '/input';
  const targetInput = '/var/lib/gaia-machine-installations/' + target.native.policy.installationId + '/input';
  const changed = (role: string, path: string, oldSha: string, newSha: string, targetPath = path) =>
    files.push({
      role,
      action: 'replace',
      phase: 'offline-transform',
      source: location(path, oldSha),
      target: location(targetPath, newSha)
    });
  changed(
    'agent-identity',
    source.data.mountpoint + '/machine-agent/identity/machine.json',
    source.identityStateSha256,
    target.identityStateSha256
  );
  changed(
    'agent-assignment',
    source.data.mountpoint + '/machine-agent/identity/assignment.json',
    source.assignmentStateSha256,
    target.assignmentStateSha256
  );
  changed(
    'agent-configuration',
    sourceInput + '/config.json',
    source.configurationSha256,
    target.configurationSha256,
    targetInput + '/config.json'
  );
  files.push({
    role: 'native-policy',
    action: 'preserve',
    phase: 'offline-transform',
    source: location(sourceInput + '/native-capacity.json', source.native.policySha256),
    target: location(targetInput + '/native-capacity.json', target.native.policySha256)
  });
  changed(
    'native-preparation-entered',
    sourceInput + '/native-capacity-preparation-entered.json',
    source.native.preparationEnteredSha256,
    target.native.preparationEnteredSha256,
    targetInput + '/native-capacity-preparation-entered.json'
  );
  changed(
    'native-preparation-result',
    sourceInput + '/native-capacity-prepared.json',
    source.native.preparationSha256,
    target.native.preparationSha256,
    targetInput + '/native-capacity-prepared.json'
  );
  changed(
    'agent-service',
    sourceInput + '/service.json',
    source.native.serviceSha256,
    target.native.serviceSha256,
    targetInput + '/service.json'
  );
  changed(
    'backend-configuration',
    '/etc/gaia-recovery/backend/config.yaml',
    sourceBackend.configurationSha256,
    targetBackend.configurationSha256
  );
  changed(
    'backend-execution',
    '/etc/gaia-recovery/backend/execution.json',
    sourceBackend.executionSha256,
    targetBackend.executionSha256
  );
  changed(
    'backend-authority',
    '/etc/gaia/recovery-owned-machine-authority.json',
    sourceBackend.authorityInstallationSha256,
    targetBackend.authorityInstallationSha256
  );
  const authorityCarrier = files.find((row) => row.role === 'backend-authority')!;
  authorityCarrier.source!.gid = authorityCarrier.target.gid = 10001;
  authorityCarrier.source!.mode = authorityCarrier.target.mode = 0o440;
  const sourceHistory = location(
    source.data.mountpoint + '/machine-agent/state/operations.json',
    hash('complete-unknown-history')
  );
  for (const row of [
    ...files,
    { role: 'source-operation-history', source: sourceHistory },
    {
      role: 'source-capacity-history',
      source: location(
        source.data.mountpoint + '/machine-agent/machine-capacity/policy.json',
        machineCapacityPolicyDigest(policy)
      )
    }
  ])
    files.push({
      role: row.role,
      action: 'archive',
      phase: 'offline-transform',
      source: row.source,
      target: {
        ...row.source!,
        path: source.data.mountpoint + '/cold-recovery-history/' + operationId + '/source' + row.source!.path
      }
    });
  const add = (role: string, path: string, sha256: string, action = 'preserve', phase = 'offline-transform') => {
    const value = location(path, sha256);
    files.push({ role, action, phase, source: action === 'preserve' ? value : null, target: value });
  };
  for (const [role, value] of [
    ['software-selection', software.selectionSha256],
    ['signed-descriptor', software.descriptorSha256],
    ['signed-signature', software.signatureSha256],
    ['signed-manifest', software.manifestSha256],
    ['installed-receipt', software.installationReceiptSha256],
    ['bootstrap-state', software.bootstrapStateSha256],
    ['bootstrap-manifest', software.bootstrapManifestSha256],
    ['bootstrap-receipt', software.bootstrapReceiptSha256],
    ['backend-unit', targetBackend.unitSha256],
    ['backend-software', targetBackend.softwareSha256]
  ] as const)
    add(role, '/opt/gaia/qualified/' + role + '.json', value);
  for (const role of [
    'workspace-owner',
    'workspace-history',
    'engine-operational',
    'postgres-configuration',
    'redis-payload',
    'blob-payload'
  ])
    add(role, source.data.mountpoint + '/retained/' + role + '.json', hash(role));
  add(
    'offline-origin',
    targetInput + '/cold-offline-origin.json',
    hash('offline-origin'),
    'create',
    'offline-origin-first'
  );
  add(
    'data-association',
    targetInput + '/cold-data-association/' + operationId + '.json',
    deployment.associationReceiptSha256,
    'create'
  );
  const acceptanceFiles = {
    'accepted-origin': targetInput + '/cold-accepted-origin.json',
    'pending-policy': source.data.mountpoint + '/machine-agent/machine-capacity/policy.json',
    'backend-first-receipt': '/etc/gaia/cold-current/' + operationId + '/backend-first-receipt.json'
  };
  for (const [role, path] of Object.entries(acceptanceFiles)) {
    files.push({
      role,
      action: 'absent-until-accepted',
      phase: 'after-acceptance',
      source: null,
      target: { ...location(path, hash(role)), sha256: null, bytes: 0 }
    });
  }
  files.sort((a, b) =>
    Buffer.compare(
      Buffer.from(a.target.filesystemUuid + a.target.path),
      Buffer.from(b.target.filesystemUuid + b.target.path)
    )
  );
  const root = { entries: 1, sha256: hash('untouched') },
    transformation = {
      sourceSqlCatalogSha256: '',
      targetSqlCatalogSha256: '',
      sourceFilesystemCatalogSha256: '',
      targetFilesystemCatalogSha256: '',
      unchangedSql: root,
      unchangedFilesystem: root,
      sql,
      files,
      sourceCredentialRows: 1,
      sourceConnectionRows: 1,
      sourceConnectionHeadRows: 1,
      sourceHeldWriterRows: 1,
      sourceAuthorityFiles: files.filter((row) => row.action === 'archive').length,
      retainedHistorySha256: hash('final-history')
    };
  transformation.sourceSqlCatalogSha256 = digest({
    unchanged: root,
    transformed: sql
      .filter((row) => row.sourceKey !== null)
      .map((row) => ({ relation: row.relation, key: row.sourceKey, sha256: row.sourceRowSha256 }))
  });
  transformation.targetSqlCatalogSha256 = digest({
    unchanged: root,
    transformed: sql.map((row) => ({ relation: row.relation, key: row.targetKey, sha256: row.targetRowSha256 }))
  });
  const oldFiles = [
    ...new Map(
      files
        .filter((row) => row.source !== null)
        .map((row) => [row.source!.filesystemUuid + row.source!.path, row.source!])
    ).values()
  ].sort((a, b) => Buffer.compare(Buffer.from(a.filesystemUuid + a.path), Buffer.from(b.filesystemUuid + b.path)));
  transformation.sourceFilesystemCatalogSha256 = digest({ unchanged: root, transformed: oldFiles });
  transformation.targetFilesystemCatalogSha256 = digest({
    unchanged: root,
    transformed: files.filter((row) => row.action !== 'absent-until-accepted').map((row) => row.target)
  });
  const inventory = (kind: string) => ({
    entries: 1,
    sha256: digest(
      sql.filter((row) => row.disposition === kind).map((row) => ({ key: row.sourceKey, sha256: row.sourceRowSha256 }))
    )
  });
  const plan = ColdCurrentNativePlanSchema.parse({
    version: 1,
    profile: 'gaia-cold-current-native-transformation-v1',
    operationId,
    authority: {
      deploymentId: id(15),
      enrollmentId: id(16),
      enrollmentSha256: hash('enrollment'),
      sourceRuntimeEnrollmentSha256: hash('FIRST'),
      issuerPublicKeySha256: createHash('sha256').update(Buffer.from(issuerPublicKey, 'base64url')).digest('hex'),
      priorCatalog
    },
    source,
    target,
    deployment,
    backup: {
      backupId: id(17),
      capturedAt: '2026-11-16T01:00:00.000Z',
      consistentCutSha256: hash('backup-cut'),
      encryptedArtifactSha256: hash('encrypted'),
      authenticatedManifestSha256: hash('authenticated-manifest'),
      components: ['machine-data', 'application-db', 'redis', 'backend-configuration', 'blobs'].map((role) => ({
        role,
        bytes: 1,
        sha256: hash(role)
      })),
      sqlCatalog: {
        entries: root.entries + sql.filter((row) => row.sourceKey !== null).length,
        sha256: transformation.sourceSqlCatalogSha256
      },
      filesystemCatalog: {
        entries: root.entries + oldFiles.length,
        sha256: transformation.sourceFilesystemCatalogSha256
      },
      writers: root,
      effects: root,
      history: root,
      credentialRows: inventory('credential-retired'),
      connectionRows: inventory('connection-closed'),
      connectionHeadRows: inventory('head-sealed'),
      heldWriterRows: inventory('writer-retired'),
      authorityFiles: {
        entries: files.filter((row) => row.action === 'archive').length,
        sha256: digest(files.filter((row) => row.action === 'archive').map((row) => row.source))
      }
    },
    retirement: {
      retirementId: id(18),
      completedAt: '2026-11-16T01:01:00.000Z',
      backupCutSha256: hash('backup-cut'),
      finalCutSha256: hash('final-cut'),
      writers: root,
      effects: root,
      history: { entries: 1, sha256: hash('final-history') },
      sourcePhysicalRetirementSha256: hash('physical'),
      originalOwnersClosedSha256: hash('all-original-closed'),
      acceptedRetirementCatalog: { revision: 6, etag: '"retired"', entrySha256: hash('retired') }
    },
    transformation
  });

  return { plan, issuer, issuerPublicKey };
}

export function readback(p: ColdCurrentNativePlan, target: boolean): ColdCurrentNativeReadback {
  const sql = new Map<string, { relation: string; key: string; sha256: string | null }>();
  for (const row of p.transformation.sql) {
    if (row.sourceKey !== null)
      sql.set(row.relation + '/' + row.sourceKey, {
        relation: row.relation,
        key: row.sourceKey,
        sha256: target && row.sourceKey !== row.targetKey ? null : row.sourceRowSha256
      });
    const previousDigest = row.sourceKey === row.targetKey ? row.sourceRowSha256 : null;
    sql.set(row.relation + '/' + row.targetKey, {
      relation: row.relation,
      key: row.targetKey,
      sha256: target ? row.targetRowSha256 : previousDigest
    });
  }
  const files = new Map<string, ColdCurrentNativeReadback['files'][number]>(),
    absent = (f: ColdCurrentNativePlan['transformation']['files'][number]['target']) => ({
      filesystemUuid: f.filesystemUuid,
      path: f.path,
      sha256: null,
      bytes: null,
      uid: null,
      gid: null,
      mode: null
    });
  for (const row of p.transformation.files)
    if (row.source)
      files.set(row.source.filesystemUuid + row.source.path, target ? absent(row.source) : { ...row.source });
  for (const row of p.transformation.files) {
    const key = row.target.filesystemUuid + row.target.path;
    if (!target) files.set(key, files.get(key) ?? absent(row.target));
    else files.set(key, row.action === 'absent-until-accepted' ? absent(row.target) : { ...row.target });
  }

  return ColdCurrentNativeReadbackSchema.parse({
    unchangedSql: p.transformation.unchangedSql,
    unchangedFilesystem: p.transformation.unchangedFilesystem,
    sql: [...sql.values()].sort((a, b) =>
      Buffer.compare(Buffer.from(a.relation + '/' + a.key), Buffer.from(b.relation + '/' + b.key))
    ),
    files: [...files.values()].sort((a, b) =>
      Buffer.compare(Buffer.from(a.filesystemUuid + a.path), Buffer.from(b.filesystemUuid + b.path))
    ),
    targetAuthority: target
      ? {
          assignment: p.target.assignment,
          bootId: p.target.bootId,
          publicKeySha256: createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex'),
          registrationId: p.target.registrationId,
          policySha256: machineCapacityPolicyDigest(p.target.policy),
          preparationSha256: p.target.native.preparationSha256,
          softwareSha256: digest(p.target.software),
          dataSha256: digest(p.target.data),
          liveSourceCredentials: 0,
          openSourceConnections: 0,
          dispatchableSourceHeads: 0,
          heldSourceWriters: 0,
          policyPhase: 'pending-unreconciled',
          admissionGranted: false
        }
      : null
  });
}

export function acceptance(f: ReturnType<typeof fixture>, observation: ColdCurrentNativeReadback) {
  const p = f.plan,
    completion = ColdCurrentNativeCompletionSchema.parse({
      version: 1,
      profile: 'gaia-cold-current-native-accepted-completion-v1',
      phase: 'accepted-pending-native-publication',
      operationId: p.operationId,
      deploymentId: p.authority.deploymentId,
      enrollmentId: p.authority.enrollmentId,
      enrollmentSha256: p.authority.enrollmentSha256,
      recipientId: p.target.recipientId,
      recipientPrincipalCertificateSha256: p.target.principalCertificateSha256,
      recipientPublicKeySha256: createHash('sha256').update(Buffer.from(p.target.publicKey, 'base64url')).digest('hex'),
      assignment: p.target.assignment,
      planSha256: digest(p),
      backupCutSha256: p.backup.consistentCutSha256,
      finalRetirementSha256: digest(p.retirement),
      transformationSha256: digest(p.transformation),
      targetReadbackSha256: digest(observation),
      registrationId: p.target.registrationId,
      policySha256: machineCapacityPolicyDigest(p.target.policy),
      preparationSha256: p.target.native.preparationSha256,
      softwareSha256: digest(p.target.software),
      dataSha256: digest(p.target.data),
      priorCatalog: p.authority.priorCatalog,
      acceptedCatalog: { revision: 8, etag: '"accepted"', entrySha256: hash('accepted-entry') },
      acceptedAt: '2026-11-16T01:02:00.000Z'
    });
  completion.acceptedCatalog.entrySha256 = createHash('sha256')
    .update(coldCurrentNativeAcceptedRecordBytes(completion))
    .digest('hex');
  const signed = {
    completion,
    signature: sign(null, coldCurrentNativeCompletionSigningBytes(completion), f.issuer.privateKey).toString(
      'base64url'
    )
  };
  const currentA = ColdCurrentNativeAuthorityReadbackSchema.parse({
    deploymentId: p.authority.deploymentId,
    enrollmentId: p.authority.enrollmentId,
    enrollmentSha256: p.authority.enrollmentSha256,
    issuerPublicKey: f.issuerPublicKey,
    operationId: p.operationId,
    recipientId: p.target.recipientId,
    principalCertificateSha256: p.target.principalCertificateSha256,
    currentCatalog: completion.acceptedCatalog,
    signedCompletionSha256: digest(signed)
  });

  return { signed, currentA };
}
