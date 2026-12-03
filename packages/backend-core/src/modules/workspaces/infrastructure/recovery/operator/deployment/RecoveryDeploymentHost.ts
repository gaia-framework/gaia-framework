import { createHash } from 'node:crypto';
import { parseBackendConfigurationObservationRecord } from '../../../../../../config/config.js';
import { requireRecovery } from '../catalog/RecoveryCoordinator.js';
import {
  recoveryDeploymentDigest,
  parseRecoveryColdAuthorityProtectedInput,
  parseRecoveryColdNormalQualificationInputReference,
  deploymentRecord,
  deploymentDigest,
  deploymentUuid,
  type RecoveryColdEnrollment,
  type RecoveryColdSourceRuntimeRecord as RecoveryColdOriginalSourceRuntimeRecord,
  type RecoveryColdOriginalSourceRuntimeRecordV1,
  type RecoveryColdOriginalSourceRuntimeRecordV2,
  type RecoveryColdSourceRuntimeRecord,
  type RecoveryColdSourceFilesystemNamespace,
  type RecoveryColdSourceServiceIdentity,
  type RecoveryColdApprovedPostgresFile,
  type RecoveryColdApprovedPostgresDirectory,
  type RecoveryColdApprovedPostgresInclude,
  parseCurrentColdEnrollment,
  assertCurrentColdPlanEnrollment,
  verifyOriginalCurrentSourceEnrollment,
  type CurrentColdEnrollment,
  parseCurrentColdAuthorityStartup,
  type CurrentColdAuthorityStartup,
  type CurrentColdInputReference,
  parseRecoveryColdEnrollmentStatic,
  type RecoveryColdEnrollmentStatic,
  type RecoveryColdIssuerBootstrapEnrollmentV2,
  type RecoveryColdProtectedInput,
  type RecoveryColdAuthorityProtectedInput,
  parseCurrentColdCaptureInstruction,
  type CurrentColdCaptureInstruction
} from './RecoveryDeploymentPlan.js';
import {
  coldSourceExecutionContextBytes,
  verifyColdConfigurationIssuerMessageV2
} from '@gaia-framework/workspace-machine-protocol';
import {
  parseColdCurrentNativePlanBytes,
  type ColdCurrentNativePlan
} from '@gaia-framework/workspace-machine-protocol';
import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, realpath, link, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  bindPrivateFile,
  assertBoundPrivateFile,
  readAt,
  assertRecoveryDirectory,
  recoveryDirectoryPath,
  listRecoveryDirectory,
  writeAll,
  type RecoveryHeldDirectory,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';
/* Original FIRST/PostgreSQL provenance codecs only. No parsed DATA mints original source/target custody. */

/** Data-only original namespace codec. Actual source-layout/held-filesystem membership is checked by native. */
export function parseOriginalColdFilesystemNamespace(input: unknown): Readonly<RecoveryColdSourceFilesystemNamespace> {
  const r = deploymentRecord(input, ['profile', 'mountNamespaceId', 'bindings']);
  requireRecovery(
    r.profile === 'gaia-original-source-filesystem-namespace-v1' &&
      typeof r.mountNamespaceId === 'string' &&
      /^mnt:\[[1-9]\d{0,29}\]$/.test(r.mountNamespaceId) &&
      Array.isArray(r.bindings) &&
      r.bindings.length > 0 &&
      r.bindings.length <= 128,
    'Complete bounded original H filesystem namespace required'
  );
  const path = (value: unknown, absolute: boolean): string => {
    requireRecovery(
      // eslint-disable-next-line no-control-regex -- Reject control characters in protected paths.
      typeof value === 'string' && Buffer.byteLength(value) <= 4096 && !/[\x00-\x1f\x7f\\]/.test(value),
      'Canonical original filesystem path required'
    );
    if (absolute) {
      requireRecovery(value.startsWith('/'), 'Original H prefix must be absolute');
      if (value === '/') return value;
    } else if (value === '') return value;
    const parts = (absolute ? value.slice(1) : value).split('/');
    requireRecovery(
      parts.every((part) => part !== '' && part !== '.' && part !== '..') && (absolute || !value.startsWith('/')),
      'Original namespace alias/traversal refused'
    );
    return value;
  };
  const bindings = r.bindings.map((value) => {
    const b = deploymentRecord(value, ['originalPrefix', 'rootOrdinal', 'relativePrefix', 'filesystemUuid']);
    requireRecovery(
      typeof b.rootOrdinal === 'number' &&
        Number.isSafeInteger(b.rootOrdinal) &&
        b.rootOrdinal >= 0 &&
        b.rootOrdinal < 16,
      'Actual selected original filesystem-root ordinal required'
    );
    return Object.freeze({
      originalPrefix: path(b.originalPrefix, true),
      rootOrdinal: b.rootOrdinal,
      relativePrefix: path(b.relativePrefix, false),
      filesystemUuid: deploymentUuid(b.filesystemUuid)
    });
  });
  const names = bindings.map((b) => b.originalPrefix);
  requireRecovery(
    new Set(names).size === names.length &&
      [...names]
        .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
        .every((name, index) => name === names[index]),
    'Original H namespace mappings must be complete, unique and byte-ordered'
  );

  return Object.freeze({
    profile: 'gaia-original-source-filesystem-namespace-v1',
    mountNamespaceId: r.mountNamespaceId,
    bindings: Object.freeze(bindings)
  });
}

/** Independent expected ORIGINAL source record codec. Actual A-current/FD/native approval is separate;
 * this function neither qualifies configuration nor mints a source-runtime loan. */
export function parseOriginalColdSourceRuntimeInputBytes(
  bytes: Buffer,
  enrollment: Readonly<{
    deploymentId: string;
    sourceVm: Pick<RecoveryColdEnrollment['sourceVm'], 'vmId'>;
    trustedObserver: Pick<RecoveryColdEnrollment['trustedObserver'], 'toolProfileSha256' | 'schemaProfileSha256'>;
  }>
): Readonly<RecoveryColdSourceRuntimeRecord> {
  requireRecovery(
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 262144,
    'Bounded complete original source-runtime record required'
  );
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (raw === null || typeof raw !== 'object' || !('version' in raw) || raw.version !== 2)
    return parseOriginalColdSourceRuntimeInputV1Bytes(bytes, enrollment);
  const row = deploymentRecord(raw, [
      'version',
      'profile',
      'deploymentId',
      'sourceVmId',
      'sourceDatabaseProfile',
      'backend',
      'postgres'
    ]),
    backend = deploymentRecord(row.backend, [
      'service',
      'record',
      'filesystemNamespace',
      'permissionQualifier',
      'ancestorContext',
      'executionContext'
    ]);
  requireRecovery(row.profile === 'gaia-original-source-runtime-input-v2', 'Explicit original runtime V2 required');
  const { executionContext, ...legacyBackend } = backend,
    legacyBytes = Buffer.from(
      JSON.stringify({ ...row, version: 1, profile: 'gaia-original-source-runtime-input-v1', backend: legacyBackend }) +
        '\n'
    );
  let contextBytes: Buffer | undefined;
  try {
    const legacy = parseOriginalColdSourceRuntimeInputV1Bytes(legacyBytes, enrollment);
    contextBytes = coldSourceExecutionContextBytes(executionContext);
    const context = parseRecoveryColdSourceEnvironmentContextBytes(contextBytes, legacy),
      result: RecoveryColdOriginalSourceRuntimeRecordV2 = {
        ...legacy,
        version: 2,
        profile: 'gaia-original-source-runtime-input-v2',
        backend: { ...legacy.backend, executionContext: context }
      };
    requireRecovery(
      Buffer.from(JSON.stringify(result) + '\n').equals(bytes),
      'Original runtime V2 must be closed canonical JSON+LF'
    );
    return coldNormalFreezeData(result);
  } finally {
    legacyBytes.fill(0);
    contextBytes?.fill(0);
  }
}

function parseOriginalColdSourceRuntimeInputV1Bytes(
  bytes: Buffer,
  enrollment: Readonly<{
    deploymentId: string;
    sourceVm: Pick<RecoveryColdEnrollment['sourceVm'], 'vmId'>;
    trustedObserver: Pick<RecoveryColdEnrollment['trustedObserver'], 'toolProfileSha256' | 'schemaProfileSha256'>;
  }>
): Readonly<RecoveryColdOriginalSourceRuntimeRecordV1> {
  requireRecovery(
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 262144,
    'Bounded original source-runtime bytes required'
  );
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    raw: unknown = JSON.parse(text);
  const root = deploymentRecord(raw, [
    'version',
    'profile',
    'deploymentId',
    'sourceVmId',
    'sourceDatabaseProfile',
    'backend',
    'postgres'
  ]);
  requireRecovery(
    root.version === 1 &&
      root.profile === 'gaia-original-source-runtime-input-v1' &&
      root.deploymentId === enrollment.deploymentId &&
      root.sourceVmId === enrollment.sourceVm.vmId &&
      root.sourceDatabaseProfile === 'trusted-source-authenticated-backup-v1',
    'Independent original source/deployment/trust profile differs'
  );
  const backend = deploymentRecord(root.backend, [
      'service',
      'record',
      'filesystemNamespace',
      'permissionQualifier',
      'ancestorContext'
    ]),
    service = deploymentRecord(backend.service, [
      'machineId',
      'computerId',
      'assignmentGeneration',
      'serviceId',
      'instanceId',
      'invocationId',
      'processBootId',
      'processStartTicks',
      'processId',
      'sourceReleaseSha256',
      'executableSha256',
      'producerSourceSha256',
      'producerCompiledSha256'
    ]);
  const observed = parseBackendConfigurationObservationRecord(backend.record);
  requireRecovery(
    typeof service.invocationId === 'string' && /^[a-f0-9]{32}$/.test(service.invocationId),
    'Actual independently observed original systemd invocation required, distinct from application instanceId'
  );
  const scalarText = (value: unknown, maximum = 512): string => {
    requireRecovery(
      typeof value === 'string' &&
        value.length > 0 &&
        Buffer.byteLength(value) <= maximum &&
        // eslint-disable-next-line no-control-regex -- Reject control characters in protected input.
        !/[\x00-\x1f\x7f]/.test(value),
      'Canonical nonsecret source-service identity required'
    );
    return value;
  };
  const unsigned = (value: unknown): string => {
    requireRecovery(
      typeof value === 'string' && /^(0|[1-9]\d{0,29})$/.test(value),
      'Exact original unsigned native value required'
    );
    return value;
  };
  const natural = (value: unknown, maximum = Number.MAX_SAFE_INTEGER): number => {
    requireRecovery(
      typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= maximum,
      'Exact bounded source native number required'
    );
    return value;
  };
  const sourceService: RecoveryColdSourceServiceIdentity = {
    machineId: deploymentUuid(service.machineId),
    computerId: deploymentUuid(service.computerId),
    assignmentGeneration: natural(service.assignmentGeneration, 2147483647),
    serviceId: scalarText(service.serviceId),
    instanceId: scalarText(service.instanceId),
    invocationId: service.invocationId,
    processBootId: deploymentUuid(service.processBootId),
    processStartTicks: unsigned(service.processStartTicks),
    processId: natural(service.processId, 2147483647),
    sourceReleaseSha256: deploymentDigest(service.sourceReleaseSha256),
    executableSha256: deploymentDigest(service.executableSha256),
    producerSourceSha256: deploymentDigest(service.producerSourceSha256),
    producerCompiledSha256: deploymentDigest(service.producerCompiledSha256)
  };
  requireRecovery(
    sourceService.assignmentGeneration > 0 &&
      sourceService.processId === observed.process.pid &&
      observed.process.platform === 'linux' &&
      observed.process.credentials.availability === 'observed' &&
      observed.process.credentials.platform === 'linux',
    'Actual original source service/producer Linux process/credential binding differs'
  );
  const pg = deploymentRecord(root.postgres, [
    'profile',
    'toolProfileSha256',
    'schemaProfileSha256',
    'qualification',
    'files',
    'directories',
    'includes'
  ]);
  requireRecovery(
    pg.profile === 'independently-approved-original-postgres-configuration-v1' &&
      pg.toolProfileSha256 === enrollment.trustedObserver.toolProfileSha256 &&
      pg.schemaProfileSha256 === enrollment.trustedObserver.schemaProfileSha256,
    'Independent source PG tool/schema approval differs'
  );
  const q = deploymentRecord(pg.qualification, [
    'profile',
    'postgresBuildSha256',
    'parserProfileSha256',
    'configurationSha256',
    'maxIdentifierLength',
    'input'
  ]);
  requireRecovery(
    q.profile === 'gaia-qualified-original-postgres-configuration-v1' && q.maxIdentifierLength === 63,
    'Actual independently qualified supported PG configuration/build record required'
  );
  const relative = (value: unknown): string => {
    const v = scalarText(value, 4096);
    requireRecovery(
      !v.startsWith('/') &&
        !v.includes('\\') &&
        v.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
      'Selected source-root-relative configuration path required'
    );
    return v;
  };
  const array = (value: unknown): unknown[] => {
    requireRecovery(Array.isArray(value) && value.length <= 4096, 'Complete bounded original config closure required');
    return value;
  };
  const rootOrdinal = (value: unknown) => natural(value, 15);
  const native = (r: Record<string, unknown>, present: boolean) => {
    requireRecovery(typeof r.present === 'boolean', 'Actual config presence required');
    if (!present) {
      for (const name of ['filesystemUuid', 'inode', 'mtimeNs', 'ctimeNs', 'uid', 'gid', 'mode', 'nlink'])
        requireRecovery(r[name] === null, 'Absent original config native value must be NULL');
      return {
        filesystemUuid: null,
        inode: null,
        mtimeNs: null,
        ctimeNs: null,
        uid: null,
        gid: null,
        mode: null,
        nlink: null
      };
    }
    const nlink = natural(r.nlink);
    requireRecovery(nlink >= 1, 'Original config link count required');
    return {
      filesystemUuid: deploymentUuid(r.filesystemUuid),
      inode: unsigned(r.inode),
      mtimeNs: unsigned(r.mtimeNs),
      ctimeNs: unsigned(r.ctimeNs),
      uid: natural(r.uid, 4294967295),
      gid: natural(r.gid, 4294967295),
      mode: natural(r.mode, 0o7777),
      nlink
    };
  };
  const files: RecoveryColdApprovedPostgresFile[] = array(pg.files).map((value) => {
    const r = deploymentRecord(value, [
      'rootOrdinal',
      'relativePath',
      'role',
      'present',
      'filesystemUuid',
      'inode',
      'mtimeNs',
      'ctimeNs',
      'uid',
      'gid',
      'mode',
      'nlink',
      'bytes',
      'sha256'
    ]);
    requireRecovery(
      ['postgresql-main', 'postgresql-auto', 'postgresql-hba', 'postgresql-ident', 'postgresql-include'].includes(
        String(r.role)
      ),
      'Fixed original PG configuration role required'
    );
    const present = r.present === true,
      fields = native(r, present),
      length = natural(r.bytes);
    requireRecovery(
      present ? r.sha256 !== null : length === 0 && r.sha256 === null,
      'Absent config content must be empty/NULL'
    );
    return {
      rootOrdinal: rootOrdinal(r.rootOrdinal),
      relativePath: relative(r.relativePath),
      role: r.role as RecoveryColdApprovedPostgresFile['role'],
      present,
      ...fields,
      bytes: length,
      sha256: present ? deploymentDigest(r.sha256) : null
    };
  });
  const directories: RecoveryColdApprovedPostgresDirectory[] = array(pg.directories).map((value) => {
    const r = deploymentRecord(value, [
      'rootOrdinal',
      'relativePath',
      'present',
      'filesystemUuid',
      'inode',
      'mtimeNs',
      'ctimeNs',
      'uid',
      'gid',
      'mode',
      'nlink',
      'entries',
      'selectedFiles'
    ]);
    const present = r.present === true,
      fields = native(r, present),
      entries = array(r.entries).map((value) => {
        const e = deploymentRecord(value, ['name', 'kind']),
          name = relative(e.name);
        requireRecovery(
          !name.includes('/') && ['regular', 'directory', 'symlink', 'special'].includes(String(e.kind)),
          'Exact complete original directory membership required'
        );
        return { name, kind: e.kind as RecoveryColdApprovedPostgresDirectory['entries'][number]['kind'] };
      });
    const selectedFiles = array(r.selectedFiles).map((value) => {
      const v = relative(value);
      requireRecovery(!v.includes('/'), 'Qualified child basename only');
      return v;
    });
    requireRecovery(
      present || (entries.length === 0 && selectedFiles.length === 0),
      'Absent original directory has no child entries'
    );
    const order = entries.map((e) => e.name);
    requireRecovery(
      new Set(order).size === order.length &&
        [...order].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).every((v, i) => v === order[i]) &&
        new Set(selectedFiles).size === selectedFiles.length,
      'Exact directory child order/membership required'
    );
    for (const name of selectedFiles)
      requireRecovery(
        entries.some((e) => e.name === name && e.kind === 'regular'),
        'Qualified include child is not an original regular file'
      );
    return {
      rootOrdinal: rootOrdinal(r.rootOrdinal),
      relativePath: relative(r.relativePath),
      present,
      ...fields,
      entries,
      selectedFiles
    };
  });
  const includes: RecoveryColdApprovedPostgresInclude[] = array(pg.includes).map((value) => {
    const r = deploymentRecord(value, [
      'fromRootOrdinal',
      'fromRelativePath',
      'kind',
      'targetRootOrdinal',
      'targetRelativePath',
      'ordinal',
      'present'
    ]);
    requireRecovery(
      ['include', 'include_if_exists', 'include_dir'].includes(String(r.kind)) && typeof r.present === 'boolean',
      'Qualified original include edge required'
    );
    return {
      fromRootOrdinal: rootOrdinal(r.fromRootOrdinal),
      fromRelativePath: relative(r.fromRelativePath),
      kind: r.kind as RecoveryColdApprovedPostgresInclude['kind'],
      targetRootOrdinal: rootOrdinal(r.targetRootOrdinal),
      targetRelativePath: relative(r.targetRelativePath),
      ordinal: natural(r.ordinal),
      present: r.present
    };
  });
  const identities = (rows: readonly { rootOrdinal: number; relativePath: string }[]) =>
    rows.map((r) => r.rootOrdinal + ':' + r.relativePath);
  for (const rows of [files, directories]) {
    const ids = identities(rows);
    requireRecovery(
      new Set(ids).size === ids.length &&
        [...rows]
          .sort(
            (a, b) =>
              a.rootOrdinal - b.rootOrdinal || Buffer.compare(Buffer.from(a.relativePath), Buffer.from(b.relativePath))
          )
          .every((value, index) => value === rows[index]),
      'Exact ordered original config membership required'
    );
  }
  for (const role of ['postgresql-main', 'postgresql-auto', 'postgresql-hba', 'postgresql-ident'])
    requireRecovery(
      files.filter((file) => file.role === role).length === 1,
      'All four independently qualified original config roles required'
    );
  const positions = includes.map((e) => e.fromRootOrdinal + ':' + e.fromRelativePath + ':' + e.ordinal);
  requireRecovery(
    new Set(positions).size === positions.length,
    'Duplicate/ambiguous qualified source include position'
  );
  const referencedDirectories = new Set<string>(),
    referencedFiles = new Set<string>();
  for (const edge of includes) {
    requireRecovery(
      files.some(
        (f) => f.rootOrdinal === edge.fromRootOrdinal && f.relativePath === edge.fromRelativePath && f.present
      ),
      'Original include owner is missing'
    );
    if (edge.kind === 'include_dir') {
      const matches = directories.filter(
        (d) =>
          d.rootOrdinal === edge.targetRootOrdinal &&
          d.relativePath === edge.targetRelativePath &&
          d.present === edge.present
      );
      requireRecovery(matches.length === 1, 'Qualified include_dir must join its actual directory');
      const dir = matches[0];
      referencedDirectories.add(edge.targetRootOrdinal + ':' + edge.targetRelativePath);
      for (const name of dir.selectedFiles) {
        const path = dir.relativePath + '/' + name;
        requireRecovery(
          files.some(
            (f) =>
              f.rootOrdinal === dir.rootOrdinal &&
              f.relativePath === path &&
              f.role === 'postgresql-include' &&
              f.present
          ),
          'Qualified include_dir selected file has no original row'
        );
        referencedFiles.add(dir.rootOrdinal + ':' + path);
      }
    } else {
      const matches = files.filter(
        (f) =>
          f.rootOrdinal === edge.targetRootOrdinal &&
          f.relativePath === edge.targetRelativePath &&
          f.present === edge.present
      );
      requireRecovery(
        matches.length === 1 && (edge.kind === 'include_if_exists' || edge.present),
        'Qualified original file/absence edge differs'
      );
      referencedFiles.add(edge.targetRootOrdinal + ':' + edge.targetRelativePath);
    }
  }
  requireRecovery(
    directories.every((d) => referencedDirectories.has(d.rootOrdinal + ':' + d.relativePath)) &&
      files
        .filter((f) => f.role === 'postgresql-include')
        .every((f) => referencedFiles.has(f.rootOrdinal + ':' + f.relativePath)),
    'Orphan original config/include directory/file row refused'
  );
  const visiting = new Set<string>(),
    visited = new Set<string>();
  const visit = (rootOrdinal: number, relativePath: string, depth: number): void => {
    const id = rootOrdinal + ':' + relativePath;
    requireRecovery(depth <= 32 && !visiting.has(id), 'Qualified include cycle/depth refused');
    if (visited.has(id)) {
      return;
    }
    visiting.add(id);
    for (const edge of includes.filter(
      (e) => e.fromRootOrdinal === rootOrdinal && e.fromRelativePath === relativePath && e.present
    )) {
      if (edge.kind === 'include_dir') {
        const directory = directories.find(
          (d) => d.rootOrdinal === edge.targetRootOrdinal && d.relativePath === edge.targetRelativePath
        )!;
        for (const name of directory.selectedFiles)
          visit(directory.rootOrdinal, directory.relativePath + '/' + name, depth + 1);
      } else visit(edge.targetRootOrdinal, edge.targetRelativePath, depth + 1);
    }
    visiting.delete(id);
    visited.add(id);
  };
  for (const file of files.filter((f) => f.present && f.role !== 'postgresql-include'))
    visit(file.rootOrdinal, file.relativePath, 0);
  requireRecovery(
    files.filter((f) => f.present).every((f) => visited.has(f.rootOrdinal + ':' + f.relativePath)),
    'Unreachable/orphan original include subgraph refused'
  );
  const configurationSha256 = recoveryDeploymentDigest({ files, directories, includes });
  requireRecovery(
    q.configurationSha256 === configurationSha256,
    'Independent approved original configuration closure digest differs'
  );
  const record: RecoveryColdOriginalSourceRuntimeRecordV1 = {
    version: 1,
    profile: 'gaia-original-source-runtime-input-v1',
    deploymentId: enrollment.deploymentId,
    sourceVmId: enrollment.sourceVm.vmId,
    sourceDatabaseProfile: 'trusted-source-authenticated-backup-v1',
    backend: {
      service: sourceService,
      record: observed,
      filesystemNamespace: parseOriginalColdFilesystemNamespace(backend.filesystemNamespace),
      permissionQualifier: parseRecoveryColdNormalQualificationInputReference(backend.permissionQualifier),
      ancestorContext: parseRecoveryColdNormalQualificationInputReference(backend.ancestorContext)
    },
    postgres: {
      profile: 'independently-approved-original-postgres-configuration-v1',
      toolProfileSha256: deploymentDigest(pg.toolProfileSha256),
      schemaProfileSha256: deploymentDigest(pg.schemaProfileSha256),
      qualification: {
        profile: 'gaia-qualified-original-postgres-configuration-v1',
        postgresBuildSha256: deploymentDigest(q.postgresBuildSha256),
        parserProfileSha256: deploymentDigest(q.parserProfileSha256),
        configurationSha256,
        maxIdentifierLength: 63,
        input: parseRecoveryColdAuthorityProtectedInput(q.input)
      },
      files,
      directories,
      includes
    }
  };
  requireRecovery(
    Buffer.from(JSON.stringify(record) + '\n').equals(bytes),
    'Original source-runtime record is not canonical closed JSON+LF'
  );
  const freeze = (value: unknown): void => {
    if (value !== null && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  };
  freeze(record);
  return record;
}

function coldNormalQualificationJson(bytes: Buffer): unknown {
  requireRecovery(
    Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 65536,
    'Complete private qualification/ancestor bytes exceed64KiB'
  );
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function coldNormalNativeUint(value: unknown, maximum = 4294967295): number {
  requireRecovery(
    Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= maximum,
    'Qualified unsigned native integer required'
  );
  return value as number;
}

function coldNormalNativeText(value: unknown, maximum: number): string {
  requireRecovery(
    typeof value === 'string' &&
      Buffer.byteLength(value) > 0 &&
      Buffer.byteLength(value) <= maximum &&
      // eslint-disable-next-line no-control-regex -- Reject control characters in protected paths.
      !/[\x00-\x1f\x7f]/.test(value),
    'Exact qualified native text required'
  );
  return value;
}

function coldNormalFreezeData<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(coldNormalFreezeData);
    Object.freeze(value);
  }
  return value;
}

function coldNormalOriginalAbsolute(value: unknown): string {
  const path = coldNormalNativeText(value, 4096);
  requireRecovery(
    path.startsWith('/') &&
      !path.includes('\\') &&
      (path === '/' ||
        path
          .slice(1)
          .split('/')
          .every((piece) => piece !== '' && piece !== '.' && piece !== '..')),
    'Canonical original namespace path required'
  );
  return path;
}

export interface RecoveryColdSourceEnvironmentContext {
  readonly version: 1;
  readonly profile: 'gaia-qualified-original-backend-environment-context-v1';
  readonly backendRecordSha256: string;
  readonly unit: string;
  readonly bootId: string;
  readonly invocationId: string;
  readonly controlGroup: string;
  readonly systemdExecTask: Readonly<{ pid: number; startTimeTicks: string }>;
  readonly nodeTask: Readonly<{ pid: number; startTimeTicks: string }>;
  readonly stdout: Readonly<{ kind: 'pipe' | 'journal' | 'other'; dev: string; ino: string }>;
  readonly stderr: Readonly<{ kind: 'pipe' | 'journal' | 'other'; dev: string; ino: string }>;
  readonly journal: Readonly<{ descriptor: 'stdout' | 'stderr'; dev: string; ino: string }> | null;
}

export function parseRecoveryColdSourceEnvironmentContextBytes(
  bytes: Buffer,
  runtime: Readonly<RecoveryColdOriginalSourceRuntimeRecord>
): Readonly<RecoveryColdSourceEnvironmentContext> {
  const row = deploymentRecord(coldNormalQualificationJson(bytes), [
      'version',
      'profile',
      'backendRecordSha256',
      'unit',
      'bootId',
      'invocationId',
      'controlGroup',
      'systemdExecTask',
      'nodeTask',
      'stdout',
      'stderr',
      'journal'
    ]),
    source = runtime.backend.service,
    hash = createHash('sha256')
      .update(JSON.stringify(runtime.backend.record) + '\n')
      .digest('hex');
  requireRecovery(
    row.version === 1 &&
      row.profile === 'gaia-qualified-original-backend-environment-context-v1' &&
      row.backendRecordSha256 === hash &&
      row.unit === source.serviceId &&
      row.bootId === source.processBootId &&
      row.invocationId === source.invocationId,
    'Independently approved original unit/boot/invocation/first-load environment context differs'
  );
  const decimal = (value: unknown): string => {
    requireRecovery(
      typeof value === 'string' && /^(0|[1-9]\d{0,29})$/.test(value),
      'Canonical original task/stdio identity required'
    );
    return value;
  };
  const task = (value: unknown) => {
    const r = deploymentRecord(value, ['pid', 'startTimeTicks']),
      pid = coldNormalNativeUint(r.pid, 2147483647);
    requireRecovery(pid > 0, 'Actual qualified original task PID required');
    return { pid, startTimeTicks: decimal(r.startTimeTicks) };
  };
  const stream = (value: unknown): RecoveryColdSourceEnvironmentContext['stdout'] => {
    const r = deploymentRecord(value, ['kind', 'dev', 'ino']);
    requireRecovery(
      r.kind === 'pipe' || r.kind === 'journal' || r.kind === 'other',
      'Exact original standard-stream role required'
    );
    return { kind: r.kind, dev: decimal(r.dev), ino: decimal(r.ino) };
  };
  const systemdExecTask = task(row.systemdExecTask),
    nodeTask = task(row.nodeTask),
    stdout = stream(row.stdout),
    stderr = stream(row.stderr),
    controlGroup = coldNormalOriginalAbsolute(row.controlGroup);
  requireRecovery(
    nodeTask.pid === source.processId && nodeTask.startTimeTicks === source.processStartTicks,
    'Original Node first-load task is not the independently observed unit child'
  );
  let journal: RecoveryColdSourceEnvironmentContext['journal'] = null;
  if (row.journal !== null) {
    const r = deploymentRecord(row.journal, ['descriptor', 'dev', 'ino']);
    requireRecovery(
      r.descriptor === 'stdout' || r.descriptor === 'stderr',
      'Actual journal descriptor selector required'
    );
    const actual = r.descriptor === 'stderr' ? stderr : stdout;
    requireRecovery(
      actual.kind === 'journal' &&
        r.dev === actual.dev &&
        r.ino === actual.ino &&
        (stderr.kind !== 'journal' || r.descriptor === 'stderr'),
      'Original journal identity/stderr precedence differs'
    );
    journal = { descriptor: r.descriptor, dev: actual.dev, ino: actual.ino };
  } else
    requireRecovery(
      stdout.kind !== 'journal' && stderr.kind !== 'journal',
      'Actual journal stream cannot be silently absent'
    );
  for (const env of runtime.backend.record.environment) {
    if (env.name === 'INVOCATION_ID')
      requireRecovery(
        env.value === source.invocationId,
        'Original manager invocation variable lacks native provenance'
      );
    if (env.name === 'SYSTEMD_EXEC_PID')
      requireRecovery(
        env.value === String(systemdExecTask.pid),
        'Original direct-systemd PID variable lacks actual task provenance'
      );
    if (env.name === 'JOURNAL_STREAM')
      requireRecovery(
        journal !== null && env.value === journal.dev + ':' + journal.ino,
        'Original journal variable lacks actual FD association'
      );
  }
  const result: RecoveryColdSourceEnvironmentContext = {
    version: 1,
    profile: 'gaia-qualified-original-backend-environment-context-v1',
    backendRecordSha256: hash,
    unit: source.serviceId,
    bootId: source.processBootId,
    invocationId: source.invocationId,
    controlGroup,
    systemdExecTask,
    nodeTask,
    stdout,
    stderr,
    journal
  };
  requireRecovery(
    Buffer.from(JSON.stringify(result) + '\n').equals(bytes),
    'Original environment context must be canonical closed JSON+LF'
  );
  return coldNormalFreezeData(result);
}

/** Authenticated historical DATA join, not an original file/collector/Azure
 * capability. The A entry must hold and bookend every corresponding real FD. */
export function verifyCurrentNativeSourceFirstData(
  input: Readonly<{
    wrapper: Uint8Array;
    plan: Uint8Array;
    originalEnrollment: Uint8Array;
    signedFirst: Uint8Array;
    sourceRuntime: Uint8Array;
  }>
): Readonly<{
  wrapper: CurrentColdEnrollment;
  plan: ColdCurrentNativePlan;
  originalEnrollment: Readonly<RecoveryColdEnrollment>;
  runtime: Readonly<RecoveryColdSourceRuntimeRecord>;
}> {
  const wrapper = parseCurrentColdEnrollment(input.wrapper),
    plan = assertCurrentColdPlanEnrollment(parseColdCurrentNativePlanBytes(input.plan), wrapper, input.wrapper),
    originalEnrollment = verifyOriginalCurrentSourceEnrollment(
      input.signedFirst,
      wrapper,
      plan,
      input.originalEnrollment
    ),
    reference = wrapper.source.trustApproval.originalSourceRuntimeInput;
  requireRecovery(
    input.sourceRuntime.byteLength === reference.bytes &&
      createHash('sha256').update(input.sourceRuntime).digest('hex') === reference.sha256,
    'Exact independently held ORIGINAL source runtime bytes required'
  );
  const runtime = parseOriginalColdSourceRuntimeInputBytes(Buffer.from(input.sourceRuntime), originalEnrollment),
    first = verifyColdConfigurationIssuerMessageV2(input.signedFirst, wrapper.issuerPublicKey);
  requireRecovery(
    runtime.version === 2 && first.profile === 'gaia-source-configuration-active-v2',
    'Genuine original FIRST/environment V2 is mandatory; no V1/ordinary/manual fallback'
  );
  const source = runtime.backend.service,
    record = runtime.backend.record,
    context = runtime.backend.executionContext;
  requireRecovery(
    first.sourceRuntimeInputSha256 === reference.sha256 &&
      first.configurationRecordSha256 ===
        createHash('sha256')
          .update(JSON.stringify(record) + '\n')
          .digest('hex') &&
      first.executionContextSha256 ===
        createHash('sha256').update(coldSourceExecutionContextBytes(context)).digest('hex') &&
      first.validatedSha256 === record.validatedSha256 &&
      source.machineId === plan.source.assignment.machineId &&
      source.computerId === plan.source.assignment.computerId &&
      source.assignmentGeneration === plan.source.assignment.assignmentGeneration &&
      source.sourceReleaseSha256 === wrapper.source.trustApproval.qualifiedSourceSoftwareSha256,
    'Original FIRST actual backend producer/config/context/source identity/qualification differs'
  );

  // Agent selection/bootstrap/native policy and complete SQL/cell maps are
  // independently verified from the genuine Q/R producer, never inferred from
  // this source-backend release or from parsed configuration/environment data.
  return coldNormalFreezeData({ wrapper, plan, originalEnrollment, runtime });
}

const currentAuthorityInputsBrand: unique symbol = Symbol('original-current-cold-A-inputs');
export interface RecoveryOriginalCurrentColdInputs {
  readonly [currentAuthorityInputsBrand]: true;
}
export type CurrentColdInputRole =
  | 'startup'
  | 'enrollment'
  | 'plan'
  | 'original-enrollment'
  | 'signed-first'
  | 'source-runtime'
  | 'issuer-key'
  | 'tls-ca'
  | 'tls-server'
  | 'certificate-fence'
  | 'certificate-snapshotCapture'
  | 'certificate-snapshotRead'
  | 'certificate-authority';
interface CurrentHeldInput {
  role: CurrentColdInputRole;
  reference: CurrentColdInputReference;
  entered: boolean;
  returned: boolean;
  opening?: Promise<FileHandle>;
  file?: FileHandle;
  binding?: RecoveryBoundFile;
  closeEntered: boolean;
  closeReturned: boolean;
}
interface CurrentAuthorityInputLifetime {
  readonly loan: RecoveryOriginalCurrentColdInputs;
  readonly wall: number;
  readonly mono: number;
  readonly keeper: ReturnType<typeof setInterval>;
  readonly files: CurrentHeldInput[];
  readonly active: Set<Promise<unknown>>;
  startup?: CurrentColdAuthorityStartup;
  facts?: ReturnType<typeof verifyCurrentNativeSourceFirstData>;
  catalog?: {
    file?: FileHandle;
    opening?: Promise<FileHandle>;
    original?: BigIntStats;
    entered: boolean;
    returned: boolean;
    closeEntered: boolean;
    closeReturned: boolean;
  };
  first?: unknown;
  clockFailure?: unknown;
  closing: boolean;
  closed: boolean;
}
const currentAuthorityInputs = new WeakMap<RecoveryOriginalCurrentColdInputs, CurrentAuthorityInputLifetime>();
const retainedCurrentAuthorityInputs = new Set<CurrentAuthorityInputLifetime>();
const currentAuthorityStartup = '/etc/gaia/recovery/cold-authority.json';

/** The SAME maintained fixed startup location/flag owns current-mode inputs.
 * This factory performs actual protected FD reads; it does not capture a SQL
 * cut, acquire source/recipient custody, create a key or authorize admission. */
export async function openOriginalCurrentColdAuthorityInputs(): Promise<RecoveryOriginalCurrentColdInputs> {
  requireRecovery(
    process.platform === 'linux' && process.getuid?.() === 0 && process.getgid?.() === 0,
    'Current cold A requires its actual independently protected root task'
  );
  const loan: RecoveryOriginalCurrentColdInputs = Object.freeze({ [currentAuthorityInputsBrand]: true as const });
  const state: CurrentAuthorityInputLifetime = {
    loan,
    wall: Date.now(),
    mono: performance.now(),
    files: [],
    active: new Set(),
    closing: false,
    closed: false,
    keeper: setInterval(() => {
      if (state.startup) {
        try {
          assertCurrentColdInputClock(state);
        } catch (error) {
          state.clockFailure ??= error;
        }
      }
    }, 250)
  };
  currentAuthorityInputs.set(loan, state);
  retainedCurrentAuthorityInputs.add(state);
  try {
    const startupFile = await openCurrentInput(
      state,
      'startup',
      { path: currentAuthorityStartup, bytes: 0, sha256: '' },
      true
    );
    requireRecovery(startupFile.binding && startupFile.file, 'Original A startup FD unavailable');
    state.startup = parseCurrentColdAuthorityStartup(await readAt(startupFile.file, startupFile.binding.bytes, 0));
    assertCurrentColdInputClock(state);
    const wrapper = await openCurrentInput(state, 'enrollment', state.startup.enrollment),
      plan = await openCurrentInput(state, 'plan', state.startup.plan),
      first = await openCurrentInput(state, 'signed-first', state.startup.signedFirstEnrollment);
    const wrapperBytes = await currentInputBytes(wrapper),
      enrollment = parseCurrentColdEnrollment(wrapperBytes),
      original = await openCurrentInput(state, 'original-enrollment', enrollment.source.originalEnrollment),
      runtime = await openCurrentInput(
        state,
        'source-runtime',
        enrollment.source.trustApproval.originalSourceRuntimeInput
      );
    state.facts = verifyCurrentNativeSourceFirstData({
      wrapper: wrapperBytes,
      plan: await currentInputBytes(plan),
      originalEnrollment: await currentInputBytes(original),
      signedFirst: await currentInputBytes(first),
      sourceRuntime: await currentInputBytes(runtime)
    });
    requireRecovery(runtime.binding, 'Original FIRST runtime FD missing');
    const expected = state.facts.originalEnrollment.sourceRuntimeInput.original,
      stat = runtime.binding.stat;
    for (const name of ['dev', 'ino', 'ctimeNs', 'mtimeNs', 'uid', 'gid', 'nlink'] as const)
      requireRecovery(
        String(stat[name]) === String(expected[name]),
        'Original source FIRST file native identity changed'
      );
    requireRecovery(Number(stat.mode & 0o7777n) === expected.mode, 'Original source FIRST permissions changed');
    for (const [role, reference] of [
      ['issuer-key', state.startup.issuerKey],
      ['tls-ca', state.startup.tls.ca],
      ['tls-server', state.startup.tls.server]
    ] as const)
      await openCurrentInput(state, role, reference);
    for (const purpose of ['fence', 'snapshotCapture', 'snapshotRead', 'authority'] as const)
      await openCurrentInput(
        state,
        ('certificate-' + purpose) as CurrentColdInputRole,
        enrollment.principals[purpose].input
      );
    const roots = [state.facts.plan.source.data.mountpoint, state.facts.plan.target.data.mountpoint];
    for (const held of state.files)
      requireRecovery(
        !roots.some((root) => held.reference.path === root || held.reference.path.startsWith(root + '/')),
        'Independent A input may not be restored machine data'
      );
    await currentInputParents(state.startup.catalog.path);
    const catalog = { entered: true, returned: false, closeEntered: false, closeReturned: false } as NonNullable<
      CurrentAuthorityInputLifetime['catalog']
    >;
    state.catalog = catalog;
    catalog.opening = open(
      state.startup.catalog.path,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
    );
    catalog.file = await catalog.opening;
    catalog.returned = true;
    catalog.original = await catalog.file.stat({ bigint: true });
    requireRecovery(
      catalog.original.isDirectory() &&
        catalog.original.uid === 0n &&
        (catalog.original.mode & 0o7777n) === 0o700n &&
        String(catalog.original.dev) === state.startup.catalog.device &&
        String(catalog.original.ino) === state.startup.catalog.inode,
      'Original independent A catalog directory native identity differs'
    );
    await assertOriginalCurrentColdInputs(loan);
    return loan;
  } catch (error) {
    state.first ??= error;
    // Original acquisition promises, returned descriptors and the first private
    // error stay held. No close retry, adoption or success-shaped fallback.
    // eslint-disable-next-line preserve-caught-error -- Original private error is retained in state.first; do not expose protected input through cause.
    throw new Error('Original protected current-native A inputs refused');
  }
}

export async function assertOriginalCurrentColdInputs(loan: RecoveryOriginalCurrentColdInputs): Promise<void> {
  const state = currentAuthorityInputs.get(loan);
  requireRecovery(
    state?.loan === loan &&
      state.startup &&
      state.facts &&
      !state.first &&
      !state.clockFailure &&
      !state.closing &&
      !state.closed,
    'SAME genuine original A input owner is unavailable'
  );
  assertCurrentColdInputClock(state);
  await assertCurrentColdInputIdentity(state);
  assertCurrentColdInputClock(state);
}

async function assertCurrentColdInputIdentity(state: CurrentAuthorityInputLifetime): Promise<void> {
  const startup = state.startup;
  requireRecovery(startup && state.facts, 'Original A input selection missing');
  for (const held of state.files) {
    requireRecovery(
      held.returned && held.file && held.binding && !held.closeEntered,
      'Original A input acquisition/closure differs'
    );
    await currentInputParents(held.reference.path);
    await assertBoundPrivateFile(held.file, held.binding);
    await sameCurrentNamedInput(held);
  }
  const catalog = state.catalog;
  requireRecovery(
    catalog?.returned && catalog.file && catalog.original && !catalog.closeEntered,
    'Original A catalog FD differs'
  );
  const named = await lstat(startup.catalog.path, { bigint: true }),
    actual = await catalog.file.stat({ bigint: true });
  for (const name of ['dev', 'ino', 'mode', 'uid', 'gid'] as const)
    requireRecovery(
      named[name] === catalog.original[name] && actual[name] === catalog.original[name],
      'Original A catalog replaced'
    );
  requireRecovery(
    named.isDirectory() && !named.isSymbolicLink() && (await realpath(startup.catalog.path)) === startup.catalog.path,
    'Original A catalog named boundary differs'
  );
}

/** Scoped genuine original FD loan. A caller cannot substitute a parsed object,
 * file DTO or replacement descriptor. Failed work remains charged to this owner. */
export async function withOriginalCurrentColdInput<T>(
  loan: RecoveryOriginalCurrentColdInputs,
  role: CurrentColdInputRole,
  work: (file: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>) => Promise<T>
): Promise<T> {
  const state = currentAuthorityInputs.get(loan);
  requireRecovery(state && !state.first && !state.closed && !state.closing, 'Original A input owner unavailable');
  const task = (async () => {
    await assertOriginalCurrentColdInputs(loan);
    const held = state.files.find((value) => value.role === role);
    requireRecovery(held?.file && held.binding && !held.closeEntered, 'Exact original A input role unavailable');
    const value = await work(Object.freeze({ file: held.file, binding: held.binding }));
    await assertOriginalCurrentColdInputs(loan);
    return value;
  })();
  state.active.add(task);
  try {
    const result = await task;
    state.active.delete(task);
    return result;
  } catch (error) {
    state.first ??= error;
    // eslint-disable-next-line preserve-caught-error -- Original private error is retained in state.first; do not expose protected input through cause.
    throw new Error('Original current-native A input work refused');
  }
}

export async function readOriginalCurrentColdSelection(loan: RecoveryOriginalCurrentColdInputs) {
  await assertOriginalCurrentColdInputs(loan);
  const state = currentAuthorityInputs.get(loan)!;
  const { wrapper, plan, originalEnrollment, runtime } = state.facts!;
  // No private configuration/environment/DB record leaves this accessor.
  return coldNormalFreezeData({
    startup: state.startup!,
    wrapper,
    plan,
    originalEnrollment,
    sourceService: runtime.backend.service,
    sourceFilesystemNamespace: runtime.backend.filesystemNamespace,
    sourceConfigurationRecordSha256: createHash('sha256')
      .update(JSON.stringify(runtime.backend.record) + '\n')
      .digest('hex')
  });
}

export async function closeOriginalCurrentColdInputs(loan: RecoveryOriginalCurrentColdInputs): Promise<void> {
  const state = currentAuthorityInputs.get(loan);
  requireRecovery(
    state?.loan === loan &&
      state.startup &&
      state.facts &&
      !state.first &&
      !state.closing &&
      !state.closed &&
      state.active.size === 0,
    'Original A input work remains unresolved'
  );
  // Closure reduces authority. Expiry never authorizes new work, but does not
  // prevent positive sole closure of known settled original observation FDs.
  state.closing = true;
  try {
    await assertCurrentColdInputIdentity(state);
    const catalog = state.catalog!;
    requireRecovery(catalog.file && !catalog.closeEntered, 'Sole original catalog close required');
    catalog.closeEntered = true;
    await catalog.file.close();
    catalog.closeReturned = true;
    for (const held of [...state.files].reverse()) {
      requireRecovery(held.file && !held.closeEntered, 'Sole original A input close required');
      held.closeEntered = true;
      await held.file.close();
      held.closeReturned = true;
    }
    state.closed = true;
    clearInterval(state.keeper);
    retainedCurrentAuthorityInputs.delete(state);
  } catch (error) {
    state.first ??= error;
    await new Promise<never>(() => {});
  }
}

function assertCurrentColdInputClock(state: CurrentAuthorityInputLifetime): void {
  requireRecovery(state.startup, 'Original finite A task deadline missing');
  const wall = Date.now(),
    mono = performance.now(),
    end = Date.parse(state.startup.originalTaskDeadlineUtc);
  requireRecovery(
    Number.isFinite(end) &&
      end > state.wall &&
      end - state.wall <= 7200000 &&
      wall >= state.wall &&
      mono >= state.mono &&
      wall < end &&
      mono - state.mono < end - state.wall &&
      Math.abs(wall - state.wall - (mono - state.mono)) <= 2000,
    'Original current-native A task expired/clock changed; no deadline extension'
  );
}

async function openCurrentInput(
  state: CurrentAuthorityInputLifetime,
  role: CurrentColdInputRole,
  reference: CurrentColdInputReference,
  startup = false
): Promise<CurrentHeldInput> {
  requireRecovery(
    !state.files.some((held) => held.role === role || held.reference.path === reference.path),
    'Original A roles must not alias'
  );
  await currentInputParents(reference.path);
  const held: CurrentHeldInput = {
    role,
    reference: Object.freeze({ ...reference }),
    entered: true,
    returned: false,
    closeEntered: false,
    closeReturned: false
  };
  state.files.push(held);
  held.opening = open(reference.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  held.file = await held.opening;
  held.returned = true;
  const actual = await held.file.stat({ bigint: true });
  requireRecovery(
    actual.isFile() &&
      actual.uid === 0n &&
      actual.gid === 0n &&
      actual.nlink === 1n &&
      (actual.mode & 0o7777n) === 0o400n &&
      actual.size > 0n &&
      actual.size <= BigInt(startup ? 16384 : 262144),
    'Protected original A input mode/principal/size differs'
  );
  held.binding = await bindPrivateFile(held.file, startup ? undefined : reference);
  if (startup)
    held.reference = Object.freeze({ path: reference.path, bytes: held.binding.bytes, sha256: held.binding.sha256 });
  await sameCurrentNamedInput(held);
  await currentInputParents(reference.path);
  return held;
}

async function currentInputBytes(held: CurrentHeldInput): Promise<Buffer> {
  requireRecovery(held.file && held.binding && !held.closeEntered, 'Original A input unavailable');
  await assertBoundPrivateFile(held.file, held.binding);
  const bytes = await readAt(held.file, held.binding.bytes, 0);
  await assertBoundPrivateFile(held.file, held.binding);
  await sameCurrentNamedInput(held);
  return bytes;
}

async function sameCurrentNamedInput(held: CurrentHeldInput): Promise<void> {
  requireRecovery(held.binding, 'Original A binding missing');
  const named = await lstat(held.reference.path, { bigint: true });
  requireRecovery(
    named.isFile() && !named.isSymbolicLink() && (await realpath(held.reference.path)) === held.reference.path,
    'Original A file path replaced'
  );
  for (const name of ['dev', 'ino', 'mode', 'uid', 'gid', 'size', 'nlink', 'ctimeNs', 'mtimeNs'] as const)
    requireRecovery(named[name] === held.binding.stat[name], 'Original A input named metadata changed');
}

async function currentInputParents(file: string): Promise<void> {
  requireRecovery(file.startsWith('/') && resolve(file) === file, 'Canonical original A path required');
  for (let parent = dirname(file); ; parent = dirname(parent)) {
    const stat = await lstat(parent);
    requireRecovery(
      stat.isDirectory() &&
        !stat.isSymbolicLink() &&
        stat.uid === 0 &&
        (stat.mode & 0o022) === 0 &&
        (await realpath(parent)) === parent,
      'Protected A input ancestry changed'
    );
    if (dirname(parent) === parent) return;
  }
}

/* Genuine original source-FIRST materialization owner; source only, not cold admission. */

interface ColdOriginalProtectedInputOwner<
  T extends RecoveryColdProtectedInput | RecoveryColdAuthorityProtectedInput = RecoveryColdProtectedInput
> {
  readonly input: T;
  opening?: Promise<FileHandle>;
  file?: FileHandle;
  before?: BigIntStats;
  closeEntered: boolean;
  closePromise?: Promise<void>;
  closeReturned: boolean;
  first?: { actual: unknown };
}

async function assertColdKeyAncestors(path: string): Promise<void> {
  requireRecovery(
    process.platform === 'linux' && (process.getuid?.() === 0 || process.getuid?.() === 10001),
    'Supported independent reader principal required'
  );
  let current = dirname(path);
  for (;;) {
    const actual = await lstat(current, { bigint: true });
    requireRecovery(
      actual.isDirectory() &&
        !actual.isSymbolicLink() &&
        actual.uid === 0n &&
        (actual.mode & 0o022n) === 0n &&
        (await realpath(current)) === current,
      'Protected operator key ancestry differs'
    );
    const parent = dirname(current);
    if (parent === current) {
      return;
    }
    current = parent;
  }
}

function assertColdKeyStat(
  actual: BigIntStats,
  input: RecoveryColdProtectedInput | RecoveryColdAuthorityProtectedInput
): void {
  requireRecovery(
    actual.isFile() &&
      !actual.isSymbolicLink() &&
      actual.nlink === 1n &&
      actual.uid === 0n &&
      actual.gid === BigInt(input.original.gid) &&
      (actual.mode & 0o7777n) === BigInt(input.original.mode) &&
      actual.size === BigInt(input.bytes),
    'Actual operator-owned nonwritable key file required'
  );
  for (const field of ['dev', 'ino', 'ctimeNs', 'mtimeNs'] as const)
    requireRecovery(
      actual[field].toString() === input.original[field],
      'Original approved key-file physical binding changed'
    );
}

async function assertColdNormalKeyFile(
  owner: ColdOriginalProtectedInputOwner<RecoveryColdProtectedInput | RecoveryColdAuthorityProtectedInput>
): Promise<void> {
  requireRecovery(owner.file && owner.before && !owner.closeEntered, 'Original recipient key input is unavailable');
  await assertColdKeyAncestors(owner.input.reference.path);
  const named = await lstat(owner.input.reference.path, { bigint: true }),
    held = await owner.file.stat({ bigint: true });
  assertColdKeyStat(named, owner.input);
  assertColdKeyStat(held, owner.input);
  for (const field of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'nlink', 'uid', 'gid'] as const) {
    requireRecovery(
      owner.before[field] === held[field] && held[field] === named[field],
      'Original recipient key input was replaced'
    );
  }
  requireRecovery(
    (await realpath(owner.input.reference.path)) === owner.input.reference.path,
    'Recipient key path aliases another object'
  );
}

async function readOriginalColdProtectedInput(
  owner: ColdOriginalProtectedInputOwner<RecoveryColdProtectedInput | RecoveryColdAuthorityProtectedInput>
): Promise<Buffer> {
  await assertColdKeyAncestors(owner.input.reference.path);
  const before = await lstat(owner.input.reference.path, { bigint: true });
  assertColdKeyStat(before, owner.input);
  owner.before = before;
  owner.opening = open(owner.input.reference.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const file = await owner.opening;
  owner.file = file;
  await assertColdNormalKeyFile(owner);
  const bytes = Buffer.alloc(owner.input.bytes);
  let position = 0;
  try {
    while (position < bytes.length) {
      const actual = await file.read(bytes, position, bytes.length - position, position);
      requireRecovery(
        actual.bytesRead > 0 && actual.bytesRead <= bytes.length - position,
        'Original independent key input truncated'
      );
      position += actual.bytesRead;
    }
    requireRecovery(
      (await file.read(Buffer.alloc(1), 0, 1, position)).bytesRead === 0 &&
        createHash('sha256').update(bytes).digest('hex') === owner.input.reference.sha256,
      'Original independent key input bytes differ'
    );
    await assertColdNormalKeyFile(owner);
    return bytes;
  } catch (error) {
    bytes.fill(0);
    owner.first ??= { actual: error };
    throw owner.first.actual;
  }
}

/** Closed independently qualified facts, not a same-server success boolean or source-self approval.
 * Its exact protected reference is part of the current A-approved original deployment input. */
export function requireOriginalColdPostgresQualificationBytes(
  bytes: Buffer,
  record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>
): void {
  const pg = record.postgres,
    q = pg.qualification;
  requireRecovery(
    bytes.length > 0 &&
      bytes.length <= 262144 &&
      bytes.length === q.input.bytes &&
      createHash('sha256').update(bytes).digest('hex') === q.input.reference.sha256,
    'Original independently qualified PG fact file differs'
  );
  const expected = {
    version: 1,
    profile: 'gaia-qualified-original-postgres-configuration-v1',
    deploymentId: record.deploymentId,
    sourceVmId: record.sourceVmId,
    sourceService: record.backend.service,
    sourceFilesystemNamespace: record.backend.filesystemNamespace,
    toolProfileSha256: pg.toolProfileSha256,
    schemaProfileSha256: pg.schemaProfileSha256,
    postgresBuildSha256: q.postgresBuildSha256,
    parserProfileSha256: q.parserProfileSha256,
    configurationSha256: q.configurationSha256,
    maxIdentifierLength: 63
  };
  requireRecovery(
    Buffer.from(JSON.stringify(expected) + '\n').equals(bytes),
    'Original PG qualification facts do not equal the approved source/configuration/tool association'
  );
}

export interface RecoveryColdNormalPermissionQualificationV1 {
  readonly version: 1;
  readonly profile: 'gaia-original-service-native-permission-qualification-v1';
  readonly backendRecordSha256: string;
  readonly sourceService: Readonly<{ unit: string; invocationId: string }>;
  readonly filesystemNamespace: Readonly<RecoveryColdSourceFilesystemNamespace>;
  readonly credentials: Readonly<{
    uid: number;
    euid: number;
    fsuid: number;
    gid: number;
    egid: number;
    fsgid: number;
    rawSupplementaryGroups: readonly number[];
  }>;
  readonly sourceKernel: Readonly<{ release: string; version: string }>;
  readonly receiverKernel: Readonly<{ release: string; version: string }>;
  readonly privileges: Readonly<{
    capEffective: '0000000000000000';
    capPermitted: '0000000000000000';
    capInheritable: '0000000000000000';
    capAmbient: '0000000000000000';
    noNewPrivs: 1;
  }>;
  readonly cleanReceiverProfileSha256: string;
  readonly seccomp: Readonly<{ sourceMode: 0; sourceFilters: 0; receiverMode: 0; receiverFilters: 0 }>;
  readonly lsm: Readonly<
    | { kind: 'unconfined' }
    | {
        kind: 'apparmor-enforce';
        profileName: string;
        profileSha256: string;
        rawPolicySha256: string;
        rawPolicyAbi: number;
      }
  >;
}

export const COLD_RECEIVER_STATIC_UNIT_PROPERTIES = [
  'Id',
  'Names',
  'LoadState',
  'FragmentPath',
  'SourcePath',
  'DropInPaths',
  'Transient',
  'NeedDaemonReload',
  'Type',
  'User',
  'Group',
  'UMask',
  'WorkingDirectory',
  'RootDirectory',
  'RootImage',
  'ExecStartPre',
  'ExecStartPost',
  'ExecCondition',
  'Environment',
  'EnvironmentFiles',
  'PassEnvironment',
  'UnsetEnvironment',
  'NoNewPrivileges',
  'SystemCallFilter',
  'SystemCallArchitectures',
  'SystemCallErrorNumber',
  'SystemCallLog',
  'ProtectKernelTunables',
  'ProtectKernelModules',
  'ProtectControlGroups',
  'PrivateTmp',
  'ProtectHome',
  'PrivateUsers',
  'PrivateNetwork',
  'ProtectSystem',
  'RestrictAddressFamilies',
  'RestrictNamespaces',
  'MemoryDenyWriteExecute',
  'RestrictRealtime',
  'RestrictSUIDSGID',
  'LockPersonality',
  'Personality',
  'ProtectKernelLogs',
  'ProtectClock',
  'PrivateDevices',
  'AppArmorProfile',
  'SELinuxContext',
  'SmackProcessLabel',
  'CapabilityBoundingSet',
  'AmbientCapabilities',
  'SecureBits',
  'RestrictFileSystems',
  'InaccessiblePaths',
  'ReadOnlyPaths',
  'ReadWritePaths',
  'BindPaths',
  'BindReadOnlyPaths',
  'RuntimeDirectory',
  'RuntimeDirectoryMode'
] as const;

export interface RecoveryColdQualifiedReceiverLaunch {
  readonly version: 1;
  readonly profile: 'gaia-clean-systemd255-native-deny-v1';
  readonly purpose: 'source-Q' | 'target-R';
  readonly cleanReceiverProfileSha256: string;
  readonly kernel: Readonly<{
    architecture: 'x86_64';
    release: string;
    version: string;
    notesSha256: string;
    commandLineSha256: string;
  }>;
  readonly files: readonly Readonly<{ role: string; path: string; bytes: number; sha256: string }>[];
  readonly configuration: Readonly<{
    files: readonly Readonly<{ role: string; path: string; present: boolean; bytes: number; sha256: string | null }>[];
    directories: readonly Readonly<{
      path: string;
      entries: readonly Readonly<{ name: string; kind: 'regular' | 'directory' }>[];
    }>[];
  }>;
  readonly expectedUnitProperties: readonly Readonly<{
    name: string;
    representation: 'line' | 'omitted-empty-native';
    value: string | null;
  }>[];
  readonly manager: Readonly<{
    systemdVersion: string;
    pid1CommandLineSha256: string;
    globalSystemCallArchitectures: readonly [];
  }>;
  readonly expectedReceiverFilters: number;
}

export interface RecoveryColdNormalPermissionQualificationV2 extends Omit<
  RecoveryColdNormalPermissionQualificationV1,
  'version' | 'profile' | 'seccomp'
> {
  readonly version: 2;
  readonly profile: 'gaia-original-service-native-permission-qualification-v2';
  readonly seccomp: Readonly<{ sourceMode: 0; sourceFilters: 0; receiverMode: 2; receiverFilters: number }>;
  readonly receiverLaunch: Readonly<RecoveryColdQualifiedReceiverLaunch>;
}

export type RecoveryColdNormalPermissionQualification =
  RecoveryColdNormalPermissionQualificationV1 | RecoveryColdNormalPermissionQualificationV2;

/** Pure preallocation protection check; actual private native mount/currentness remains mandatory. */
export function requireRecoveryColdProtectedReceiverView(
  context: Readonly<Pick<RecoveryColdNormalAncestorContext, 'viewPrefixes'>>
): void {
  const protectedPaths = ['/home', '/root', '/run/user', '/proc', '/sys', '/dev'];
  for (const binding of context.viewPrefixes) {
    const prefix = binding.originalPrefix;
    requireRecovery(
      prefix !== '/' &&
        !protectedPaths.some(
          (path) => prefix === path || prefix.startsWith(path + '/') || path.startsWith(prefix + '/')
        ),
      'Source view cannot overmount or descend into fixed systemd protected runtime paths'
    );
  }
}

function coldReceiverSortedPaths(rows: readonly { path: string }[]): void {
  let prior: Buffer | undefined;
  for (const row of rows) {
    const path = Buffer.from(row.path);
    requireRecovery(
      prior === undefined || Buffer.compare(prior, path) < 0,
      'Complete receiver paths must be unique UTF8 ordered'
    );
    prior = path;
  }
}

/** Shape/current-selection comparison only. The actual held qualifier FD and native launch are authority. */
function parseColdQualifiedReceiverLaunch(
  value: unknown,
  expected: Readonly<{ purpose: 'source-Q' | 'target-R'; bootstrapUnitSha256: string }>,
  base: Readonly<RecoveryColdNormalPermissionQualificationV1>,
  receiverFilters: number
): Readonly<RecoveryColdQualifiedReceiverLaunch> {
  const row = deploymentRecord(value, [
      'version',
      'profile',
      'purpose',
      'cleanReceiverProfileSha256',
      'kernel',
      'files',
      'configuration',
      'expectedUnitProperties',
      'manager',
      'expectedReceiverFilters'
    ]),
    k = deploymentRecord(row.kernel, ['architecture', 'release', 'version', 'notesSha256', 'commandLineSha256']);
  requireRecovery(
    row.version === 1 &&
      row.profile === 'gaia-clean-systemd255-native-deny-v1' &&
      row.purpose === expected.purpose &&
      row.cleanReceiverProfileSha256 === base.cleanReceiverProfileSha256 &&
      k.architecture === 'x86_64' &&
      k.release === base.receiverKernel.release &&
      k.version === base.receiverKernel.version &&
      row.expectedReceiverFilters === receiverFilters,
    'Actual selected receiver/kernel/purpose/filter qualification differs'
  );
  const kernel = {
    architecture: 'x86_64' as const,
    release: base.receiverKernel.release,
    version: base.receiverKernel.version,
    notesSha256: deploymentDigest(k.notesSha256),
    commandLineSha256: deploymentDigest(k.commandLineSha256)
  };
  requireRecovery(
    Array.isArray(row.files) && row.files.length > 0 && row.files.length <= 512,
    'Bounded complete clean executable closure required'
  );
  const roles = [
    'kernel-boot',
    'kernel-config',
    'pid1',
    'systemd-executor',
    'libseccomp',
    'systemctl',
    'loader',
    'shared-library'
  ];
  const files = row.files.map((value) => {
    const f = deploymentRecord(value, ['role', 'path', 'bytes', 'sha256']),
      role = coldNormalNativeText(f.role, 32),
      path = coldNormalOriginalAbsolute(f.path),
      bytes = coldNormalNativeUint(f.bytes, Number.MAX_SAFE_INTEGER);
    requireRecovery(roles.includes(role) && bytes > 0, 'Unknown/empty receiver executable role');
    if (role === 'systemctl')
      requireRecovery(path === '/usr/bin/systemctl', 'Only the shipped fixed systemctl path is supported');
    return { role, path, bytes, sha256: deploymentDigest(f.sha256) };
  });
  coldReceiverSortedPaths(files);
  for (const role of ['kernel-boot', 'kernel-config', 'pid1', 'libseccomp', 'systemctl'])
    requireRecovery(
      files.some((value) => value.role === role),
      'Mandatory receiver executable closure role missing'
    );
  for (const role of ['pid1', 'systemctl', 'systemd-executor'])
    requireRecovery(files.filter((value) => value.role === role).length <= 1, 'Aliased fixed executable role');
  const config = deploymentRecord(row.configuration, ['files', 'directories']);
  requireRecovery(
    Array.isArray(config.files) &&
      config.files.length > 0 &&
      config.files.length <= 128 &&
      Array.isArray(config.directories) &&
      config.directories.length <= 128,
    'Complete bounded systemd configuration membership required'
  );
  const configurationFiles = config.files.map((value) => {
    const f = deploymentRecord(value, ['role', 'path', 'present', 'bytes', 'sha256']),
      role = coldNormalNativeText(f.role, 32),
      path = coldNormalOriginalAbsolute(f.path),
      bytes = coldNormalNativeUint(f.bytes, Number.MAX_SAFE_INTEGER);
    requireRecovery(
      ['bootstrap-unit', 'manager-main', 'manager-dropin'].includes(role) &&
        typeof f.present === 'boolean' &&
        (f.present ? bytes > 0 && typeof f.sha256 === 'string' : bytes === 0 && f.sha256 === null),
      'Exact present/absent systemd config closure required'
    );
    return { role, path, present: f.present, bytes, sha256: f.present ? deploymentDigest(f.sha256) : null };
  });
  coldReceiverSortedPaths(configurationFiles);
  const units = configurationFiles.filter((value) => value.role === 'bootstrap-unit');
  requireRecovery(
    units.length === 1 &&
      units[0].path === '/etc/systemd/system/gaia-cold-recovery-bootstrap.service' &&
      units[0].present &&
      units[0].sha256 === deploymentDigest(expected.bootstrapUnitSha256),
    'The unchanged shipped protected bootstrap unit must match selected runtime'
  );
  const directories = config.directories.map(
    (value): RecoveryColdQualifiedReceiverLaunch['configuration']['directories'][number] => {
      const d = deploymentRecord(value, ['path', 'entries']),
        path = coldNormalOriginalAbsolute(d.path);
      requireRecovery(
        Array.isArray(d.entries) && d.entries.length <= 512,
        'Bounded complete config directory membership required'
      );
      let previous: Buffer | undefined;
      const entries = d.entries.map(
        (value): RecoveryColdQualifiedReceiverLaunch['configuration']['directories'][number]['entries'][number] => {
          const e = deploymentRecord(value, ['name', 'kind']),
            name = coldNormalNativeText(e.name, 255),
            bytes = Buffer.from(name);
          requireRecovery(
            name !== '.' &&
              name !== '..' &&
              !name.includes('/') &&
              (!previous || Buffer.compare(previous, bytes) < 0) &&
              (e.kind === 'regular' || e.kind === 'directory'),
            'Unsupported/duplicate/nonordered systemd entry'
          );
          previous = bytes;
          return { name, kind: e.kind };
        }
      );
      if (path.endsWith('/gaia-cold-recovery-bootstrap.service.d'))
        requireRecovery(entries.length === 0, 'Unit drop-ins are unsupported by the fixed receiver profile');
      return { path, entries };
    }
  );
  coldReceiverSortedPaths(directories);
  requireRecovery(
    Array.isArray(row.expectedUnitProperties) &&
      row.expectedUnitProperties.length === COLD_RECEIVER_STATIC_UNIT_PROPERTIES.length,
    'Exact complete systemctl static property inventory required'
  );
  const omitted = new Set([
    'ExecStartPre',
    'ExecStartPost',
    'ExecCondition',
    'EnvironmentFiles',
    'BindPaths',
    'BindReadOnlyPaths'
  ]);
  const expectedUnitProperties = row.expectedUnitProperties.map((value, index) => {
    const p = deploymentRecord(value, ['name', 'representation', 'value']),
      name = COLD_RECEIVER_STATIC_UNIT_PROPERTIES[index];
    requireRecovery(p.name === name, 'Static systemctl property identity/order differs');
    if (p.representation === 'omitted-empty-native') {
      requireRecovery(
        omitted.has(name) && p.value === null,
        'Only independently qualified known-empty arrays may omit a native line'
      );
      return { name, representation: 'omitted-empty-native' as const, value: null };
    }
    requireRecovery(
      p.representation === 'line' &&
        typeof p.value === 'string' &&
        Buffer.byteLength(p.value) <= 4096 &&
        // eslint-disable-next-line no-control-regex -- Reject NUL in protected input.
        !/[\x00\r\n]/.test(p.value),
      'Exact bounded native property line required'
    );
    return { name, representation: 'line' as const, value: p.value };
  });
  const property = (name: string) => expectedUnitProperties.find((value) => value.name === name)?.value;
  requireRecovery(
    property('Id') === 'gaia-cold-recovery-bootstrap.service' &&
      property('LoadState') === 'loaded' &&
      property('FragmentPath') === units[0].path &&
      property('DropInPaths') === '' &&
      property('Transient') === 'no' &&
      property('NeedDaemonReload') === 'no' &&
      property('Type') === 'exec' &&
      property('NoNewPrivileges') === 'yes' &&
      property('SystemCallArchitectures') === 'native' &&
      property('ProtectKernelTunables') === 'yes' &&
      property('ProtectKernelModules') === 'yes' &&
      property('SystemCallFilter') === '~',
    'Fixed hardened receiver semantics cannot be weakened by selected property data'
  );
  const manager = deploymentRecord(row.manager, [
      'systemdVersion',
      'pid1CommandLineSha256',
      'globalSystemCallArchitectures'
    ]),
    systemdVersion = coldNormalNativeText(manager.systemdVersion, 1024);
  requireRecovery(
    /^255(?:[ .-]|$)/.test(systemdVersion) &&
      Array.isArray(manager.globalSystemCallArchitectures) &&
      manager.globalSystemCallArchitectures.length === 0,
    'Only independently qualified systemd255 with no global architecture filter supported'
  );

  return coldNormalFreezeData<RecoveryColdQualifiedReceiverLaunch>({
    version: 1,
    profile: 'gaia-clean-systemd255-native-deny-v1',
    purpose: expected.purpose,
    cleanReceiverProfileSha256: base.cleanReceiverProfileSha256,
    kernel,
    files,
    configuration: { files: configurationFiles, directories },
    expectedUnitProperties,
    manager: {
      systemdVersion,
      pid1CommandLineSha256: deploymentDigest(manager.pid1CommandLineSha256),
      globalSystemCallArchitectures: []
    },
    expectedReceiverFilters: receiverFilters
  });
}

export function parseRecoveryColdNormalPermissionQualificationBytes(
  bytes: Buffer,
  record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>,
  cleanReceiverProfileSha256: string,
  expected?: Readonly<{ purpose: 'source-Q' | 'target-R'; bootstrapUnitSha256: string }>
): Readonly<RecoveryColdNormalPermissionQualification> {
  const value = coldNormalQualificationJson(bytes);
  if (value !== null && typeof value === 'object' && 'version' in value && value.version === 1)
    return parseRecoveryColdNormalPermissionQualificationV1Bytes(bytes, record, cleanReceiverProfileSha256);
  const row = deploymentRecord(value, [
    'version',
    'profile',
    'backendRecordSha256',
    'sourceService',
    'filesystemNamespace',
    'credentials',
    'sourceKernel',
    'privileges',
    'receiverKernel',
    'cleanReceiverProfileSha256',
    'seccomp',
    'lsm',
    'receiverLaunch'
  ]);
  requireRecovery(
    row.version === 2 && row.profile === 'gaia-original-service-native-permission-qualification-v2' && expected,
    'Explicit v2 and actual selected receiver expectation required'
  );
  const sec = deploymentRecord(row.seccomp, ['sourceMode', 'sourceFilters', 'receiverMode', 'receiverFilters']),
    filters = coldNormalNativeUint(sec.receiverFilters);
  requireRecovery(
    sec.sourceMode === 0 && sec.sourceFilters === 0 && sec.receiverMode === 2 && filters > 0,
    'Original source Seccomp0 and independently qualified fixed receiver launch required'
  );
  const base = parseRecoveryColdNormalPermissionQualificationV1Bytes(
    Buffer.from(
      JSON.stringify({
        version: 1,
        profile: 'gaia-original-service-native-permission-qualification-v1',
        backendRecordSha256: row.backendRecordSha256,
        sourceService: row.sourceService,
        filesystemNamespace: row.filesystemNamespace,
        credentials: row.credentials,
        sourceKernel: row.sourceKernel,
        privileges: row.privileges,
        receiverKernel: row.receiverKernel,
        cleanReceiverProfileSha256: row.cleanReceiverProfileSha256,
        seccomp: { sourceMode: 0, sourceFilters: 0, receiverMode: 0, receiverFilters: 0 },
        lsm: row.lsm
      }) + '\n'
    ),
    record,
    cleanReceiverProfileSha256
  );
  const receiverLaunch = parseColdQualifiedReceiverLaunch(row.receiverLaunch, expected, base, filters),
    result: RecoveryColdNormalPermissionQualificationV2 = {
      ...base,
      version: 2,
      profile: 'gaia-original-service-native-permission-qualification-v2',
      seccomp: { sourceMode: 0, sourceFilters: 0, receiverMode: 2, receiverFilters: filters },
      receiverLaunch
    };
  requireRecovery(
    Buffer.from(JSON.stringify(result) + '\n').equals(bytes),
    'Receiver-v2 qualification must be exact canonical closed JSON+LF'
  );

  return coldNormalFreezeData(result);
}

export interface RecoveryColdNormalAncestorContext {
  readonly version: 1;
  readonly profile: 'gaia-qualified-original-service-ancestor-context-v1';
  readonly backendRecordSha256: string;
  readonly sourceService: Readonly<{ unit: string; invocationId: string }>;
  readonly filesystemNamespace: Readonly<RecoveryColdSourceFilesystemNamespace>;
  readonly viewPrefixes: RecoveryColdSourceFilesystemNamespace['bindings'];
  readonly rows: readonly Readonly<{
    path: string;
    rootOrdinal: number;
    relativePath: string;
    filesystemUuid: string;
    inode: string;
    mtimeNs: string;
    ctimeNs: string;
    uid: number;
    gid: number;
    mode: number;
    nlink: number;
    xattrs: readonly Readonly<{ name: string; bytes: number; valueBase64: string }>[];
  }>[];
}

function coldNormalServiceQualification(
  row: Record<string, unknown>,
  record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>
) {
  const service = deploymentRecord(row.sourceService, ['unit', 'invocationId']),
    unit = coldNormalNativeText(service.unit, 255),
    invocationId = coldNormalNativeText(service.invocationId, 32),
    filesystemNamespace = parseOriginalColdFilesystemNamespace(row.filesystemNamespace),
    backendRecordSha256 = createHash('sha256')
      .update(Buffer.from(JSON.stringify(record.backend.record) + '\n'))
      .digest('hex');
  requireRecovery(
    /^[\x21-\x7e]+$/.test(unit) &&
      !unit.includes('/') &&
      /^[a-f0-9]{32}$/.test(invocationId) &&
      unit === record.backend.service.serviceId &&
      invocationId === record.backend.service.invocationId &&
      row.backendRecordSha256 === backendRecordSha256 &&
      JSON.stringify(filesystemNamespace) === JSON.stringify(record.backend.filesystemNamespace),
    'Independent source service/invocation/first-load/namespace qualification differs'
  );
  return { backendRecordSha256, sourceService: { unit, invocationId }, filesystemNamespace };
}

/** Strict DATA only. Genuine protected A input provenance, native credentials/LSM and same-child checks remain separate. */
function parseRecoveryColdNormalPermissionQualificationV1Bytes(
  bytes: Buffer,
  record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>,
  cleanReceiverProfileSha256: string
): Readonly<RecoveryColdNormalPermissionQualificationV1> {
  const row = deploymentRecord(coldNormalQualificationJson(bytes), [
    'version',
    'profile',
    'backendRecordSha256',
    'sourceService',
    'filesystemNamespace',
    'credentials',
    'sourceKernel',
    'privileges',
    'receiverKernel',
    'cleanReceiverProfileSha256',
    'seccomp',
    'lsm'
  ]);
  requireRecovery(
    row.version === 1 &&
      row.profile === 'gaia-original-service-native-permission-qualification-v1' &&
      row.cleanReceiverProfileSha256 === deploymentDigest(cleanReceiverProfileSha256),
    'Exact independently selected receiver qualification required'
  );
  const common = coldNormalServiceQualification(row, record),
    c = deploymentRecord(row.credentials, ['uid', 'euid', 'fsuid', 'gid', 'egid', 'fsgid', 'rawSupplementaryGroups']),
    uid = coldNormalNativeUint(c.uid),
    euid = coldNormalNativeUint(c.euid),
    fsuid = coldNormalNativeUint(c.fsuid),
    gid = coldNormalNativeUint(c.gid),
    egid = coldNormalNativeUint(c.egid),
    fsgid = coldNormalNativeUint(c.fsgid),
    observed = record.backend.record.process.credentials;
  requireRecovery(
    uid > 0 &&
      uid === euid &&
      uid === fsuid &&
      gid > 0 &&
      gid === egid &&
      gid === fsgid &&
      observed.availability === 'observed' &&
      observed.platform === 'linux' &&
      observed.uid === uid &&
      observed.euid === euid &&
      observed.gid === gid &&
      observed.egid === egid &&
      Array.isArray(c.rawSupplementaryGroups) &&
      c.rawSupplementaryGroups.length <= 65536,
    'Exact supported nonroot equal-ID actual first-load credentials required'
  );
  const rawSupplementaryGroups = c.rawSupplementaryGroups.map((value) => coldNormalNativeUint(value));
  requireRecovery(
    new Set(rawSupplementaryGroups).size === rawSupplementaryGroups.length,
    'Duplicate raw supplementary group identity'
  );
  // Node getgroups() observation is preserved separately. It is NEVER used as the raw setgroups vector.
  const kernel = (value: unknown) => {
    const k = deploymentRecord(value, ['release', 'version']);
    return {
      release: coldNormalNativeText(k.release, 256),
      version: coldNormalNativeText(k.version, 1024)
    };
  };
  const sourceKernel = kernel(row.sourceKernel),
    receiverKernel = kernel(row.receiverKernel),
    p = deploymentRecord(row.privileges, [
      'capEffective',
      'capPermitted',
      'capInheritable',
      'capAmbient',
      'noNewPrivs'
    ]),
    sec = deploymentRecord(row.seccomp, ['sourceMode', 'sourceFilters', 'receiverMode', 'receiverFilters']);
  requireRecovery(
    p.capEffective === '0000000000000000' &&
      p.capPermitted === '0000000000000000' &&
      p.capInheritable === '0000000000000000' &&
      p.capAmbient === '0000000000000000' &&
      p.noNewPrivs === 1 &&
      sec.sourceMode === 0 &&
      sec.sourceFilters === 0 &&
      sec.receiverMode === 0 &&
      sec.receiverFilters === 0,
    'Only independent cap0+nnp/no-seccomp source and receiver profile is supported'
  );
  requireRecovery(
    row.lsm !== null && typeof row.lsm === 'object' && !Array.isArray(row.lsm),
    'Exact supported LSM qualification required'
  );
  const kind = (row.lsm as Record<string, unknown>).kind;
  let lsm: RecoveryColdNormalPermissionQualification['lsm'];
  if (kind === 'unconfined') {
    deploymentRecord(row.lsm, ['kind']);
    lsm = { kind: 'unconfined' };
  } else {
    const l = deploymentRecord(row.lsm, ['kind', 'profileName', 'profileSha256', 'rawPolicySha256', 'rawPolicyAbi']),
      name = coldNormalNativeText(l.profileName, 255);
    requireRecovery(
      kind === 'apparmor-enforce' && !/[\s:&]/u.test(name) && !name.includes('//'),
      'Only one exact enforcing preloaded root-namespace AppArmor profile is supported'
    );
    lsm = {
      kind: 'apparmor-enforce',
      profileName: name,
      profileSha256: deploymentDigest(l.profileSha256),
      rawPolicySha256: deploymentDigest(l.rawPolicySha256),
      rawPolicyAbi: coldNormalNativeUint(l.rawPolicyAbi)
    };
  }
  const result: RecoveryColdNormalPermissionQualificationV1 = {
    version: 1,
    profile: 'gaia-original-service-native-permission-qualification-v1',
    ...common,
    credentials: { uid, euid, fsuid, gid, egid, fsgid, rawSupplementaryGroups },
    sourceKernel,
    privileges: {
      capEffective: '0000000000000000',
      capPermitted: '0000000000000000',
      capInheritable: '0000000000000000',
      capAmbient: '0000000000000000',
      noNewPrivs: 1
    },
    receiverKernel,
    cleanReceiverProfileSha256,
    seccomp: { sourceMode: 0, sourceFilters: 0, receiverMode: 0, receiverFilters: 0 },
    lsm
  };
  requireRecovery(
    Buffer.from(JSON.stringify(result) + '\n').equals(bytes),
    'Native qualification must be exact canonical closed JSON+LF'
  );

  return coldNormalFreezeData(result);
}

/** Exact independently qualified ancestor DATA. No chmod/ACL interpretation or permission simulation. */
export function parseRecoveryColdNormalAncestorContextBytes(
  bytes: Buffer,
  record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>
): Readonly<RecoveryColdNormalAncestorContext> {
  const row = deploymentRecord(coldNormalQualificationJson(bytes), [
    'version',
    'profile',
    'backendRecordSha256',
    'sourceService',
    'filesystemNamespace',
    'viewPrefixes',
    'rows'
  ]);
  requireRecovery(
    row.version === 1 && row.profile === 'gaia-qualified-original-service-ancestor-context-v1',
    'Exact original ancestor context required'
  );
  const common = coldNormalServiceQualification(row, record),
    namespace = common.filesystemNamespace;
  requireRecovery(
    Array.isArray(row.viewPrefixes) && row.viewPrefixes.length > 0 && row.viewPrefixes.length <= 128,
    'Complete bounded approved original read-only view prefixes required'
  );
  const mapping = (path: string) => {
    const choices = namespace.bindings.filter(
      (b) => b.originalPrefix === '/' || path === b.originalPrefix || path.startsWith(b.originalPrefix + '/')
    );
    choices.sort((a, b) => b.originalPrefix.length - a.originalPrefix.length);
    const selected = choices[0];
    requireRecovery(selected, 'Ancestor is outside independently captured original namespace');
    const descendantOffset = selected.originalPrefix === '/' ? 1 : selected.originalPrefix.length + 1;
    const suffix = path === selected.originalPrefix ? '' : path.slice(descendantOffset);
    return {
      rootOrdinal: selected.rootOrdinal,
      relativePath: [selected.relativePrefix, suffix].filter(Boolean).join('/'),
      filesystemUuid: selected.filesystemUuid
    };
  };
  const forbidden = [
    '/proc',
    '/sys',
    '/dev',
    '/run/gaia-recovery',
    '/opt/gaia/node',
    '/opt/gaia-recovery',
    '/opt/gaia/machine-publisher-tools'
  ];
  const prefixes = row.viewPrefixes.map((value) => {
    const r = deploymentRecord(value, ['originalPrefix', 'rootOrdinal', 'relativePrefix', 'filesystemUuid']),
      path = coldNormalOriginalAbsolute(r.originalPrefix),
      m = mapping(path);
    requireRecovery(
      path !== '/' &&
        !forbidden.some((p) => p === path || p.startsWith(path + '/') || path.startsWith(p + '/')) &&
        r.rootOrdinal === m.rootOrdinal &&
        r.relativePrefix === m.relativePath &&
        r.filesystemUuid === m.filesystemUuid,
      'Unsafe/uncaptured or detached original view prefix'
    );
    return {
      originalPrefix: path,
      rootOrdinal: m.rootOrdinal,
      relativePrefix: m.relativePath,
      filesystemUuid: m.filesystemUuid
    };
  });
  for (let i = 0; i < prefixes.length; i++) {
    requireRecovery(
      i === 0 ||
        Buffer.compare(Buffer.from(prefixes[i - 1].originalPrefix), Buffer.from(prefixes[i].originalPrefix)) < 0,
      'View prefixes must be unique UTF8 ordered'
    );
    requireRecovery(
      !prefixes.slice(0, i).some((p) => prefixes[i].originalPrefix.startsWith(p.originalPrefix + '/')),
      'Overlapping original view prefixes'
    );
  }
  const expected = new Set<string>(['/']);
  for (const prefix of prefixes) {
    let current = '';
    for (const part of prefix.originalPrefix.slice(1).split('/')) {
      current += '/' + part;
      expected.add(current);
    }
  }
  requireRecovery(
    Array.isArray(row.rows) && row.rows.length === expected.size,
    'Complete exact ancestor union required'
  );
  const names = [...expected].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const decimal = (value: unknown) => {
    requireRecovery(
      typeof value === 'string' && /^(0|[1-9]\d{0,29})$/.test(value),
      'Canonical native identity/timestamp required'
    );
    return value;
  };
  const rows = row.rows.map((value, index) => {
    const r = deploymentRecord(value, [
        'path',
        'rootOrdinal',
        'relativePath',
        'filesystemUuid',
        'inode',
        'mtimeNs',
        'ctimeNs',
        'uid',
        'gid',
        'mode',
        'nlink',
        'xattrs'
      ]),
      path = coldNormalOriginalAbsolute(r.path),
      m = mapping(path),
      mode = coldNormalNativeUint(r.mode, 0o177777),
      nlink = coldNormalNativeUint(r.nlink);
    requireRecovery(
      path === names[index] &&
        r.rootOrdinal === m.rootOrdinal &&
        r.relativePath === m.relativePath &&
        r.filesystemUuid === m.filesystemUuid &&
        (mode & 0o170000) === 0o040000 &&
        nlink > 0 &&
        Array.isArray(r.xattrs),
      'Exact original directory ancestor/security membership required'
    );
    const xattrs = r.xattrs.map((value) => {
      const a = deploymentRecord(value, ['name', 'bytes', 'valueBase64']),
        name = coldNormalNativeText(a.name, 255),
        length = coldNormalNativeUint(a.bytes, 65536);
      requireRecovery(typeof a.valueBase64 === 'string', 'Canonical complete raw xattr bytes required');
      const data = Buffer.from(a.valueBase64, 'base64');
      requireRecovery(
        data.length === length && data.toString('base64') === a.valueBase64,
        'Raw ACL/xattr bytes differ from canonical length/value'
      );
      return { name, bytes: length, valueBase64: a.valueBase64 };
    });
    for (let i = 1; i < xattrs.length; i++)
      requireRecovery(
        Buffer.compare(Buffer.from(xattrs[i - 1].name), Buffer.from(xattrs[i].name)) < 0,
        'Complete raw xattrs must be unique UTF8 ordered'
      );
    return {
      path,
      rootOrdinal: m.rootOrdinal,
      relativePath: m.relativePath,
      filesystemUuid: m.filesystemUuid,
      inode: decimal(r.inode),
      mtimeNs: decimal(r.mtimeNs),
      ctimeNs: decimal(r.ctimeNs),
      uid: coldNormalNativeUint(r.uid),
      gid: coldNormalNativeUint(r.gid),
      mode,
      nlink,
      xattrs
    };
  });
  const result: RecoveryColdNormalAncestorContext = {
    version: 1,
    profile: 'gaia-qualified-original-service-ancestor-context-v1',
    ...common,
    viewPrefixes: prefixes,
    rows
  };
  requireRecovery(
    Buffer.from(JSON.stringify(result) + '\n').equals(bytes),
    'Ancestor context must be exact canonical closed JSON+LF'
  );
  return coldNormalFreezeData(result);
}

/** DATA derivation only. The protected template/accepted admin/upload FDs are checked by the
 * factory below. No future source file tuple or A ETag is invented by these expected bytes. */
export function deriveRecoveryColdSourceRuntimeTemplateBytes(
  templateBytes: Buffer,
  input: Readonly<{
    bootstrap: Readonly<RecoveryColdIssuerBootstrapEnrollmentV2>;
    administration: RecoveryOriginalColdSourceEnrollmentAdministration['request'];
    upload: RecoveryOriginalColdSourceEnrollmentAdministration['upload'];
    staticEnrollment: Readonly<{
      deploymentId: string;
      normalIo: { enrollmentId: string };
      sourceVm: { vmId: string };
      sourceDatabaseProfile: RecoveryColdEnrollment['sourceDatabaseProfile'];
      currentIssuer: RecoveryColdEnrollment['currentIssuer'];
      trustedObserver: Pick<RecoveryColdEnrollment['trustedObserver'], 'toolProfileSha256' | 'schemaProfileSha256'>;
    }>;
  }>
): Readonly<{ bytes: Buffer; record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>; sha256: string }> {
  requireRecovery(
    Buffer.isBuffer(templateBytes) && templateBytes.length > 0 && templateBytes.length <= 1048576,
    'Complete independently approved runtime materialization template exceeds1MiB'
  );
  const row = deploymentRecord(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(templateBytes)), [
      'version',
      'profile',
      'bootstrapEnrollmentSha256',
      'bootstrapAttemptId',
      'configurationRecordSha256',
      'uploadReceipt',
      'uploadRequestBodySha256',
      'staticEnrollmentSha256',
      'runtimeTemplate'
    ]),
    admin = input.administration,
    bootstrap = input.bootstrap,
    upload = input.upload;
  requireRecovery(
    row.version === 1 &&
      row.profile === 'gaia-qualified-source-runtime-materialization-template-v1' &&
      row.bootstrapEnrollmentSha256 === recoveryDeploymentDigest(bootstrap) &&
      row.bootstrapAttemptId === bootstrap.bootstrapAttemptId &&
      row.configurationRecordSha256 === upload.custody.configurationRecordSha256 &&
      row.uploadRequestBodySha256 === upload.custody.requestBodySha256 &&
      row.staticEnrollmentSha256 === admin.staticEnrollmentSha256 &&
      recoveryDeploymentDigest(input.staticEnrollment) === admin.staticEnrollmentSha256,
    'Independent runtime template/static enrollment/original upload metadata differs'
  );
  const receipt = deploymentRecord(row.uploadReceipt, ['path', 'sha256']);
  requireRecovery(
    receipt.path === upload.custody.reference.path &&
      receipt.sha256 === upload.custody.reference.sha256 &&
      admin.uploadReceipt.path === receipt.path &&
      admin.uploadReceipt.sha256 === receipt.sha256 &&
      admin.configurationRecordSha256 === row.configurationRecordSha256 &&
      admin.uploadRequestBodySha256 === row.uploadRequestBodySha256 &&
      admin.bootstrapAttemptId === bootstrap.bootstrapAttemptId &&
      admin.uploadNonce === upload.custody.nonce,
    'Runtime qualification must bind SAME actual admin request and source upload receipt'
  );
  const expectedSubject = bootstrap.sourceSubject,
    principal = admin.sourcePrincipal;
  requireRecovery(
    principal.machineId === expectedSubject.machineId &&
      principal.computerId === expectedSubject.computerId &&
      principal.userId === expectedSubject.userId &&
      principal.publicKeySha256 === expectedSubject.publicKeySha256 &&
      principal.assignmentGeneration === expectedSubject.assignmentGeneration,
    'Independent original source subject changed'
  );
  const enrolled = input.staticEnrollment;
  requireRecovery(
    enrolled.deploymentId === bootstrap.deploymentId &&
      enrolled.normalIo.enrollmentId === bootstrap.enrollmentId &&
      enrolled.sourceVm.vmId === bootstrap.sourceVmId &&
      enrolled.sourceDatabaseProfile === bootstrap.sourceDatabaseProfile &&
      JSON.stringify(enrolled.currentIssuer) === JSON.stringify(bootstrap.currentIssuer),
    'Protected static enrollment differs from genuine bootstrap'
  );
  const rt = deploymentRecord(row.runtimeTemplate, [
      'version',
      'profile',
      'deploymentId',
      'sourceVmId',
      'sourceDatabaseProfile',
      'backend',
      'postgres'
    ]),
    backend = deploymentRecord(rt.backend, [
      'service',
      'filesystemNamespace',
      'permissionQualifier',
      'ancestorContext'
    ]);
  requireRecovery(
    rt.version === 1 && rt.profile === 'gaia-original-source-runtime-input-v1',
    'Original independently protected qualification-template profile required'
  );
  const bytes = Buffer.from(
    JSON.stringify({
      version: upload.executionContext ? 2 : rt.version,
      profile: upload.executionContext ? 'gaia-original-source-runtime-input-v2' : rt.profile,
      deploymentId: rt.deploymentId,
      sourceVmId: rt.sourceVmId,
      sourceDatabaseProfile: rt.sourceDatabaseProfile,
      backend: {
        service: backend.service,
        record: upload.record,
        filesystemNamespace: backend.filesystemNamespace,
        permissionQualifier: backend.permissionQualifier,
        ancestorContext: backend.ancestorContext,
        ...(upload.executionContext ? { executionContext: upload.executionContext } : {})
      },
      postgres: rt.postgres
    }) + '\n'
  );
  requireRecovery(
    bytes.length > 0 && bytes.length <= 262144,
    'Complete genuine source-runtime output exceeds256KiB before any output or authority mutation'
  );
  const record = parseOriginalColdSourceRuntimeInputBytes(bytes, enrolled),
    actual = record.backend.service;
  requireRecovery(
    Object.keys(bootstrap.sourceService).every(
      (key) => Reflect.get(actual, key) === Reflect.get(bootstrap.sourceService, key)
    ) && JSON.stringify(record.backend.record) === JSON.stringify(upload.record),
    'Qualified template must retain SAME actual first-load/service/code record'
  );
  if (upload.executionContext)
    requireRecovery(
      record.version === 2 &&
        JSON.stringify(record.backend.executionContext) === JSON.stringify(upload.executionContext),
      'Actual uploaded context must independently join SAME protected qualification-template service dynamics before materialization'
    );
  requireRecoveryColdNormalConfigurationReplaySupport(record.backend.record);
  requireRecovery(
    Buffer.from(JSON.stringify(row) + '\n').equals(templateBytes),
    'Runtime materialization template must be canonical JSON+ONE LF'
  );

  return Object.freeze({ bytes, record, sha256: createHash('sha256').update(bytes).digest('hex') });
}

export interface RecoveryHeldColdSourceRuntimeMaterializationInput {
  readonly kind: 'original-qualified-source-runtime-materialization-input';
  readonly administration: RecoveryOriginalColdSourceEnrollmentAdministration;
  readonly enrollment: Readonly<RecoveryColdEnrollmentStatic>;
  readonly record: Readonly<RecoveryColdOriginalSourceRuntimeRecord>;
  readonly expectedBytes: number;
  readonly expectedContentSha256: string;
}

interface OriginalColdRuntimeMaterializationInput {
  readonly administration: RecoveryOriginalColdSourceEnrollmentAdministration;
  readonly owners: ColdOriginalProtectedInputOwner<RecoveryColdAuthorityProtectedInput>[];
  readonly buffers: Buffer[];
  keeper: ReturnType<typeof setInterval>;
  active: boolean;
  ownerOpeningEntered?: boolean;
  loan?: RecoveryHeldColdSourceRuntimeMaterializationInput;
  actual?: Promise<unknown>;
  bytes?: Buffer;
  first?: { actual: unknown };
}

const originalRuntimeMaterializationInputs = new WeakMap<
  RecoveryHeldColdSourceRuntimeMaterializationInput,
  OriginalColdRuntimeMaterializationInput
>();

const retainedRuntimeMaterializationInputs = new Set<OriginalColdRuntimeMaterializationInput>();

/** Own actual protected static/template/PG/permission/ancestor originals through the callback. The
 * callback receives expected DATA only; final file publication must follow SAME actual pending ACK. */
const retainedRuntimeMaterializationAuthorizations = new Set<Promise<void>>();

export function withOriginalRecoveryColdSourceRuntimeMaterializationInput<T>(
  administration: RecoveryOriginalColdSourceEnrollmentAdministration,
  staticInput: RecoveryColdAuthorityProtectedInput,
  use: (loan: RecoveryHeldColdSourceRuntimeMaterializationInput) => Promise<T>
): Promise<T> {
  claimOriginalColdSourceEnrollmentAdministrationEffect(administration, 'input'); // Before first authorization await or caller input getter.
  const authorization = assertOriginalColdSourceEnrollmentAdministration(administration);
  retainedRuntimeMaterializationAuthorizations.add(authorization);
  void authorization.then(
    () => {},
    () => {}
  );

  return authorization.then(
    () => {
      const actual = withAuthorizedRecoveryColdSourceRuntimeMaterializationInput(administration, staticInput, use);
      retainedRuntimeMaterializationAuthorizations.delete(authorization);
      return actual;
    },
    (error) => {
      retainedRuntimeMaterializationAuthorizations.delete(authorization);
      throw new ColdSourceRuntimeMaterializationRefusal(error);
    }
  );
}

function withAuthorizedRecoveryColdSourceRuntimeMaterializationInput<T>(
  administration: RecoveryOriginalColdSourceEnrollmentAdministration,
  staticInput: RecoveryColdAuthorityProtectedInput,
  use: (loan: RecoveryHeldColdSourceRuntimeMaterializationInput) => Promise<T>
): Promise<T> {
  const state: OriginalColdRuntimeMaterializationInput = {
    administration,
    owners: [],
    buffers: [],
    keeper: undefined!,
    active: false
  };
  // Install strong custody synchronously; this is not a source/capture/normal-I/O grant.
  state.keeper = setInterval(() => {
    void state.owners.length;
  }, 250);
  retainedRuntimeMaterializationInputs.add(state);
  const actual = (async () => {
    let result: T | undefined;
    try {
      assertOriginalColdSourceEnrollmentAdministrationEffect(administration);
      await assertOriginalColdSourceEnrollmentAdministration(administration);
      assertOriginalColdSourceEnrollmentAdministrationEffect(administration);
      const staticRef = parseRecoveryColdAuthorityProtectedInput(staticInput),
        templateRef = parseRecoveryColdAuthorityProtectedInput(administration.request.qualificationTemplate);
      requireRecovery(
        staticRef.bytes <= 262144 &&
          staticRef.reference.path !== templateRef.reference.path &&
          staticRef.original.dev + ':' + staticRef.original.ino !==
            templateRef.original.dev + ':' + templateRef.original.ino,
        'Static enrollment/template must be distinct bounded protected originals'
      );
      const acquire = async (input: RecoveryColdAuthorityProtectedInput): Promise<Buffer> => {
        const owner: ColdOriginalProtectedInputOwner<RecoveryColdAuthorityProtectedInput> = {
          input,
          closeEntered: false,
          closeReturned: false
        };
        requireRecovery(
          !state.owners.some(
            (value) =>
              value.input.reference.path === input.reference.path ||
              value.input.original.dev + ':' + value.input.original.ino ===
                input.original.dev + ':' + input.original.ino
          ),
          'Independent source qualification input roles cannot alias'
        );
        state.owners.push(owner);
        const bytes = await readOriginalColdProtectedInput(owner);
        state.buffers.push(bytes);
        return bytes;
      };
      const staticBytes = await acquire(staticRef),
        staticEnrollment = parseRecoveryColdEnrollmentStatic(
          JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(staticBytes))
        );
      requireRecovery(
        Buffer.from(JSON.stringify(staticEnrollment) + '\n').equals(staticBytes),
        'Protected static enrollment must be exact canonical bytes'
      );
      const templateBytes = await acquire(templateRef),
        derived = deriveRecoveryColdSourceRuntimeTemplateBytes(templateBytes, {
          bootstrap: administration.bootstrap,
          administration: administration.request,
          upload: administration.upload,
          staticEnrollment
        });
      state.bytes = derived.bytes;
      state.buffers.push(derived.bytes);
      const pgBytes = await acquire(derived.record.postgres.qualification.input);
      requireOriginalColdPostgresQualificationBytes(pgBytes, derived.record);
      const permissionBytes = await acquire(derived.record.backend.permissionQualifier),
        runtime = staticEnrollment.trustedObserver.runtime,
        receiverSha256 = recoveryDeploymentDigest({
          version: 1,
          profile: 'gaia-cold-normal-configuration-clean-receiver-v1',
          purpose: 'source-Q',
          runtime
        });
      const permission = parseRecoveryColdNormalPermissionQualificationBytes(
        permissionBytes,
        derived.record,
        receiverSha256,
        { purpose: 'source-Q', bootstrapUnitSha256: runtime.guestBootstrap.bootstrap.unitSha256 }
      );
      const ancestorBytes = await acquire(derived.record.backend.ancestorContext),
        ancestorData = parseRecoveryColdNormalAncestorContextBytes(ancestorBytes, derived.record);
      if (permission.version === 2) requireRecoveryColdProtectedReceiverView(ancestorData);
      await assertOriginalColdSourceEnrollmentAdministration(administration);
      for (const owner of state.owners) await assertColdNormalKeyFile(owner);
      const loan: RecoveryHeldColdSourceRuntimeMaterializationInput = Object.freeze({
        kind: 'original-qualified-source-runtime-materialization-input',
        administration,
        enrollment: staticEnrollment,
        record: derived.record,
        expectedBytes: derived.bytes.length,
        expectedContentSha256: derived.sha256
      });
      state.loan = loan;
      state.active = true;
      originalRuntimeMaterializationInputs.set(loan, state);
      result = await use(loan);
      await assertOriginalRecoveryColdSourceRuntimeMaterializationInput(loan);
      state.active = false;
    } catch (error_) {
      state.first ??= { actual: error_ };
      state.active = false;
    }
    for (const owner of state.owners) {
      if (owner.opening && !owner.file) return new Promise<never>(() => {});
      if (owner.file && !owner.closeEntered) {
        owner.closeEntered = true;
        try {
          owner.closePromise = owner.file.close();
          await owner.closePromise;
          owner.closeReturned = true;
        } catch (error_) {
          owner.first ??= { actual: error_ };
          state.first ??= { actual: error_ };
        }
      }
      if (owner.file && !owner.closeReturned) return new Promise<never>(() => {});
    }
    if (state.first) throw new ColdSourceRuntimeMaterializationRefusal(state.first.actual);
    for (const bytes of state.buffers) {
      bytes.fill(0);
    }
    clearInterval(state.keeper);
    retainedRuntimeMaterializationInputs.delete(state);
    return result as T;
  })();
  state.actual = actual;
  return actual;
}

class ColdSourceRuntimeMaterializationRefusal extends Error {
  readonly #original: unknown;
  readonly #originalRetained = true;

  constructor(actual: unknown) {
    super('Original independently qualified source-runtime materialization input refused');
    this.#original = actual;
  }

  get originalErrorRetained(): boolean {
    void this.#original;
    return this.#originalRetained;
  }
}

export async function assertOriginalRecoveryColdSourceRuntimeMaterializationInput(
  loan: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<void> {
  const state = originalRuntimeMaterializationInputs.get(loan);
  requireRecovery(
    state?.active && state.loan === loan && !state.first && state.bytes,
    'Same original active qualified runtime input required'
  );
  await assertOriginalColdSourceEnrollmentAdministration(state.administration);
  for (const owner of state.owners) {
    requireRecovery(!owner.first && !owner.closeEntered, 'Original qualification input failed/closed');
    await assertColdNormalKeyFile(owner);
  }
  requireRecovery(
    state.active &&
      state.bytes.length === loan.expectedBytes &&
      createHash('sha256').update(state.bytes).digest('hex') === loan.expectedContentSha256,
    'Original source-runtime private bytes changed'
  );
}

/** Consumes only original TLS/admin effect state; no parsed input or caller boolean grants. */
export function claimOriginalRecoveryColdSourceRuntimeOwner(
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): void {
  const state = originalRuntimeMaterializationInputs.get(input);
  requireRecovery(
    state?.active && state.loan === input && !state.first,
    'Same original active qualified runtime input required before owner getters'
  );
  requireRecovery(!state.ownerOpeningEntered, 'Original NONADMITTING owner is one-use');
  state.ownerOpeningEntered = true;
  assertOriginalColdSourceEnrollmentAdministrationEffect(state.administration);
}

export function claimOriginalRecoveryColdSourceRuntimeEffect(
  input: RecoveryHeldColdSourceRuntimeMaterializationInput,
  phase: 'pending' | 'materialization' | 'activation'
): void {
  const state = originalRuntimeMaterializationInputs.get(input);
  requireRecovery(
    state?.active && state.loan === input && !state.first,
    'Same original active qualified runtime input required before effect getters'
  );
  claimOriginalColdSourceEnrollmentAdministrationEffect(state.administration, phase);
}

export function assertOriginalRecoveryColdSourceRuntimeEffect(
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): void {
  const state = originalRuntimeMaterializationInputs.get(input);
  requireRecovery(
    state?.active && state.loan === input && !state.first,
    'Same original qualified runtime effect state required before getters'
  );
  assertOriginalColdSourceEnrollmentAdministrationEffect(state.administration);
}

export async function assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<void> {
  const state = originalRuntimeMaterializationInputs.get(input);
  requireRecovery(
    state?.active && state.loan === input && !state.first,
    'Same original active qualified runtime effect input required'
  );
  assertOriginalColdSourceEnrollmentAdministrationEffect(state.administration);
  await assertOriginalRecoveryColdSourceRuntimeMaterializationInput(input);
  assertOriginalColdSourceEnrollmentAdministrationEffect(state.administration);
}

export async function readOriginalRecoveryColdSourceRuntimeMaterializationBytes(
  loan: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<Buffer> {
  await assertOriginalRecoveryColdSourceRuntimeMaterializationInput(loan);
  return Buffer.from(originalRuntimeMaterializationInputs.get(loan)!.bytes!);
}

export interface RecoveryHeldColdMaterializedSourceRuntime {
  readonly kind: 'original-materialized-source-runtime';
  readonly input: Readonly<RecoveryColdAuthorityProtectedInput>;
  readonly file: FileHandle;
  readonly binding: Readonly<RecoveryBoundFile>;
}

interface OriginalMaterializedSourceRuntime {
  readonly pending: RecoveryOriginalColdSourceEnrollmentPending;
  readonly input: RecoveryHeldColdSourceRuntimeMaterializationInput;
  readonly directory: RecoveryHeldDirectory;
  readonly actuals: Promise<unknown>[];
  readonly buffers: Buffer[];
  keeper: ReturnType<typeof setInterval>;
  active: boolean;
  loan?: RecoveryHeldColdMaterializedSourceRuntime;
  opening?: Promise<FileHandle>;
  writer?: FileHandle;
  writerCloseEntered: boolean;
  writerCloseReturned: boolean;
  writerClose?: Promise<void>;
  readerOpening?: Promise<FileHandle>;
  reader?: FileHandle;
  readerCloseEntered: boolean;
  readerCloseReturned: boolean;
  readerClose?: Promise<void>;
  publicationEntered: boolean;
  publicationReturned: boolean;
  actual?: Promise<unknown>;
  first?: { actual: unknown };
}

const originalMaterializedSourceRuntime = new WeakMap<
  RecoveryHeldColdMaterializedSourceRuntime,
  OriginalMaterializedSourceRuntime
>();

const retainedMaterializedSourceRuntime = new Set<OriginalMaterializedSourceRuntime>();

/** Actual original external-root publication, only AFTER SAME positively acknowledged pending A
 * create. The writer's successful sole close precedes the no-overwrite final link. */
export function withOriginalRecoveryColdMaterializedSourceRuntime<T>(
  pending: RecoveryOriginalColdSourceEnrollmentPending,
  input: RecoveryHeldColdSourceRuntimeMaterializationInput,
  directory: RecoveryHeldDirectory,
  use: (loan: RecoveryHeldColdMaterializedSourceRuntime) => Promise<T>
): Promise<T> {
  claimOriginalColdSourceEnrollmentMaterialization(pending, input); // Exact private pending/input and one-use effect, before any await.
  const authorization = assertOriginalColdSourceEnrollmentPending(pending, input);
  retainedRuntimeMaterializationAuthorizations.add(authorization);
  void authorization.then(
    () => {},
    () => {}
  );

  return authorization.then(
    () => {
      const state: OriginalMaterializedSourceRuntime = {
        pending,
        input,
        directory,
        actuals: [],
        buffers: [],
        keeper: undefined!,
        active: false,
        writerCloseEntered: false,
        writerCloseReturned: false,
        readerCloseEntered: false,
        readerCloseReturned: false,
        publicationEntered: false,
        publicationReturned: false
      };
      state.keeper = setInterval(() => {
        void state.actuals.length;
      }, 250);
      retainedMaterializedSourceRuntime.add(state);
      const actual = useOriginalMaterializedSourceRuntime(state, use);
      state.actual = actual;
      retainedRuntimeMaterializationAuthorizations.delete(authorization);
      return actual;
    },
    (error) => {
      retainedRuntimeMaterializationAuthorizations.delete(authorization);
      throw new ColdSourceRuntimeMaterializationRefusal(error);
    }
  );
}

async function useOriginalMaterializedSourceRuntime<T>(
  state: OriginalMaterializedSourceRuntime,
  use: (loan: RecoveryHeldColdMaterializedSourceRuntime) => Promise<T>
): Promise<T> {
  let result: T | undefined;
  try {
    requireRecovery(
      process.platform === 'linux' && process.getuid?.() === 0 && process.getgid?.() === 0,
      'Actual independent root custodian required for protected source-runtime publication'
    );
    await assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(state.input);
    await assertOriginalColdSourceEnrollmentPending(state.pending, state.input);
    await assertRecoveryDirectory(state.directory);
    requireRecovery(
      state.directory.original.uid === 0n &&
        state.directory.original.gid === 0n &&
        (state.directory.original.mode & 0o7777n) === 0o700n,
      'Independent source-runtime output root must be actual protected root0700'
    );
    const attempt = state.input.administration.bootstrap.bootstrapAttemptId,
      pendingName = attempt + '.pending',
      finalName = attempt + '.json',
      names = await listRecoveryDirectory(state.directory, 4096);
    requireRecovery(
      !names.includes(pendingName) && !names.includes(finalName),
      'Existing or uncertain source-runtime publication is never overwritten/adopted'
    );
    const named = state.directory.path + '/' + finalName,
      pendingPath = recoveryDirectoryPath(state.directory) + '/' + pendingName,
      finalPath = recoveryDirectoryPath(state.directory) + '/' + finalName;
    await assertColdKeyAncestors(named);
    const bytes = await readOriginalRecoveryColdSourceRuntimeMaterializationBytes(state.input);
    state.buffers.push(bytes);
    requireRecovery(
      bytes.length === state.input.expectedBytes &&
        bytes.length > 0 &&
        bytes.length <= 262144 &&
        createHash('sha256').update(bytes).digest('hex') === state.input.expectedContentSha256,
      'Actual output prebudget/input bytes changed'
    );
    await assertOriginalColdSourceEnrollmentPending(state.pending, state.input);
    await assertOriginalRecoveryColdSourceRuntimeMaterializationInputForEffect(state.input);
    assertOriginalRecoveryColdSourceRuntimeEffect(state.input);
    state.opening = open(
      pendingPath,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      0o400
    );
    state.actuals.push(state.opening);
    state.writer = await state.opening;
    const birth = await state.writer.stat({ bigint: true });
    requireRecovery(
      birth.isFile() &&
        birth.nlink === 1n &&
        birth.uid === 0n &&
        birth.gid === 0n &&
        (birth.mode & 0o7777n) === 0o400n &&
        birth.size === 0n,
      'Exclusive root0400 source-runtime original required'
    );
    const writing = writeAll(state.writer, bytes);
    state.actuals.push(writing);
    await writing;
    const syncing = state.writer.sync();
    state.actuals.push(syncing);
    await syncing;
    const bindingPromise = bindPrivateFile(state.writer, {
      bytes: bytes.length,
      sha256: state.input.expectedContentSha256
    });
    state.actuals.push(bindingPromise);
    const original = await bindingPromise;
    const namedBefore = await lstat(pendingPath, { bigint: true });
    for (const key of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid', 'nlink'] as const)
      requireRecovery(namedBefore[key] === original.stat[key], 'Original closed-pending name/file identity differs');
    const parentBefore = state.directory.file.sync();
    state.actuals.push(parentBefore);
    await parentBefore;
    await assertRecoveryDirectory(state.directory);
    await assertOriginalColdSourceEnrollmentPending(state.pending, state.input);
    state.writerCloseEntered = true;
    state.writerClose = state.writer.close();
    state.actuals.push(state.writerClose);
    await state.writerClose;
    state.writerCloseReturned = true;
    const closed = await lstat(pendingPath, { bigint: true });
    for (const key of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid', 'nlink'] as const)
      requireRecovery(
        closed[key] === original.stat[key],
        'Sole-closed pending source runtime changed before publication'
      );
    state.publicationEntered = true;
    const linking = link(pendingPath, finalPath);
    state.actuals.push(linking);
    await linking;
    const unlinking = unlink(pendingPath);
    state.actuals.push(unlinking);
    await unlinking;
    const parentSync = state.directory.file.sync();
    state.actuals.push(parentSync);
    await parentSync;
    await assertRecoveryDirectory(state.directory);
    state.readerOpening = open(finalPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    state.actuals.push(state.readerOpening);
    state.reader = await state.readerOpening;
    const actual = await state.reader.stat({ bigint: true }),
      namedActual = await lstat(named, { bigint: true });
    requireRecovery(
      actual.isFile() &&
        !namedActual.isSymbolicLink() &&
        actual.nlink === 1n &&
        actual.dev === birth.dev &&
        actual.ino === birth.ino &&
        actual.size === BigInt(bytes.length) &&
        actual.uid === 0n &&
        actual.gid === 0n &&
        (actual.mode & 0o7777n) === 0o400n &&
        (await realpath(named)) === named,
      'Actual canonical final root0400 source runtime differs'
    );
    for (const key of ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'uid', 'gid', 'nlink'] as const)
      requireRecovery(actual[key] === namedActual[key], 'Actual final named source-runtime identity changed');
    const finalBinding = bindPrivateFile(state.reader, {
      bytes: bytes.length,
      sha256: state.input.expectedContentSha256
    });
    state.actuals.push(finalBinding);
    const binding = await finalBinding;
    const input = parseRecoveryColdAuthorityProtectedInput({
      reference: { path: named, sha256: binding.sha256 },
      bytes: binding.bytes,
      original: {
        dev: actual.dev.toString(),
        ino: actual.ino.toString(),
        ctimeNs: actual.ctimeNs.toString(),
        mtimeNs: actual.mtimeNs.toString(),
        uid: 0,
        gid: 0,
        mode: 0o400,
        nlink: 1
      }
    });
    state.publicationReturned = true;
    const loan: RecoveryHeldColdMaterializedSourceRuntime = Object.freeze({
      kind: 'original-materialized-source-runtime',
      input,
      file: state.reader,
      binding
    });
    state.loan = loan;
    state.active = true;
    originalMaterializedSourceRuntime.set(loan, state);
    await assertOriginalRecoveryColdMaterializedSourceRuntime(loan, state.pending, state.input);
    result = await use(loan);
    await assertOriginalRecoveryColdMaterializedSourceRuntime(loan, state.pending, state.input);
    state.active = false;
  } catch (error_) {
    state.first ??= { actual: error_ };
    state.active = false;
  }
  if (
    (state.opening && !state.writer) ||
    (state.readerOpening && !state.reader) ||
    (state.publicationEntered && !state.publicationReturned)
  )
    return new Promise<never>(() => {});
  if (state.writer && !state.writerCloseEntered) {
    state.writerCloseEntered = true;
    try {
      state.writerClose = state.writer.close();
      state.actuals.push(state.writerClose);
      await state.writerClose;
      state.writerCloseReturned = true;
    } catch (error_) {
      state.first ??= { actual: error_ };
    }
  }
  if (state.writer && !state.writerCloseReturned) return new Promise<never>(() => {});
  if (state.reader && !state.readerCloseEntered) {
    state.readerCloseEntered = true;
    try {
      state.readerClose = state.reader.close();
      state.actuals.push(state.readerClose);
      await state.readerClose;
      state.readerCloseReturned = true;
    } catch (error_) {
      state.first ??= { actual: error_ };
    }
  }
  if (state.reader && !state.readerCloseReturned) return new Promise<never>(() => {});
  if (state.first) throw new ColdSourceRuntimeMaterializationRefusal(state.first.actual);
  for (const bytes of state.buffers) {
    bytes.fill(0);
  }
  clearInterval(state.keeper);
  retainedMaterializedSourceRuntime.delete(state);
  return result as T;
}

export async function assertOriginalRecoveryColdMaterializedSourceRuntime(
  loan: RecoveryHeldColdMaterializedSourceRuntime,
  pending: RecoveryOriginalColdSourceEnrollmentPending,
  input: RecoveryHeldColdSourceRuntimeMaterializationInput
): Promise<void> {
  const state = originalMaterializedSourceRuntime.get(loan);
  requireRecovery(
    state?.active &&
      state.loan === loan &&
      !state.first &&
      state.pending === pending &&
      state.input === input &&
      state.reader === loan.file &&
      state.publicationReturned &&
      state.writerCloseReturned &&
      !state.readerCloseEntered,
    'Same original published source-runtime file/pending/qualification lifetime required'
  );
  await assertOriginalColdSourceEnrollmentPending(pending, input);
  await assertRecoveryDirectory(state.directory);
  await assertColdKeyAncestors(loan.input.reference.path);
  await assertBoundPrivateFile(loan.file, loan.binding);
  const held = await loan.file.stat({ bigint: true }),
    named = await lstat(loan.input.reference.path, { bigint: true });
  assertColdKeyStat(held, loan.input);
  assertColdKeyStat(named, loan.input);
  requireRecovery(
    state.active &&
      held.dev === named.dev &&
      held.ino === named.ino &&
      loan.binding.sha256 === input.expectedContentSha256,
    'Original final source-runtime/readback identity changed'
  );
}

import {
  assertOriginalColdSourceEnrollmentPending,
  claimOriginalColdSourceEnrollmentMaterialization,
  type RecoveryOriginalColdSourceEnrollmentPending,
  type ColdOriginalCertificate,
  type ColdPrincipalPurpose,
  type ColdOriginalSourceRuntimeInput,
  type RecoveryColdNonadmittingSourceEnrollment,
  type RecoveryAzureColdControl
} from '../azure/RecoveryAzureColdControl.js';
import {
  assertOriginalColdSourceEnrollmentAdministration,
  assertOriginalColdSourceEnrollmentAdministrationEffect,
  claimOriginalColdSourceEnrollmentAdministrationEffect,
  type RecoveryOriginalColdSourceEnrollmentAdministration,
  type RecoveryColdMachineBootstrapAuthority,
  type RecoveryColdMachineAuthority,
  type RecoveryOriginalColdConfigurationUpload,
  type RecoveryOriginalColdSourceEnrollmentCompletion,
  type ColdMachineIssuerListen,
  type ColdMachineOriginalIssuerKey
} from '../authority/RecoveryColdMachineAuthority.js';
import { requireRecoveryColdNormalConfigurationReplaySupport } from '../authority/RecoveryColdSourceObserver.js';

import { RecoveryCatalogFiles } from '../catalog/RecoveryCatalogFiles.js';

/** Original startup objects remain owned by the SAME Run startup lifetime. This
 * base borrows them; it never reopens, replaces or independently closes them. */
export interface RecoveryColdAuthorityInputs {
  readonly admissionCatalog: RecoveryCatalogFiles;
  readonly sourceRuntimeInput: Readonly<ColdOriginalSourceRuntimeInput>;
  readonly certificates: Readonly<Record<ColdPrincipalPurpose, ColdOriginalCertificate>>;
  readonly issuerKey: ColdMachineOriginalIssuerKey;
  readonly issuerListen: ColdMachineIssuerListen;
  readonly blobListen: Readonly<{
    writerAddress: string;
    deliveryAddress: string;
    tls: ColdMachineIssuerListen['tls'];
  }>;
  readonly captureInstruction?: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
  readonly captureKey?: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
  readonly sourceQCredential?: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
  readonly sourceQKnownHosts?: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
  readonly wholeTransformMaterials?: ReadonlyMap<
    import('./RecoveryDeploymentPlan.js').CurrentWholeTransformMaterialRole,
    Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>
  >;
}
const currentColdBaseBrand = Symbol('same-original-current-cold-base');
export interface RecoveryOriginalCurrentColdBase {
  readonly [currentColdBaseBrand]: true;
}
type CurrentColdBaseRole = 'source-runtime' | 'issuer-key' | `certificate-${ColdPrincipalPurpose}`;
interface OriginalCurrentColdBaseState {
  readonly loan: RecoveryOriginalCurrentColdBase;
  readonly input: RecoveryColdAuthorityInputs;
  readonly bootstrap: RecoveryColdMachineBootstrapAuthority;
  readonly upload: RecoveryOriginalColdConfigurationUpload;
  readonly completion: RecoveryOriginalColdSourceEnrollmentCompletion;
  readonly sourceEnrollment: RecoveryColdNonadmittingSourceEnrollment;
  readonly originalEnrollment: Readonly<RecoveryColdEnrollment>;
  readonly runtime: Readonly<RecoveryColdSourceRuntimeRecord>;
  readonly active: Set<Promise<unknown>>;
  readonly keeper: ReturnType<typeof setInterval>;
  phase: 'first-handover-pending' | 'handover-entered' | 'source-active';
  control?: RecoveryAzureColdControl;
  issuer?: RecoveryColdMachineAuthority;
  first?: unknown;
}
const currentColdBases = new WeakMap<RecoveryOriginalCurrentColdBase, OriginalCurrentColdBaseState>();
const retainedCurrentColdBases = new Set<OriginalCurrentColdBaseState>();

/** Genuine V2 FIRST membership is asserted before reading caller-owned input
 * fields. The same materialized FD, positive original admin result and same
 * listener/upload are prerequisites, not reconstructible DATA capabilities. */
export async function openOriginalCurrentColdEnrolledBase(
  input: RecoveryColdAuthorityInputs,
  bootstrap: RecoveryColdMachineBootstrapAuthority,
  upload: RecoveryOriginalColdConfigurationUpload,
  completion: RecoveryOriginalColdSourceEnrollmentCompletion,
  sourceEnrollment: RecoveryColdNonadmittingSourceEnrollment
): Promise<RecoveryOriginalCurrentColdBase> {
  const authority = await import('../authority/RecoveryColdMachineAuthority.js');
  await authority.assertOriginalColdSourceEnrollmentBootstrap(bootstrap, upload, completion);
  const catalog = input.admissionCatalog;
  await authority.assertOriginalColdSourceEnrollmentCatalog(bootstrap, upload, completion, catalog);
  if (input.wholeTransformMaterials) {
    const startup = await import('../RunRecoveryDeployment.js');
    await startup.assertOriginalWholeTransformStartupMaterials(input.wholeTransformMaterials);
  }
  requireRecovery(
    process.platform === 'linux' &&
      process.getuid?.() === 0 &&
      process.getgid?.() === 0 &&
      completion.administration.upload === upload &&
      completion.result.sourceRuntime.file === input.sourceRuntimeInput.file &&
      completion.result.sourceRuntime.binding === input.sourceRuntimeInput.binding,
    'SAME original FIRST result/runtime FD/upload/bootstrap required'
  );
  requireRecovery(catalog instanceof RecoveryCatalogFiles, 'SAME concrete original Catalog required');
  await catalog.withOriginalHeldDirectory(async (directory) => {
    await assertRecoveryDirectory(directory);
    requireRecovery(
      directory.original.uid === 0n && directory.original.gid === 0n && (directory.original.mode & 0o7777n) === 0o700n,
      'Original independent root0700 Catalog required'
    );
  });
  const certificates = Object.freeze(
    Object.fromEntries(
      (['fence', 'snapshotCapture', 'snapshotRead', 'authority'] as const).map((role) => [
        role,
        Object.freeze({ ...input.certificates[role] })
      ])
    ) as unknown as Record<ColdPrincipalPurpose, ColdOriginalCertificate>
  );
  const original: RecoveryColdAuthorityInputs = Object.freeze({
    admissionCatalog: catalog,
    sourceRuntimeInput: Object.freeze({
      file: input.sourceRuntimeInput.file,
      binding: input.sourceRuntimeInput.binding
    }),
    issuerKey: Object.freeze({ file: input.issuerKey.file, binding: input.issuerKey.binding }),
    certificates,
    issuerListen: Object.freeze({
      address: input.issuerListen.address,
      tls: Object.freeze({ ...input.issuerListen.tls })
    }),
    blobListen: Object.freeze({
      writerAddress: input.blobListen.writerAddress,
      deliveryAddress: input.blobListen.deliveryAddress,
      tls: Object.freeze({ ...input.blobListen.tls })
    }),
    ...(input.captureInstruction
      ? {
          captureInstruction: Object.freeze({
            file: input.captureInstruction.file,
            binding: input.captureInstruction.binding,
            path: input.captureInstruction.path
          })
        }
      : {}),
    ...(input.captureKey
      ? {
          captureKey: Object.freeze({
            file: input.captureKey.file,
            binding: input.captureKey.binding,
            path: input.captureKey.path
          })
        }
      : {}),
    ...(input.sourceQCredential ? { sourceQCredential: Object.freeze({ ...input.sourceQCredential }) } : {}),
    ...(input.sourceQKnownHosts ? { sourceQKnownHosts: Object.freeze({ ...input.sourceQKnownHosts }) } : {}),
    ...(input.wholeTransformMaterials ? { wholeTransformMaterials: input.wholeTransformMaterials } : {})
  });
  await assertBoundPrivateFile(original.sourceRuntimeInput.file, original.sourceRuntimeInput.binding);
  const enrollment = completion.result.enrollment,
    raw = await readAt(original.sourceRuntimeInput.file, original.sourceRuntimeInput.binding.bytes, 0),
    runtime = parseOriginalColdSourceRuntimeInputBytes(raw, enrollment);
  requireRecovery(
    runtime.version === 2 &&
      runtime.deploymentId === enrollment.deploymentId &&
      runtime.sourceVmId === enrollment.sourceVm.vmId &&
      original.sourceRuntimeInput.binding.sha256 === enrollment.sourceRuntimeInput.reference.sha256 &&
      original.sourceRuntimeInput.binding.bytes === enrollment.sourceRuntimeInput.bytes,
    'Actual original V2 materialized source FIRST bytes differ'
  );
  const loan: RecoveryOriginalCurrentColdBase = Object.freeze({ [currentColdBaseBrand]: true as const });
  const state: OriginalCurrentColdBaseState = {
    loan,
    input: original,
    bootstrap,
    upload,
    completion,
    sourceEnrollment,
    originalEnrollment: coldNormalFreezeData(enrollment),
    runtime,
    active: new Set(),
    phase: 'first-handover-pending',
    keeper: setInterval(() => {
      void original.sourceRuntimeInput.file;
    }, 250)
  };
  currentColdBases.set(loan, state);
  retainedCurrentColdBases.add(state);
  await assertCurrentColdBaseOriginals(state);
  return loan;
}

async function assertCurrentColdBaseOriginals(state: OriginalCurrentColdBaseState): Promise<void> {
  requireRecovery(
    currentColdBases.get(state.loan) === state && !state.first,
    'SAME original current base remains required'
  );
  const authority = await import('../authority/RecoveryColdMachineAuthority.js');
  await authority.assertOriginalColdSourceEnrollmentCatalog(
    state.bootstrap,
    state.upload,
    state.completion,
    state.input.admissionCatalog
  );
  requireRecovery(
    state.completion.administration.upload === state.upload &&
      state.completion.result.sourceRuntime.file === state.input.sourceRuntimeInput.file &&
      state.completion.result.sourceRuntime.binding === state.input.sourceRuntimeInput.binding,
    'Original source enrollment custody changed'
  );
  await assertBoundPrivateFile(state.input.sourceRuntimeInput.file, state.input.sourceRuntimeInput.binding);
  await assertBoundPrivateFile(state.input.issuerKey.file, state.input.issuerKey.binding);
  for (const role of ['fence', 'snapshotCapture', 'snapshotRead', 'authority'] as const) {
    const actual = state.input.certificates[role],
      expected = state.originalEnrollment.principalCertificates[role];
    requireRecovery(
      actual.tenantId === state.originalEnrollment.tenantId &&
        actual.principalId ===
          (role === 'authority'
            ? state.originalEnrollment.authority.principalId
            : state.originalEnrollment.principals[role]) &&
        actual.clientId === expected.clientId &&
        actual.certificateSha256 === expected.certificateSha256 &&
        actual.binding.sha256 === expected.materialSha256,
      'Original independently enrolled certificate role differs'
    );
    await assertBoundPrivateFile(actual.file, actual.binding);
  }
  if (state.input.captureInstruction)
    await assertBoundPrivateFile(state.input.captureInstruction.file, state.input.captureInstruction.binding);
  if (state.input.captureKey) await assertBoundPrivateFile(state.input.captureKey.file, state.input.captureKey.binding);
  for (const actual of [state.input.sourceQCredential, state.input.sourceQKnownHosts])
    if (actual) await assertBoundPrivateFile(actual.file, actual.binding);
  if (state.input.wholeTransformMaterials) {
    const startup = await import('../RunRecoveryDeployment.js');
    await startup.assertOriginalWholeTransformStartupMaterials(state.input.wholeTransformMaterials);
    for (const original of state.input.wholeTransformMaterials.values())
      await assertBoundPrivateFile(original.file, original.binding);
  }
  await state.input.admissionCatalog.withOriginalHeldDirectory(assertRecoveryDirectory);
}

export async function readOriginalCurrentColdBaseForHandover(base: RecoveryOriginalCurrentColdBase) {
  const state = currentColdBases.get(base);
  requireRecovery(state && !state.first, 'SAME original base required');
  await assertCurrentColdBaseOriginals(state);
  return coldNormalFreezeData({
    originalEnrollment: state.originalEnrollment,
    sourceConfigurationEnrollment: state.completion.result.lineage,
    sourceService: state.runtime.backend.service,
    sourceFilesystemNamespace: state.runtime.backend.filesystemNamespace,
    sourceConfigurationRecordSha256: createHash('sha256')
      .update(JSON.stringify(state.runtime.backend.record) + '\n')
      .digest('hex'),
    phase: state.phase
  });
}

export async function assertOriginalCurrentColdBase(base: RecoveryOriginalCurrentColdBase): Promise<void> {
  const state = currentColdBases.get(base);
  requireRecovery(
    state?.phase === 'source-active' && state.control && state.issuer && !state.first,
    'Positive original FIRST/ACTIVE handover required; pending base never authorizes source effects'
  );
  await assertCurrentColdBaseOriginals(state);
}

export async function readOriginalCurrentColdBase(base: RecoveryOriginalCurrentColdBase) {
  await assertOriginalCurrentColdBase(base);
  return readOriginalCurrentColdBaseForHandover(base);
}

export async function withOriginalCurrentColdBaseInput<T>(
  base: RecoveryOriginalCurrentColdBase,
  role: CurrentColdBaseRole,
  work: (original: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>) => Promise<T>
): Promise<T> {
  const state = currentColdBases.get(base);
  requireRecovery(state && !state.first, 'SAME original current base required');
  const actual = (async () => {
    await assertCurrentColdBaseOriginals(state);
    let original: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>;
    if (role === 'source-runtime') original = state.input.sourceRuntimeInput;
    else if (role === 'issuer-key') original = state.input.issuerKey;
    else original = state.input.certificates[role.slice('certificate-'.length) as ColdPrincipalPurpose];
    requireRecovery(original, 'Exact original base input role required');
    await assertBoundPrivateFile(original.file, original.binding);
    const result = await work(original);
    await assertCurrentColdBaseOriginals(state);
    return result;
  })();
  state.active.add(actual);
  try {
    const result = await actual;
    state.active.delete(actual);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

export async function withOriginalCurrentColdBaseCatalog<T>(
  base: RecoveryOriginalCurrentColdBase,
  work: (directory: RecoveryHeldDirectory) => Promise<T>
): Promise<T> {
  const state = currentColdBases.get(base);
  requireRecovery(state && !state.first, 'SAME original base Catalog required');
  const actual = (async () => {
    await assertCurrentColdBaseOriginals(state);
    const result = await state.input.admissionCatalog.withOriginalHeldDirectory(work);
    await assertCurrentColdBaseOriginals(state);
    return result;
  })();
  state.active.add(actual);
  try {
    const result = await actual;
    state.active.delete(actual);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

/** No second listener, source I/O service, Q capture, R import or admission is
 * created here. Successful return is only SAME original FIRST-to-ACTIVE handover. */
export async function completeOriginalCurrentColdBaseHandover(
  base: RecoveryOriginalCurrentColdBase,
  control: RecoveryAzureColdControl
): Promise<RecoveryColdMachineAuthority> {
  const state = currentColdBases.get(base);
  requireRecovery(
    state?.phase === 'first-handover-pending' && !state.first && !state.control,
    'Original base handover is once-only'
  );
  state.phase = 'handover-entered';
  state.control = control;
  try {
    await assertCurrentColdBaseOriginals(state);
    const authority = await import('../authority/RecoveryColdMachineAuthority.js'),
      azure = await import('../azure/RecoveryAzureColdControl.js');
    await authority.prepareOriginalColdSourceEnrollmentActivation(
      state.bootstrap,
      state.upload,
      state.completion,
      control
    );
    const issuer = await authority.activateOriginalColdConfiguration(state.bootstrap, state.upload);
    await azure.settleOriginalColdSourceEnrollmentHandover(state.sourceEnrollment, state.completion, control);
    await authority.assertOriginalColdSourceEnrollmentHandover(state.completion, control);
    await assertCurrentColdBaseOriginals(state);
    state.issuer = issuer;
    state.phase = 'source-active';
    return issuer;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

/** Final/new-process current-A read uses its OWN original catalog FD. */
export async function withOriginalCurrentColdCatalog<T>(
  loan: RecoveryOriginalCurrentColdInputs,
  work: (directory: RecoveryHeldDirectory) => Promise<T>
): Promise<T> {
  const state = currentAuthorityInputs.get(loan);
  requireRecovery(
    state && !state.first && !state.closed && !state.closing,
    'SAME original final-input Catalog required'
  );
  const actual = (async () => {
    await assertOriginalCurrentColdInputs(loan);
    const catalog = state.catalog!;
    requireRecovery(catalog.file && catalog.original && state.startup, 'Original catalog acquisition required');
    const result = await work(
      Object.freeze({ path: state.startup.catalog.path, file: catalog.file, original: catalog.original })
    );
    await assertOriginalCurrentColdInputs(loan);
    return result;
  })();
  state.active.add(actual);
  try {
    const result = await actual;
    state.active.delete(actual);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

import { bindRecoveryDirectory } from '../bundle/RecoveryPrivateFiles.js';
const currentCaptureBrand: unique symbol = Symbol('original-current-composite-capture');
export interface RecoveryOriginalCurrentColdCapture {
  readonly [currentCaptureBrand]: true;
}
export interface RecoveryCurrentColdCaptureSelection {
  readonly enrollment: Readonly<RecoveryColdEnrollment>;
  readonly enrollmentSha256: string;
  readonly instruction: Readonly<CurrentColdCaptureInstruction>;
  readonly instructionSha256: string;
  readonly plan: Readonly<{ operationId: string; purpose: 'capture' }>;
  readonly planSha256: string;
}
type CurrentCaptureDirectoryRole =
  'source' | 'receipt' | 'ciphertext' | 'execution-transfer' | 'execution-receipt' | 'source-q-receipt';
interface OriginalCurrentCaptureState {
  readonly loan: RecoveryOriginalCurrentColdCapture;
  readonly base: OriginalCurrentColdBaseState;
  readonly control: RecoveryAzureColdControl;
  readonly selection: RecoveryCurrentColdCaptureSelection;
  readonly directories: Map<CurrentCaptureDirectoryRole, RecoveryHeldDirectory>;
  readonly active: Set<Promise<unknown>>;
  readonly keeper: ReturnType<typeof setInterval>;
  opening?: Promise<RecoveryHeldDirectory>;
  first?: unknown;
  closed: boolean;
  closing: boolean;
}
const currentCaptures = new WeakMap<RecoveryOriginalCurrentColdCapture, OriginalCurrentCaptureState>();
const retainedCurrentCaptures = new Set<OriginalCurrentCaptureState>();
const captureEnteredBases = new WeakSet<RecoveryOriginalCurrentColdBase>();
/** Same original FIRST/base/controller and protected instruction/key only. This
 * factory cannot be called with a parsed plan or a synthetic completed result. */
export async function openOriginalCurrentColdCapture(
  base: RecoveryOriginalCurrentColdBase,
  control: RecoveryAzureColdControl
): Promise<RecoveryOriginalCurrentColdCapture> {
  const original = currentColdBases.get(base);
  requireRecovery(
    original?.phase === 'source-active' &&
      original.control === control &&
      !original.first &&
      !captureEnteredBases.has(base),
    'SAME active original base/control and unused capture role required before input getters'
  );
  captureEnteredBases.add(base);
  await assertCurrentColdBaseOriginals(original);
  const input = original.input.captureInstruction,
    key = original.input.captureKey;
  requireRecovery(input && key, 'Actual original protected current capture instruction/key were not enrolled');
  await assertBoundPrivateFile(input.file, input.binding);
  await assertBoundPrivateFile(key.file, key.binding);
  requireRecovery(
    input.binding.bytes > 0 && input.binding.bytes <= 65536 && key.binding.bytes === 32,
    'Closed original capture input bounds differ'
  );
  const raw = await readAt(input.file, input.binding.bytes, 0),
    instruction = parseCurrentColdCaptureInstruction(raw);
  await assertBoundPrivateFile(input.file, input.binding);
  const outputPaths = [
    instruction.outputs.sourceDirectory.path,
    instruction.outputs.receiptDirectory.path,
    instruction.outputs.ciphertextDirectory.path,
    instruction.execution.transferDirectory.path,
    instruction.execution.host.receiptDirectory.path,
    ...(instruction.inspection ? [instruction.inspection.host.receiptDirectory.path] : [])
  ];
  requireRecovery(
    !outputPaths.some((path) => input.path === path || input.path.startsWith(path + '/')),
    'Protected capture instruction cannot alias output roots'
  );
  const e = original.originalEnrollment,
    { sourceRuntimeInput: runtime, ...staticInput } = e;
  void runtime;
  const staticEnrollment = parseRecoveryColdEnrollmentStatic(staticInput),
    subject = original.completion.administration.bootstrap.sourceSubject;
  requireRecovery(
    instruction.deploymentId === e.deploymentId &&
      instruction.enrollmentId === e.normalIo.enrollmentId &&
      instruction.staticEnrollmentSha256 === recoveryDeploymentDigest(staticEnrollment) &&
      instruction.operatorApprovalSha256 === e.operatorApprovalSha256 &&
      instruction.execution.source.assignment.machineId === subject.machineId &&
      instruction.execution.source.assignment.computerId === subject.computerId &&
      instruction.execution.source.assignment.userId === subject.userId &&
      instruction.execution.source.assignment.assignmentGeneration === subject.assignmentGeneration &&
      instruction.execution.source.publicKeySha256 === subject.publicKeySha256 &&
      instruction.outputs.key.path === key.path &&
      instruction.outputs.key.sha256 === key.binding.sha256 &&
      instruction.outputs.key.bytes === key.binding.bytes,
    'Protected current capture must bind SAME original FIRST, dedicated machine and escrowed key'
  );
  if (instruction.inspection) {
    const q = instruction.inspection.host,
      credential = original.input.sourceQCredential,
      known = original.input.sourceQKnownHosts;
    requireRecovery(
      q.hostUuid === e.trustedObserver.originalParent.hostUuid &&
        q.hostUuid === e.trustedObserver.runtime.image.hostUuid &&
        credential &&
        known &&
        credential.path === q.credential.path &&
        credential.binding.sha256 === q.credential.sha256 &&
        credential.binding.bytes === q.credential.bytes &&
        known.path === q.knownHosts.path &&
        known.binding.sha256 === q.knownHosts.sha256 &&
        known.binding.bytes === q.knownHosts.bytes,
      'Current Q uses the SAME enrolled independent original parent/image and original transport inputs'
    );
  }
  const native = e.resources.filter((row) => row.role === 'source' && row.component === 'machine-data');
  requireRecovery(
    native.length === 1 && native[0].reference === instruction.execution.machineDataReference,
    'Exactly the enrolled machine-data participant is required'
  );
  const deadline = Date.parse(instruction.deadlineUtc);
  requireRecovery(
    Number.isFinite(deadline) && deadline > Date.now() && deadline <= Date.now() + 7200000,
    'Original current capture has a finite at-most-two-hour deadline'
  );
  const selection: RecoveryCurrentColdCaptureSelection = Object.freeze({
    enrollment: e,
    enrollmentSha256: recoveryDeploymentDigest(e),
    instruction: coldNormalFreezeData(instruction),
    instructionSha256: createHash('sha256').update(raw).digest('hex'),
    plan: Object.freeze({ operationId: instruction.operationId, purpose: 'capture' as const }),
    planSha256: recoveryDeploymentDigest(instruction)
  });
  const loan: RecoveryOriginalCurrentColdCapture = Object.freeze({ [currentCaptureBrand]: true as const });
  const state: OriginalCurrentCaptureState = {
    loan,
    base: original,
    control,
    selection,
    directories: new Map(),
    active: new Set(),
    closed: false,
    closing: false,
    keeper: setInterval(() => {
      void original.input.captureInstruction;
    }, 250)
  };
  currentCaptures.set(loan, state);
  retainedCurrentCaptures.add(state);
  try {
    const wanted: ReadonlyArray<
      readonly [CurrentCaptureDirectoryRole, CurrentColdCaptureInstruction['outputs']['sourceDirectory']]
    > = [
      ['source', instruction.outputs.sourceDirectory],
      ['receipt', instruction.outputs.receiptDirectory],
      ['ciphertext', instruction.outputs.ciphertextDirectory],
      ['execution-transfer', instruction.execution.transferDirectory],
      ['execution-receipt', instruction.execution.host.receiptDirectory],
      ...(instruction.inspection
        ? [['source-q-receipt' as const, instruction.inspection.host.receiptDirectory] as const]
        : [])
    ];
    for (const [role, expected] of wanted) {
      state.opening = bindRecoveryDirectory(expected.path);
      const held = await state.opening;
      state.directories.set(role, held);
      state.opening = undefined;
      await assertRecoveryDirectory(held);
      requireRecovery(
        held.original.dev.toString() === expected.device &&
          held.original.ino.toString() === expected.inode &&
          held.original.uid === 0n &&
          held.original.gid === 0n &&
          (held.original.mode & 0o7777n) === 0o700n,
        'Same original independently protected capture directory required'
      );
    }
    await assertOriginalCurrentColdCapture(loan, control);
    return loan;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

function requireCaptureController(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  message: string
) {
  const state = currentCaptures.get(loan);
  requireRecovery(state, message);
  requireRecovery(state.control === control, message);
  return state;
}

/** Private origin is checked before reading DATA or calling any passed object. */
export async function assertOriginalCurrentColdCapture(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl
): Promise<void> {
  const message = 'SAME original active composite capture owner required';
  const state = requireCaptureController(loan, control, message);
  requireRecovery(!state.first && !state.closed && !state.closing, message);
  await assertOriginalCurrentColdBase(state.base.loan);
  requireRecovery(
    state.base.control === control && Date.parse(state.selection.instruction.deadlineUtc) > Date.now(),
    'Original capture controller/deadline changed'
  );
  for (const directory of state.directories.values()) await assertRecoveryDirectory(directory);
  requireRecovery(
    !state.opening && state.directories.size === (state.selection.instruction.inspection ? 6 : 5),
    'All original capture acquisitions must have positively returned'
  );
}

export async function readOriginalCurrentColdCapture(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl
) {
  await assertOriginalCurrentColdCapture(loan, control);
  return currentCaptures.get(loan)!.selection;
}

export async function withOriginalCurrentColdCaptureDirectory<T>(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  role: CurrentCaptureDirectoryRole,
  work: (directory: RecoveryHeldDirectory) => Promise<T>
): Promise<T> {
  await assertOriginalCurrentColdCapture(loan, control);
  const state = currentCaptures.get(loan)!,
    directory = state.directories.get(role);
  requireRecovery(directory, 'Exact original capture directory role required');
  const actual = (async () => {
    const result = await work(directory);
    await assertOriginalCurrentColdCapture(loan, control);
    return result;
  })();
  state.active.add(actual);
  try {
    const result = await actual;
    state.active.delete(actual);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

export async function withOriginalCurrentColdCaptureKey<T>(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  work: (key: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>) => Promise<T>
): Promise<T> {
  await assertOriginalCurrentColdCapture(loan, control);
  const state = currentCaptures.get(loan)!,
    key = state.base.input.captureKey!;
  const actual = (async () => {
    await assertBoundPrivateFile(key.file, key.binding);
    const result = await work(key);
    await assertBoundPrivateFile(key.file, key.binding);
    await assertOriginalCurrentColdCapture(loan, control);
    return result;
  })();
  state.active.add(actual);
  try {
    const result = await actual;
    state.active.delete(actual);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

export async function assertOriginalCurrentColdCaptureCatalog(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  catalog: RecoveryCatalogFiles
): Promise<void> {
  const message = 'SAME actual originally publishing Catalog/base before caller methods';
  const state = requireCaptureController(loan, control, message);
  requireRecovery(state.base.input.admissionCatalog === catalog, message);
  await assertOriginalCurrentColdCapture(loan, control);
  await catalog.withOriginalHeldDirectory(assertRecoveryDirectory);
}

export async function withOriginalCurrentColdCaptureCatalog<T>(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  work: (catalog: RecoveryCatalogFiles) => Promise<T>
): Promise<T> {
  const state = requireCaptureController(loan, control, 'Original capture membership before Catalog getter');
  const catalog = state.base.input.admissionCatalog;
  await assertOriginalCurrentColdCaptureCatalog(loan, control, catalog);
  const actual = (async () => {
    const result = await work(catalog);
    await assertOriginalCurrentColdCaptureCatalog(loan, control, catalog);
    return result;
  })();
  state.active.add(actual);
  try {
    const result = await actual;
    state.active.delete(actual);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

export async function withOriginalCurrentColdCaptureRuntime<T>(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  work: (runtime: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>) => Promise<T>
): Promise<T> {
  const state = requireCaptureController(loan, control, 'Original capture before runtime getter');
  await assertOriginalCurrentColdCapture(loan, control);
  return withOriginalCurrentColdBaseInput(state.base.loan, 'source-runtime', async (original) => {
    const result = await work(original);
    await assertOriginalCurrentColdCapture(loan, control);
    return result;
  });
}

export interface RecoveryCurrentSourceQualificationFiles {
  readonly record: Readonly<RecoveryColdSourceRuntimeRecord>;
  readonly permission: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>;
  readonly ancestors: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>;
}

/** Only the SAME capture's original successful FIRST can reach these actual
 * original qualification FDs. Serialized references cannot create a borrower. */
export async function withOriginalCurrentCaptureSourceQualifications<T>(
  loan: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  work: (files: RecoveryCurrentSourceQualificationFiles) => Promise<T>
): Promise<T> {
  const state = requireCaptureController(loan, control, 'SAME capture membership before FIRST/qualification getters');
  await assertOriginalCurrentColdCapture(loan, control);
  const actual = (async () => {
    const { withOriginalColdSourceEnrollmentQualification } = await import('../azure/RecoveryAzureColdControl.js');
    return withOriginalColdSourceEnrollmentQualification(state.base.completion.result, async (original) => {
      const owner = originalRuntimeMaterializationInputs.get(original);
      requireRecovery(
        owner?.active && owner.loan === original && !owner.first,
        'Actual still-held source materialization owner before qualification fields'
      );
      await assertOriginalRecoveryColdSourceRuntimeMaterializationInput(original);
      requireRecovery(
        JSON.stringify(original.record) === JSON.stringify(state.base.runtime),
        'SAME FIRST/materialized source record required'
      );
      const borrow = async (expected: RecoveryColdAuthorityProtectedInput) => {
        const rows = owner.owners.filter(
          (held) =>
            held.input.reference.path === expected.reference.path &&
            held.input.reference.sha256 === expected.reference.sha256 &&
            held.input.bytes === expected.bytes
        );
        requireRecovery(
          rows.length === 1 && rows[0].file && !rows[0].closeEntered && !rows[0].first,
          'Exactly the original qualification FD required'
        );
        const held = rows[0];
        await assertColdNormalKeyFile(held);
        const binding = await bindPrivateFile(held.file!, { bytes: expected.bytes, sha256: expected.reference.sha256 });
        await assertColdNormalKeyFile(held);
        return Object.freeze({ file: held.file!, binding });
      };
      const permission = await borrow(original.record.backend.permissionQualifier),
        ancestors = await borrow(original.record.backend.ancestorContext);
      const value = await work(Object.freeze({ record: state.base.runtime, permission, ancestors }));
      await assertBoundPrivateFile(permission.file, permission.binding);
      await assertBoundPrivateFile(ancestors.file, ancestors.binding);
      await assertOriginalRecoveryColdSourceRuntimeMaterializationInput(original);
      await assertOriginalCurrentColdCapture(loan, control);
      return value;
    });
  })();
  state.active.add(actual);
  try {
    const value = await actual;
    state.active.delete(actual);
    return value;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}

const currentSourceQBrand: unique symbol = Symbol('same-original-current-source-Q');
export interface RecoveryOriginalCurrentSourceQ {
  readonly [currentSourceQBrand]: true;
}
export interface RecoveryCurrentSourceDiskData {
  readonly ordinal: number;
  readonly participant: 'azure-backend' | 'execution';
  readonly sourceIdentitySha256: string;
  readonly format: 'VHD' | 'VHDX';
  readonly vhdType: 'Fixed' | null;
  readonly diskBytes: number | null;
  readonly bytes: number;
  readonly sha256: string;
}
export interface RecoveryCurrentSourceQInputs {
  readonly selection: RecoveryCurrentColdCaptureSelection;
  readonly claim: Readonly<import('../catalog/RecoveryCoordinator.js').RecoveryRecordReference>;
  readonly manifest: Readonly<import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentCompositePhysicalManifest>;
  readonly disks: readonly Readonly<RecoveryCurrentSourceDiskData & { file: FileHandle; binding: RecoveryBoundFile }>[];
  readonly runtime: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>;
  readonly qualifications: RecoveryCurrentSourceQualificationFiles;
  readonly credential: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
  readonly knownHosts: Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>;
  readonly receipts: RecoveryHeldDirectory;
}
interface CurrentSourceQOriginal {
  readonly loan: RecoveryOriginalCurrentSourceQ;
  readonly scope: RecoveryOriginalCurrentColdCapture;
  readonly control: RecoveryAzureColdControl;
  readonly backend: import('../azure/RecoveryAzureColdControl.js').ColdOriginalSourceCut;
  readonly execution: import('../hyperv/HyperVRecoveryPhysicalCapture.js').RecoveryHeldExecutionPhysicalExport;
  readonly archive: import('../authority/RecoveryColdSourceObserver.js').RecoveryCurrentSealedBlobArchive;
  readonly input: RecoveryCurrentSourceQInputs;
  live: boolean;
  first?: unknown;
}
const originalCurrentSourceQs = new WeakMap<RecoveryOriginalCurrentSourceQ, CurrentSourceQOriginal>();
/** A private same-callback factory. No exported DATA constructor can substitute
 * source files, a FIRST loan, an original controller, or execution custody. */
async function withOriginalCurrentSourceQ<T>(
  scope: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  catalog: RecoveryCatalogFiles,
  claim: Readonly<import('../catalog/RecoveryCoordinator.js').RecoveryRecordReference>,
  backend: import('../azure/RecoveryAzureColdControl.js').ColdOriginalSourceCut,
  execution: import('../hyperv/HyperVRecoveryPhysicalCapture.js').RecoveryHeldExecutionPhysicalExport,
  archive: import('../authority/RecoveryColdSourceObserver.js').RecoveryCurrentSealedBlobArchive,
  runtime: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>,
  manifest: import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentCompositePhysicalManifest,
  files: ReadonlyMap<number, FileHandle>,
  work: (loan: RecoveryOriginalCurrentSourceQ) => Promise<T>
): Promise<T> {
  await assertOriginalCurrentColdCaptureCatalog(scope, control, catalog);
  const state = currentCaptures.get(scope)!;
  const selected = state.selection,
    q = selected.instruction.inspection;
  requireRecovery(
    q && state.base.input.sourceQCredential && state.base.input.sourceQKnownHosts,
    'Exact original source-Q transport selection required'
  );
  const { assertOriginalCurrentExecutionExport } = await import('../hyperv/HyperVRecoveryPhysicalCapture.js');
  await assertOriginalCurrentExecutionExport(execution, scope, control);
  await control.assertOriginalSource(backend);
  requireRecovery(
    manifest.execution.sourceIdentitySha256 === recoveryDeploymentDigest(selected.instruction.execution.source) &&
      manifest.execution.bindingSha256 === execution.manifest.bindingSha256 &&
      manifest.backend.sourceCutSha256 === backend.sourceCutSha256 &&
      manifest.sourceFirstRuntimeSha256 === runtime.binding.sha256,
    'Complete source-Q original participant identity join'
  );

  return withOriginalCurrentCaptureSourceQualifications(scope, control, async (qualifications) => {
    const sourceAssignment = selected.instruction.execution.source.assignment,
      firstService = qualifications.record.backend.service;
    requireRecovery(
      firstService.machineId === sourceAssignment.machineId &&
        firstService.computerId === sourceAssignment.computerId &&
        firstService.assignmentGeneration === sourceAssignment.assignmentGeneration,
      'SAME logical source assignment across genuine backend FIRST and separate execution cut'
    );
    const disks: Array<Readonly<RecoveryCurrentSourceDiskData & { file: FileHandle; binding: RecoveryBoundFile }>> = [];
    for (const entry of manifest.files.filter((row) => row.kind === 'backend-disk' || row.kind === 'execution-disk')) {
      const file = files.get(entry.ordinal);
      requireRecovery(file, 'SAME original complete disk handle');
      const ordinal = disks.length;
      const binding = await bindPrivateFile(file, { bytes: entry.bytes, sha256: entry.sha256 });
      let disk: RecoveryCurrentSourceDiskData;
      if (entry.participant === 'azure-backend') {
        const rows = manifest.backend.snapshots.filter((row) => row.fileOrdinal === entry.ordinal);
        requireRecovery(rows.length === 1, 'Exact backend snapshot/disk association');
        disk = {
          ordinal,
          participant: 'azure-backend',
          sourceIdentitySha256: recoveryDeploymentDigest(rows[0]),
          format: 'VHD',
          vhdType: 'Fixed',
          diskBytes: rows[0].diskBytes,
          bytes: entry.bytes,
          sha256: entry.sha256
        };
      } else {
        requireRecovery(entry.participant === 'execution', 'Only actual execution disk participant');
        const rows = execution.manifest.files.filter(
          (row) =>
            'execution/' + row.relativeName === entry.relativeName &&
            row.kind === 'disk' &&
            row.bytes === entry.bytes &&
            row.sha256 === entry.sha256
        );
        requireRecovery(rows.length === 1, 'Exact original execution export disk association');
        const diskName = entry.relativeName.toLowerCase();
        let format: 'VHDX' | 'VHD' | undefined;
        if (diskName.endsWith('.vhdx')) format = 'VHDX';
        else if (diskName.endsWith('.vhd')) format = 'VHD';
        requireRecovery(format, 'Qualified parentless VHD/VHDX source input required');
        // Virtual geometry of an execution VHDX is not present in physical V1.
        // The SAME actual native parser observes it before any Q attachment; null
        // here is unknown DATA, never a fabricated expected size or VM identifier.
        disk = {
          ordinal,
          participant: 'execution',
          sourceIdentitySha256: recoveryDeploymentDigest({
            manifest: recoveryDeploymentDigest(execution.manifest),
            file: rows[0]
          }),
          format,
          vhdType: null,
          diskBytes: null,
          bytes: entry.bytes,
          sha256: entry.sha256
        };
      }
      disks.push(Object.freeze({ ...disk, file, binding }));
    }
    requireRecovery(
      disks.length >= 2 && disks.length <= 16 && new Set(disks.map((row) => row.participant)).size === 2,
      'Complete bounded dual-participant disk union'
    );
    const receipts = state.directories.get('source-q-receipt');
    requireRecovery(receipts, 'Original Q receipt directory');
    const loan: RecoveryOriginalCurrentSourceQ = Object.freeze({ [currentSourceQBrand]: true as const });
    const input: RecoveryCurrentSourceQInputs = Object.freeze({
      selection: selected,
      claim,
      manifest: coldNormalFreezeData(manifest),
      disks: Object.freeze(disks),
      runtime,
      qualifications,
      credential: state.base.input.sourceQCredential!,
      knownHosts: state.base.input.sourceQKnownHosts!,
      receipts
    });
    const original: CurrentSourceQOriginal = { loan, scope, control, backend, execution, archive, input, live: true };
    originalCurrentSourceQs.set(loan, original);
    try {
      await assertOriginalCurrentSourceQ(loan);
      const result = await work(loan);
      await assertOriginalCurrentSourceQ(loan);
      original.live = false;
      return result;
    } catch (error) {
      original.first ??= error;
      state.first ??= error;
      return new Promise<never>(() => {});
    }
  });
}

export async function assertOriginalCurrentSourceQ(loan: RecoveryOriginalCurrentSourceQ): Promise<void> {
  const original = originalCurrentSourceQs.get(loan);
  requireRecovery(
    original && original.live && !original.first,
    'SAME active original source-Q loan before DATA/methods'
  );
  await assertOriginalCurrentColdCapture(original.scope, original.control);
  await original.control.assertOriginalSource(original.backend);
  const { assertOriginalCurrentExecutionExport } = await import('../hyperv/HyperVRecoveryPhysicalCapture.js');
  await assertOriginalCurrentExecutionExport(original.execution, original.scope, original.control);
  for (const disk of original.input.disks) await assertBoundPrivateFile(disk.file, disk.binding);
  for (const held of [
    original.input.runtime,
    original.input.credential,
    original.input.knownHosts,
    original.input.qualifications.permission,
    original.input.qualifications.ancestors
  ])
    await assertBoundPrivateFile(held.file, held.binding);
  await assertBoundPrivateFile(original.archive.file, original.archive.binding);
  await assertRecoveryDirectory(original.input.receipts);
  requireRecovery(original.live && !original.first, 'Original source-Q callback ended during await');
}

export async function readOriginalCurrentSourceQ(
  loan: RecoveryOriginalCurrentSourceQ
): Promise<RecoveryCurrentSourceQInputs> {
  await assertOriginalCurrentSourceQ(loan);
  return originalCurrentSourceQs.get(loan)!.input;
}

/** Borrow only the originals opened by SAME StartupOwner before FIRST. Public
 * material descriptors and a caller Map can never manufacture this loan. */
export async function withOriginalCurrentWholeTransformInputs<T>(
  loan: RecoveryOriginalCurrentSourceQ,
  work: (
    input: Readonly<{
      selection: import('./RecoveryDeploymentPlan.js').CurrentWholeTransformInputs;
      materials: ReadonlyMap<
        import('./RecoveryDeploymentPlan.js').CurrentWholeTransformMaterialRole,
        Readonly<{ file: FileHandle; binding: RecoveryBoundFile; path: string }>
      >;
      sourceRuntime: Readonly<RecoveryColdSourceRuntimeRecord>;
    }>
  ) => Promise<T>
): Promise<T> {
  await assertOriginalCurrentSourceQ(loan);
  const original = originalCurrentSourceQs.get(loan)!;
  const capture = currentCaptures.get(original.scope)!,
    selection = capture.selection.instruction.transformation,
    materials = capture.base.input.wholeTransformMaterials;
  requireRecovery(
    selection && materials?.size === 3,
    'Complete original protected whole-transform material inputs required'
  );
  const { CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES } = await import('./RecoveryDeploymentPlan.js');
  for (const role of CURRENT_WHOLE_TRANSFORM_MATERIAL_ROLES) {
    const actual = materials.get(role),
      expected = selection[role];
    requireRecovery(
      actual &&
        actual.path === expected.path &&
        actual.binding.sha256 === expected.sha256 &&
        actual.binding.bytes === expected.bytes,
      'SAME independently selected material FD/hash/length required'
    );
    await assertBoundPrivateFile(actual.file, actual.binding);
  }
  const actual = (async () => {
    const result = await work(Object.freeze({ selection, materials, sourceRuntime: capture.base.runtime }));
    await assertOriginalCurrentSourceQ(loan);
    for (const original of materials.values()) {
      await assertBoundPrivateFile(original.file, original.binding);
    }
    return result;
  })();
  capture.active.add(actual);
  try {
    const result = await actual;
    capture.active.delete(actual);
    return result;
  } catch (error) {
    capture.first ??= error;
    throw error;
  }
}

export async function assertOriginalCurrentWholeTransformController(
  loan: RecoveryOriginalCurrentSourceQ,
  control: RecoveryAzureColdControl
): Promise<void> {
  const original = originalCurrentSourceQs.get(loan);
  requireRecovery(
    original && original.control === control,
    'SAME originally excluding Control before transform getters'
  );
  await assertOriginalCurrentSourceQ(loan);
}

export async function qualifyOriginalCurrentWholeTransformMaterials(
  loan: RecoveryOriginalCurrentSourceQ,
  input: Parameters<RecoveryAzureColdControl['qualifyOriginalWholeTransformMaterials']>[1]
) {
  const original = originalCurrentSourceQs.get(loan);
  requireRecovery(original, 'SAME original source-Q before material qualification');
  return original.control.qualifyOriginalWholeTransformMaterials(loan, input);
}

export async function withOriginalCurrentSourceQCatalog<T>(
  loan: RecoveryOriginalCurrentSourceQ,
  work: (catalog: RecoveryCatalogFiles) => T | Promise<T>
): Promise<T> {
  const original = originalCurrentSourceQs.get(loan);
  requireRecovery(original && original.live && !original.first, 'Original source-Q membership before Catalog getter');
  await assertOriginalCurrentSourceQ(loan);
  return withOriginalCurrentColdCaptureCatalog(original.scope, original.control, async (catalog) => {
    const result = await work(catalog);
    await assertOriginalCurrentSourceQ(loan);
    return result;
  });
}

export async function beginOriginalCurrentSourceQEffect(
  loan: RecoveryOriginalCurrentSourceQ,
  phase: 'source-q-prepare' | 'source-q-collect' | 'source-q-close',
  inputSha256: string
) {
  const original = originalCurrentSourceQs.get(loan);
  requireRecovery(original && original.live && !original.first, 'Original source-Q effect membership');
  await assertOriginalCurrentSourceQ(loan);
  return withOriginalCurrentColdCaptureCatalog(original.scope, original.control, (catalog) =>
    catalog.beginOriginalCurrentCaptureEffect(original.scope, original.control, phase, inputSha256)
  );
}

export async function completeOriginalCurrentSourceQEffect(
  loan: RecoveryOriginalCurrentSourceQ,
  effect: import('../catalog/RecoveryCatalogFiles.js').CurrentCaptureEffect,
  outputSha256: string
) {
  const original = originalCurrentSourceQs.get(loan);
  requireRecovery(original && original.live && !original.first, 'Original source-Q completed effect membership');
  await assertOriginalCurrentSourceQ(loan);
  return withOriginalCurrentColdCaptureCatalog(original.scope, original.control, (catalog) =>
    catalog.completeOriginalCurrentCaptureEffect(effect, outputSha256)
  );
}

const physicalCaptureResults = new WeakMap<
  RecoveryCurrentPhysicalCaptureResult,
  { scope: RecoveryOriginalCurrentColdCapture; control: RecoveryAzureColdControl }
>();
export async function assertOriginalCurrentPhysicalCaptureResult(
  result: RecoveryCurrentPhysicalCaptureResult,
  scope: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl
): Promise<void> {
  const original = physicalCaptureResults.get(result);
  requireRecovery(
    original && original.scope === scope && original.control === control,
    'Same original fully consumed physical result before DATA'
  );
  await assertOriginalCurrentColdCapture(scope, control);
}
export interface RecoveryCurrentPhysicalCaptureResult {
  readonly version: 1;
  readonly profile: 'gaia-current-composite-physical-capture-result-v1';
  readonly operationId: string;
  readonly phase: 'physical-captured-unadmitted' | 'source-inspected-unadmitted';
  readonly semanticInspection: 'not-performed' | 'performed';
  readonly sourceInspection?: Readonly<
    import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentSourceInspectionReference
  >;
  readonly instructionSha256: string;
  readonly manifestSha256: string;
  readonly bindingSha256: string;
  readonly ciphertext: Readonly<{ path: string; sha256: string; keyId: string }>;
  readonly wholePreparation?: Readonly<{
    version: 1;
    profile: 'gaia-current-whole-deployment-preparation-result-v1';
    operationId: string;
    phase: 'deterministic-bytes-prepared-unadmitted';
    finalMapReady: false;
    artifact: Readonly<{ path: string; sha256: string; bytes: number }>;
    inputSha256: string;
  }>;
  readonly restoreInputStaging?: Readonly<{
    version: 1;
    phase: 'authenticated-restore-inputs-staged-unadmitted';
    directory: string;
    manifestSha256: string;
    preparationArtifactSha256: string;
    payloadFiles: number;
    recipientImport: 'not-performed';
    admissionGranted: false;
  }>;
}

/** One source-only physical capture. Every nested borrower below remains on its
 * original owner until its actual consumer and original close have settled.
 * The result grants neither semantic acceptance, transformation nor R admission.
 */
export async function captureOriginalCurrentColdPhysical(
  base: RecoveryOriginalCurrentColdBase,
  control: RecoveryAzureColdControl,
  writer: import('../azure/AzureBlobRecoveryWriter.js').AzureBlobRecoveryWriter
): Promise<RecoveryCurrentPhysicalCaptureResult> {
  const scope = await openOriginalCurrentColdCapture(base, control),
    state = currentCaptures.get(scope)!;
  const selected = await readOriginalCurrentColdCapture(scope, control),
    i = selected.instruction;
  try {
    // A fixed protected schedule permits genuine source work after FIRST. No
    // polling/retry/second caller may move the original capture time or deadline.
    const delay = Date.parse(i.notBeforeUtc) - Date.now();
    if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    await assertOriginalCurrentColdCapture(scope, control);
    await control.bindOriginalCurrentCapture(scope);
    const result = await withOriginalCurrentColdCaptureCatalog(scope, control, async (catalog) => {
      const { HyperVRecoveryDeploymentFence } = await import('../hyperv/HyperVRecoveryDeploymentFence.js');
      const { assertOriginalCurrentExecutionExport } = await import('../hyperv/HyperVRecoveryPhysicalCapture.js');
      const { withOriginalCurrentSealedBlobArchive } = await import('../authority/RecoveryColdSourceObserver.js');
      const {
        parseCurrentCompositePhysicalManifest,
        sealCurrentCompositePhysicalBundle,
        verifyCurrentCompositePhysicalBundle
      } = await import('../bundle/RecoveryPhysicalBundle.js');
      const claim = await catalog.claimOriginalCurrentCapture(scope, control);
      // Read-only native identity/census is verified before either participant is
      // excluded. The native owner itself refuses exclusion until backend fencing.
      const native = await HyperVRecoveryDeploymentFence.openOriginal(scope, control, catalog, claim);
      await writer.sealOriginalSource();
      await control.excludeOriginalSource(selected);
      await native.excludeOriginalSources();
      const snapshots = await control.captureOriginalSnapshots(selected);
      const captured = await native.withOriginalPhysicalCapture((execution) =>
        withOriginalCurrentColdCaptureDirectory(scope, control, 'source', (sourceDirectory) =>
          control.withFrozenOriginalSource(snapshots, sourceDirectory, (backend) =>
            withOriginalCurrentSealedBlobArchive(scope, control, backend, writer, (archive) =>
              withOriginalCurrentColdCaptureRuntime(scope, control, (runtime) =>
                withOriginalCurrentColdCaptureKey(scope, control, (key) =>
                  withOriginalCurrentColdCaptureDirectory(scope, control, 'ciphertext', async (destination) => {
                    await assertOriginalCurrentExecutionExport(execution, scope, control);
                    const files: import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentCompositeFile[] = [],
                      handles = new Map<number, FileHandle>();
                    const add = (
                      participant: import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentCompositeFile['participant'],
                      kind: import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentCompositeFile['kind'],
                      name: string,
                      file: FileHandle,
                      bytes: number,
                      sha256: string
                    ) => {
                      const ordinal = files.length;
                      files.push({ ordinal, relativeName: name, participant, kind, bytes, sha256 });
                      handles.set(ordinal, file);
                      return ordinal;
                    };
                    const backendRows = backend.images.map((image, index) => ({
                      resourceId: image.snapshot.resourceId,
                      sourceDiskResourceId: image.snapshot.sourceDiskResourceId,
                      sourceDiskUniqueId: image.snapshot.sourceDiskUniqueId,
                      snapshotUniqueId: image.snapshot.snapshotUniqueId,
                      diskBytes: image.snapshot.bytes,
                      fileOrdinal: add(
                        'azure-backend',
                        'backend-disk',
                        'backend/' + index + '.vhd',
                        image.file,
                        image.bytes,
                        image.sha256
                      )
                    }));
                    execution.manifest.files.forEach((file) => {
                      const held = execution.files.get(file.ordinal);
                      requireRecovery(held, 'Same original execution payload handle');
                      add(
                        'execution',
                        ('execution-' + file.kind) as
                          'execution-configuration' | 'execution-disk' | 'execution-runtime',
                        'execution/' + file.relativeName,
                        held,
                        file.bytes,
                        file.sha256
                      );
                    });
                    add(
                      'blobs',
                      'sealed-blobs',
                      'blobs/source.capture',
                      archive.file,
                      archive.binding.bytes,
                      archive.binding.sha256
                    );
                    add(
                      'source-first',
                      'source-first-runtime',
                      'first/source-runtime.json',
                      runtime.file,
                      runtime.binding.bytes,
                      runtime.binding.sha256
                    );
                    const identity = {
                      backupId: i.backupId,
                      machineId: i.execution.source.assignment.machineId,
                      computerId: i.execution.source.assignment.computerId,
                      assignmentGeneration: i.execution.source.assignment.assignmentGeneration
                    };
                    const bindingSha256 = recoveryDeploymentDigest({
                      domain: 'GAIA-CURRENT-COMPOSITE-PHYSICAL-BINDING-V1',
                      identity,
                      operationId: i.operationId,
                      instructionSha256: selected.instructionSha256,
                      enrollmentSha256: selected.enrollmentSha256,
                      backendSourceCutSha256: backend.sourceCutSha256,
                      executionManifestSha256: recoveryDeploymentDigest(execution.manifest),
                      blobArchiveSha256: archive.binding.sha256,
                      sourceFirstRuntimeSha256: runtime.binding.sha256,
                      files
                    });
                    const components = (
                      ['machine-data', 'application-database', 'redis-data', 'backend-config', 'blob-data'] as const
                    ).map((component) => {
                      let participant: 'execution' | 'blobs' | 'azure-backend' = 'azure-backend';
                      if (component === 'machine-data') participant = 'execution';
                      else if (component === 'blob-data') participant = 'blobs';
                      return {
                        component,
                        participant,
                        fileOrdinals: files
                          .filter((file) => file.participant === participant)
                          .map((file) => file.ordinal)
                      };
                    });
                    const manifest = parseCurrentCompositePhysicalManifest({
                      format: 'gaia-current-composite-physical-capture',
                      version: 1,
                      ...identity,
                      operationId: i.operationId,
                      instructionSha256: selected.instructionSha256,
                      enrollmentSha256: selected.enrollmentSha256,
                      bindingSha256,
                      capturedAt: new Date().toISOString(),
                      consistency: 'crash-consistent',
                      backend: {
                        sourceCutSha256: backend.sourceCutSha256,
                        sourceImagesSha256: backend.sourceImagesSha256,
                        authorityEtag: backend.authorityEtag,
                        blobSeal: backend.blobSeal,
                        snapshots: backendRows
                      },
                      execution: execution.manifest,
                      sourceFirstRuntimeSha256: runtime.binding.sha256,
                      components,
                      files
                    });
                    const assertCurrent = async () => {
                      await assertOriginalCurrentColdCapture(scope, control);
                      await assertOriginalCurrentExecutionExport(execution, scope, control);
                      await control.assertOriginalSource(backend);
                      await assertBoundPrivateFile(archive.file, archive.binding);
                      await assertBoundPrivateFile(runtime.file, runtime.binding);
                      await assertBoundPrivateFile(key.file, key.binding);
                    };
                    const seal = async (
                      finalManifest: import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentCompositePhysicalManifest,
                      semantic?: import('../authority/RecoveryColdSourceObserver.js').RecoveryCurrentSemanticSource,
                      sourceLoan?: RecoveryOriginalCurrentSourceQ
                    ): Promise<RecoveryCurrentPhysicalCaptureResult> => {
                      const assertComplete = async () => {
                        await assertCurrent();
                        if (semantic) {
                          requireRecovery(sourceLoan, 'SAME source-Q lifetime');
                          const { assertOriginalCurrentSemanticSource } =
                            await import('../authority/RecoveryColdSourceObserver.js');
                          await assertOriginalCurrentSemanticSource(semantic, sourceLoan);
                        }
                      };
                      await assertComplete();
                      const pending = await catalog.beginOriginalCurrentCaptureEffect(
                        scope,
                        control,
                        'composite-seal',
                        finalManifest.bindingSha256
                      );
                      const secret = await readAt(key.file, 32, 0),
                        path = destination.path + '/' + i.outputs.ciphertextName;
                      try {
                        await sealCurrentCompositePhysicalBundle({
                          exported: { manifest: finalManifest, files: handles },
                          destination: path,
                          key: secret,
                          expectedBindingSha256: finalManifest.bindingSha256,
                          assertCurrent: assertComplete
                        });
                        const verified = await verifyCurrentCompositePhysicalBundle({
                          path,
                          key: secret,
                          expected: identity,
                          expectedBindingSha256: finalManifest.bindingSha256
                        });
                        await assertComplete();
                        requireRecovery(
                          recoveryDeploymentDigest(verified.manifest) === recoveryDeploymentDigest(finalManifest),
                          'Whole authenticated composite differs'
                        );
                        await catalog.completeOriginalCurrentCaptureEffect(pending, verified.sha256);
                        return Object.freeze({
                          version: 1 as const,
                          profile: 'gaia-current-composite-physical-capture-result-v1' as const,
                          operationId: i.operationId,
                          phase: semantic
                            ? ('source-inspected-unadmitted' as const)
                            : ('physical-captured-unadmitted' as const),
                          semanticInspection: semantic ? ('performed' as const) : ('not-performed' as const),
                          instructionSha256: selected.instructionSha256,
                          manifestSha256: recoveryDeploymentDigest(finalManifest),
                          bindingSha256: finalManifest.bindingSha256,
                          ...(finalManifest.sourceInspection
                            ? { sourceInspection: coldNormalFreezeData(finalManifest.sourceInspection) }
                            : {}),
                          ciphertext: Object.freeze({ path, sha256: verified.sha256, keyId: i.outputs.keyId })
                        });
                      } finally {
                        secret.fill(0);
                      }
                    };
                    if (i.inspection)
                      return withOriginalCurrentSourceQ(
                        scope,
                        control,
                        catalog,
                        claim,
                        backend,
                        execution,
                        archive,
                        runtime,
                        manifest,
                        handles,
                        async (sourceLoan) => {
                          const { withOriginalCurrentSourceInspection, assertOriginalCurrentSemanticSource } =
                            await import('../authority/RecoveryColdSourceObserver.js');
                          return withOriginalCurrentSourceInspection(sourceLoan, async (semantic) => {
                            const ordinal = add(
                                'source-inspection',
                                'source-semantic-records',
                                'source/current-observation.wire',
                                semantic.file,
                                semantic.binding.bytes,
                                semantic.binding.sha256
                              ),
                              file = files[ordinal],
                              sourceInspection: import('../bundle/RecoveryPhysicalBundle.js').RecoveryCurrentSourceInspectionReference =
                                {
                                  version: 1,
                                  profile: 'gaia-current-composite-source-inspection-v1',
                                  physicalManifestSha256: recoveryDeploymentDigest(manifest),
                                  physicalBindingSha256: manifest.bindingSha256,
                                  fileOrdinal: ordinal,
                                  streamSha256: semantic.streamSha256,
                                  nativeBindingSha256: semantic.nativeBindingSha256,
                                  sourceSha256: recoveryDeploymentDigest(semantic.source),
                                  roots: { ...semantic.roots }
                                };
                            requireRecovery(
                              semantic.physicalManifestSha256 === sourceInspection.physicalManifestSha256,
                              'SAME original physical participant union inspected'
                            );
                            const nextBinding = recoveryDeploymentDigest({
                                domain: 'GAIA-CURRENT-COMPOSITE-WITH-SOURCE-V1',
                                physicalBindingSha256: manifest.bindingSha256,
                                physicalManifestSha256: sourceInspection.physicalManifestSha256,
                                sourceInspection,
                                file
                              }),
                              inspected = parseCurrentCompositePhysicalManifest({
                                ...manifest,
                                bindingSha256: nextBinding,
                                sourceInspection,
                                files: [...manifest.files, file]
                              });
                            const captured = await seal(inspected, semantic, sourceLoan);
                            if (!i.transformation) return captured;
                            const { prepareOriginalCurrentWholeDeployment } =
                              await import('./RecoveryDeploymentReconciliation.js');
                            const wholePreparation = await prepareOriginalCurrentWholeDeployment(sourceLoan, semantic);
                            if (!i.restoreInputStaging) return Object.freeze({ ...captured, wholePreparation });
                            // The original source-Q/physical/Blob/key/Catalog scopes remain live.
                            // No independent R can be inferred from this local restore-input step.
                            return catalog.withOriginalCurrentWholePreparation(
                              sourceLoan,
                              wholePreparation,
                              async (artifact) => {
                                const { withStagedCurrentCompositePhysicalBundle } =
                                  await import('../bundle/RecoveryPhysicalBundle.js');
                                const assertRestoreCurrent = async () => {
                                  await assertCurrent();
                                  await assertOriginalCurrentSemanticSource(semantic, sourceLoan);
                                  await artifact.assertCurrent();
                                };
                                await assertRestoreCurrent();
                                const stageInputSha256 = recoveryDeploymentDigest({
                                    ciphertext: captured.ciphertext,
                                    manifestSha256: captured.manifestSha256,
                                    preparation: wholePreparation.artifact,
                                    instructionSha256: selected.instructionSha256
                                  }),
                                  effect = await catalog.beginOriginalCurrentCaptureEffect(
                                    scope,
                                    control,
                                    'composite-restore-input-stage',
                                    stageInputSha256
                                  ),
                                  restoreKey = await readAt(key.file, 32, 0);
                                try {
                                  const restoreInputStaging = await withStagedCurrentCompositePhysicalBundle(
                                    {
                                      path: captured.ciphertext.path,
                                      key: restoreKey,
                                      expected: identity,
                                      expectedBindingSha256: captured.bindingSha256,
                                      expectedBundleSha256: captured.ciphertext.sha256,
                                      expectedManifestSha256: captured.manifestSha256,
                                      stagingParent: destination,
                                      operationId: i.operationId,
                                      assertCurrent: assertRestoreCurrent
                                    },
                                    (stage) =>
                                      Object.freeze({
                                        version: 1 as const,
                                        phase: 'authenticated-restore-inputs-staged-unadmitted' as const,
                                        directory: stage.directoryPath,
                                        manifestSha256: captured.manifestSha256,
                                        preparationArtifactSha256: wholePreparation.artifact.sha256,
                                        payloadFiles: stage.files.size,
                                        recipientImport: 'not-performed' as const,
                                        admissionGranted: false as const
                                      })
                                  );
                                  // Authentication, callback and every original plaintext FD close must
                                  // settle positively before the durable observed phase is appended.
                                  await assertRestoreCurrent();
                                  await catalog.completeOriginalCurrentCaptureEffect(
                                    effect,
                                    recoveryDeploymentDigest(restoreInputStaging)
                                  );
                                  return Object.freeze({ ...captured, wholePreparation, restoreInputStaging });
                                } finally {
                                  restoreKey.fill(0);
                                }
                              }
                            );
                          });
                        }
                      );
                    return seal(manifest);
                  })
                )
              )
            )
          )
        )
      );
      // These close only the SAME consumed native/data observations. Permanent
      // source exclusions and original A/FIRST/catalog/key owners remain held.
      await native.closeObservations();
      await writer.closeObservations();
      physicalCaptureResults.set(captured, { scope, control });
      await catalog.publishOriginalCurrentCaptureResult(scope, control, captured);
      return captured;
    });
    requireRecovery(
      state.active.size === 0 && !state.opening && !state.first,
      'All actual capture consumers must settle before directory closure'
    );
    await assertOriginalCurrentColdCapture(scope, control);
    state.closing = true;
    for (const directory of state.directories.values()) await directory.file.close();
    state.closed = true;
    clearInterval(state.keeper);
    retainedCurrentCaptures.delete(state);
    return result;
  } catch (error) {
    state.first ??= error;
    throw error;
  }
}
