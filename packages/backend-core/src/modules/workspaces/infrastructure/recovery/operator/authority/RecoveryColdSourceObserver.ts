import {
  COLD_NORMAL_CONFIG_FIELD_PROJECTION_SOURCE,
  COLD_NORMAL_RESULT_READER_SOURCE,
  COLD_ORIGINAL_RUNTIME_INPUT_SOURCE,
  COLD_NORMAL_CONFIGURATION_GRAPH_SOURCE,
  COLD_NORMAL_NATIVE_VIEW_SOURCE,
  COLD_NORMAL_ENVIRONMENT_PROJECTION_SOURCE
} from './observer/ConfigurationSources.js';
import {
  COLD_COLLECTOR_ENGINE_SOURCE,
  COLD_COLLECTOR_EVIDENCE_SOURCE,
  COLD_COLLECTOR_STREAMING_ROOT_SOURCE,
  COLD_COLLECTOR_CONTROL_AND_FRAMES_SOURCE,
  COLD_COLLECTOR_PROFILE_SOURCE,
  COLD_COLLECTOR_DIGEST_SORT_SOURCE,
  COLD_CONTEXTUAL_STATISTIC_SOURCE
} from './observer/EngineSources.js';
import {
  COLD_COLLECTOR_FILESYSTEM_SOURCE,
  COLD_ORIGINAL_ENGINE_FILE_CLASSIFICATION_SOURCE,
  COLD_ORIGINAL_FILESYSTEM_PARTITION_SOURCE,
  COLD_ORIGINAL_ENGINE_FACTS_CODEC_SOURCE,
  COLD_CURRENT_SOURCE_FILES_SOURCE
} from './observer/FilesystemSources.js';
import {
  COLD_COLLECTOR_SQL_ROWS_SOURCE,
  COLD_ORIGINAL_COMMIT_HISTORY_SOURCE,
  COLD_COLLECTOR_SQL_SEQUENCE_SOURCE,
  COLD_COLLECTOR_REDIS_SOURCE,
  COLD_COLLECTOR_REDIS_SNAPSHOT_SOURCE,
  COLD_ORIGINAL_PG_STORAGE_SOURCE
} from './observer/DatabaseSources.js';
import {
  COLD_NORMAL_CHILD_IO_SOURCE,
  COLD_NORMAL_CHILD_POSTEXEC_SOURCE,
  COLD_NORMAL_CHILD_ENTRY_SOURCE,
  COLD_ORIGINAL_FILESYSTEM_CHILD_OWNER_SOURCE
} from './observer/ChildProcessSources.js';
import {
  COLD_CURRENT_NATIVE_DATA_SOURCE,
  COLD_ORIGINAL_EFFECT_PREDICATES_SOURCE,
  COLD_COMPLETE_EFFECT_SCAN_SOURCE,
  COLD_CURRENT_SOURCE_MAIN_SOURCE
} from './observer/ExecutionSources.js';
import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { types as nodeRuntimeTypes } from 'node:util';

/* Genuine original source-FIRST materialization owner; source only, not cold admission. */

/** Pure pre-native support check over the already authenticated actual producer record. This
 * permits no filesystem/authority access; Host must call it before allocating the Q/R observer. */
export function requireRecoveryColdNormalConfigurationReplaySupport(
  record: Readonly<{
    process: Readonly<{ platform: string; execArgv: readonly string[] }>;
    cwd: string;
    loadOptions: unknown;
    environment: readonly Readonly<{ name: string; value: string }>[];
  }>
): void {
  coldShape(
    record.process.platform === 'linux' &&
      record.cwd.startsWith('/') &&
      !record.cwd.includes('\\') &&
      (record.cwd === '/' ||
        record.cwd.split('/').every((part, index) => index === 0 || (part !== '' && part !== '.' && part !== '..')))
  );
  coldShape(
    Array.isArray(record.process.execArgv) &&
      (record.process.execArgv.length === 0 ||
        (record.process.execArgv.length === 1 && record.process.execArgv[0] === '--expose-gc'))
  );
  // A real child must never execute restored startup/preload code before this fixed program.
  // These are explicit unsupported profiles, not a fabricated replacement source environment.
  coldShape(Array.isArray(record.environment) && record.environment.length <= 4096);
  const dynamicStartup = new Set([
    'NODE_OPTIONS',
    'NODE_PATH',
    'NODE_ICU_DATA',
    'NODE_EXTRA_CA_CERTS',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'LD_AUDIT',
    'LD_DEBUG',
    'GCONV_PATH',
    'LOCPATH',
    'OPENSSL_CONF',
    'OPENSSL_ENGINES'
  ]);
  const environmentNames = new Set<string>();
  for (const value of record.environment) {
    coldShape(
      typeof value.name === 'string' &&
        value.name.length > 0 &&
        !value.name.includes('=') &&
        !value.name.includes('\0') &&
        typeof value.value === 'string' &&
        !value.value.includes('\0') &&
        !environmentNames.has(value.name)
    );
    environmentNames.add(value.name);
    coldShape(
      Buffer.from(value.name, 'utf8').toString('utf8') === value.name &&
        Buffer.from(value.value, 'utf8').toString('utf8') === value.value &&
        (!dynamicStartup.has(value.name) || value.value === '')
    );
  }
  const options = record.loadOptions;
  coldShape(
    options !== null && typeof options === 'object' && !nodeRuntimeTypes.isProxy(options) && !Array.isArray(options)
  );
  const bools = ['strictFiles', 'safeErrors', 'strictPaths', 'strictGetters', 'immutable', 'cache'];
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(options))) {
    coldShape(
      Object.hasOwn(descriptor, 'value') &&
        descriptor.enumerable &&
        (['basePath', 'envName', 'argv'].includes(name) || bools.includes(name))
    );
    if (bools.includes(name)) coldShape(typeof descriptor.value === 'boolean');
    else if (name === 'argv')
      coldShape(Array.isArray(descriptor.value) && descriptor.value.every((value) => typeof value === 'string'));
    else coldShape(typeof descriptor.value === 'string');
  }
}

function coldShape(condition: unknown): asserts condition {
  if (!condition) throw new Error('COLD_SOURCE_PROJECTION_REFUSED');
}

/** Exact current shipped guest DATA entry. The original Q owner must authenticate the full
 * complete signed artifact and the separately pinned fixed entry BEFORE import. This is not
 * a source actor/cut/manager capability; the entry introduces no I/O calls. Legacy
 * cold/publisher imports are deliberately absent; no missing historical API is aliased.
 * The fixed entry is OUTSIDE guest-release: adding it inside that signed root would
 * invalidate the original full-tree census. The Q profile binds this fixed entry
 * separately from the complete signed guest-release artifact. */
export const RECOVERY_CURRENT_NATIVE_SOURCE_DATA_LAYOUT = Object.freeze({
  root: '/opt/gaia-recovery/current-agent-data',
  releaseRoot: '/opt/gaia-recovery/current-agent-data/guest-release',
  entry: '/opt/gaia-recovery/current-agent-data/recovery-agent/current-native-data.mjs'
});
export function recoveryCurrentNativeSourceDataEntrySource(): Buffer {
  return Buffer.from(
    "export {parseMachineAgentConfig,machineAgentConfigDigest,machineStatePath} from '../guest-release/apps/workspace-machine-agent/dist/config/MachineAgentConfig.js';\n" +
      "export {parseAnyStoredMachineOperationRecord} from '../guest-release/apps/workspace-machine-agent/dist/operations/OperationJournal.js';\n" +
      "export {ProtectedMachineCapacitySnapshot} from '../guest-release/apps/workspace-machine-agent/dist/workspaces/ProtectedMachineCapacitySnapshot.js';\n" +
      "export {inspectHistoricalManualNativeHostRecoveryData,completedManualNativeHostRecovery} from '../guest-release/apps/workspace-machine-agent/dist/maintenance/ManualNativeHostRecoveryRecords.js';\n" +
      "export {parseMachineServiceInstallation} from '../guest-release/apps/workspace-machine-agent/dist/maintenance/MachineServiceInstallation.js';\n" +
      "export {parseInstalledMachineRelease} from '../guest-release/apps/workspace-machine-agent/dist/release/InstalledMachineRelease.js';\n" +
      "export {parsePublishedDescriptor,PUBLISHER_DOMAIN} from '../guest-release/apps/workspace-machine-agent/dist/release/MachinePublishedDistribution.js';\n" +
      "export {parseMachineBootstrapState} from '../guest-release/apps/workspace-machine-agent/dist/release/MachineBootstrapState.js';\n" +
      "export {MachineIdentity} from '../guest-release/apps/workspace-machine-agent/dist/identity/MachineIdentity.js';\n" +
      "export {ProtectedStateDirectory} from '../guest-release/apps/workspace-machine-agent/dist/state/ProtectedStateDirectory.js';\n" +
      "export {protectedCapacityPolicyChain} from '../guest-release/apps/workspace-machine-agent/dist/workspaces/PendingMachineCapacityPolicyStore.js';\n" +
      "export {assertManualNativeStorageOwner} from '../guest-release/apps/workspace-machine-agent/dist/maintenance/ManualNativeHostCut.js';\n" +
      "export {manualNativeRetainedStorageGeneration} from '../guest-release/apps/workspace-machine-agent/dist/workspaces/LinuxMachineCapacityConfinement.js';\n" +
      "export {parseStoredManagedWorkspace} from '../guest-release/apps/workspace-machine-agent/dist/workspaces/ProtectedWorkspaceStore.js';\n" +
      "export {assertOriginalNativeCapacityPhaseMember,readOriginalNativeCapacityPhaseFamily} from '../guest-release/apps/workspace-machine-agent/dist/workspaces/ProtectedMachineCapacityActivationStore.js';\n" +
      "export {ColdCurrentNativeCaptureSourceSchema,MachineAssignmentSchema,MachineCapacityPolicySchema,parseOriginalNativeCapacityPolicyBytes,machineCapacityPolicyDigest,machineCapacitySpecDigest,assertActiveCapacityRetirement,parseNativeCapacityPhaseBytes,ActiveCapacityChallengePages,nativeCapacityReadyData,activeCapacityValueDigest} from '../guest-release/packages/workspace-machine-protocol/dist/index.js';\n",
    'utf8'
  );
}

import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { constants } from 'node:fs';
import {
  assertRecoveryDirectory,
  recoveryDirectoryPath,
  privateFile,
  writeAll,
  bindPrivateFile,
  assertBoundPrivateFile,
  readAt,
  type RecoveryHeldDirectory,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';
import {
  assertOriginalCurrentColdCapture,
  readOriginalCurrentColdCapture,
  withOriginalCurrentColdCaptureDirectory,
  type RecoveryOriginalCurrentColdCapture,
  type RecoveryOriginalCurrentSourceQ
} from '../deployment/RecoveryDeploymentHost.js';
import {
  assertOriginalColdSourceControl,
  type RecoveryAzureColdControl,
  type ColdOriginalSourceCut
} from '../azure/RecoveryAzureColdControl.js';
import { withOriginalColdAzureSourceStore, type AzureBlobRecoveryWriter } from '../azure/AzureBlobRecoveryWriter.js';
import {
  ColdCurrentNativeCaptureSourceSchema,
  type ColdCurrentNativeCaptureSource
} from '@gaia-framework/workspace-machine-protocol';
import { requireRecovery } from '../catalog/RecoveryCoordinator.js';
import {
  deploymentRecord,
  deploymentDigest,
  deploymentUuid,
  recoveryDeploymentDigest
} from '../deployment/RecoveryDeploymentPlan.js';
import { sameAzureObject, AZURE_TOTAL_BYTES, type AzureCapturedObject } from '../azure/AzureBlobRecoveryProfile.js';
const retainedCurrentBlobArchives = new Set<CurrentBlobArchiveOwner>();
interface CurrentBlobArchiveOwner {
  readonly directory: RecoveryHeldDirectory;
  readonly copies: { file: FileHandle; binding?: RecoveryBoundFile; entry: AzureCapturedObject }[];
  keeper: ReturnType<typeof setInterval>;
  opening?: Promise<FileHandle>;
  pending?: FileHandle;
  archive?: FileHandle;
  archiveBinding?: RecoveryBoundFile;
  first?: unknown;
}
export interface RecoveryCurrentSealedBlobArchive {
  readonly file: FileHandle;
  readonly binding: RecoveryBoundFile;
  readonly objects: number;
  readonly contentBytes: number;
}

/** Actual sealed SOURCE reads only. This private archive includes ALL canonical
 * objects, so physical capture cannot omit an object merely because a SQL
 * semantic projection has not run. Semantic/reference validation remains open. */
export async function withOriginalCurrentSealedBlobArchive<T>(
  scope: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl,
  cut: ColdOriginalSourceCut,
  writer: AzureBlobRecoveryWriter,
  use: (archive: RecoveryCurrentSealedBlobArchive) => Promise<T>
): Promise<T> {
  await assertOriginalCurrentColdCapture(scope, control);
  await assertOriginalColdSourceControl(control, cut);
  const selected = await readOriginalCurrentColdCapture(scope, control);
  return withOriginalCurrentColdCaptureDirectory(scope, control, 'source', async (directory) => {
    const owner: CurrentBlobArchiveOwner = { directory, copies: [], keeper: undefined! };
    owner.keeper = setInterval(() => {
      void owner.archive;
    }, 250);
    retainedCurrentBlobArchives.add(owner);
    const create = async (name: string): Promise<FileHandle> => {
      coldShape(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(name));
      await assertRecoveryDirectory(directory);
      owner.opening = open(
        recoveryDirectoryPath(directory) + '/' + name,
        constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600
      );
      const file = await owner.opening;
      owner.pending = file;
      await privateFile(file);
      await assertRecoveryDirectory(directory);
      return file;
    };
    try {
      const result = await withOriginalColdAzureSourceStore(writer, control, cut, async (store) => {
        const inventory = await store.inventory();
        coldShape(inventory.length <= 256);
        let total = 0;
        for (const [index, entry] of inventory.entries()) {
          await assertOriginalColdSourceControl(control, cut);
          const bytes = await store.read(entry);
          total += bytes.length;
          coldShape(total <= AZURE_TOTAL_BYTES && bytes.length === entry.bytes);
          const captured: AzureCapturedObject = { ...entry, sha256: createHash('sha256').update(bytes).digest('hex') };
          const file = await create('current-blobs-' + selected.instruction.operationId + '-' + index + '.payload');
          const held = { file, entry: captured, binding: undefined as RecoveryBoundFile | undefined };
          owner.copies.push(held);
          owner.pending = undefined;
          await writeAll(file, bytes);
          await file.sync();
          held.binding = await bindPrivateFile(file, { bytes: captured.bytes, sha256: captured.sha256 });
          bytes.fill(0);
        }
        const again = await store.inventory();
        coldShape(again.length === inventory.length);
        for (let index = 0; index < inventory.length; index++) sameAzureObject(inventory[index], again[index]);
        const header = Buffer.from(
          JSON.stringify({
            version: 1,
            profile: 'gaia-current-sealed-source-blobs-v1',
            operationId: selected.instruction.operationId,
            enrollmentSha256: selected.enrollmentSha256,
            backendSourceCutSha256: cut.sourceCutSha256,
            blobSeal: cut.blobSeal,
            sourceProfile: store.profile,
            objects: owner.copies.map((copy) => copy.entry)
          }) + '\n'
        );
        coldShape(header.length <= 16 * 1024 * 1024);
        const archive = await create('current-blobs-' + selected.instruction.operationId + '.capture');
        owner.archive = archive;
        owner.pending = undefined;
        const prefix = Buffer.alloc(12);
        prefix.write('GAIACB01', 0, 'ascii');
        prefix.writeUInt32BE(header.length, 8);
        await writeAll(archive, prefix);
        await writeAll(archive, header);
        for (const copy of owner.copies) {
          coldShape(copy.binding);
          await assertBoundPrivateFile(copy.file, copy.binding);
          for (let at = 0; at < copy.entry.bytes;) {
            const bytes = await readAt(copy.file, Math.min(65536, copy.entry.bytes - at), at);
            await writeAll(archive, bytes);
            at += bytes.length;
          }
          await assertBoundPrivateFile(copy.file, copy.binding);
        }
        await archive.sync();
        await directory.file.sync();
        owner.archiveBinding = await bindPrivateFile(archive);
        await assertOriginalColdSourceControl(control, cut);
        await assertOriginalCurrentColdCapture(scope, control);
        const result = await use(
          Object.freeze({
            file: archive,
            binding: owner.archiveBinding,
            objects: inventory.length,
            contentBytes: total
          })
        );
        await assertBoundPrivateFile(archive, owner.archiveBinding);
        await assertOriginalCurrentColdCapture(scope, control);
        return result;
      });
      // Each SAME original close must positively settle. A failed/unreturned close
      // leaves this exact owner retained; no fd/event/GC result is treated as proof.
      for (const copy of owner.copies) {
        await copy.file.close();
      }
      coldShape(owner.archive);
      await owner.archive.close();
      clearInterval(owner.keeper);
      retainedCurrentBlobArchives.delete(owner);
      return result;
    } catch (error) {
      owner.first ??= error;
      return new Promise<never>(() => {});
    }
  });
}

/** Fixed shipped builtin-only field projector; requires the original collector engine prefix. */
export function recoveryColdNormalConfigurationProjectionSource(): Buffer {
  return Buffer.from(COLD_NORMAL_CONFIG_FIELD_PROJECTION_SOURCE, 'utf8');
}

export const RECOVERY_COLD_SQL_TRANSITION_PHASES: readonly string[] = Object.freeze([
  'original-sql-owner-before-effects',
  'readonly-rollback-entered',
  'readonly-rollback-acknowledged',
  'write-begin-entered',
  'write-begin-acknowledged',
  ...[0, 1, 2, 3, 4].flatMap((index) => [`ddl-${index}-entered`, `ddl-${index}-acknowledged`]),
  ...[0, 1].flatMap((index) => [`identity-update-${index}-entered`, `identity-update-${index}-acknowledged`]),
  'insert-machine-entered',
  'insert-machine-acknowledged',
  'insert-preparation-entered',
  'insert-preparation-acknowledged',
  'original-nextval-entered',
  'original-nextval-acknowledged',
  'nontransactional-nextval-observed',
  'insert-migration-entered',
  'insert-migration-acknowledged',
  'original-commit-entered',
  'original-commit-acknowledged',
  'original-commit-observed'
]);

/** V2 is explicit: complete original DDL birth output is not a V1 event extension or authority DTO. */
export const RECOVERY_COLD_SQL_TRANSITION_PHASES_V2: readonly string[] = Object.freeze([
  ...RECOVERY_COLD_SQL_TRANSITION_PHASES.slice(0, 15),
  'original-ddl-birth-entered',
  'original-ddl-birth-acknowledged',
  'original-ddl-birth-observed',
  ...RECOVERY_COLD_SQL_TRANSITION_PHASES.slice(15)
]);

export const RECOVERY_COLD_CATALOG_ACL_COLUMNS: Readonly<Record<string, string>> = Object.freeze({
  'pg_catalog.pg_attribute': 'attacl',
  'pg_catalog.pg_class': 'relacl',
  'pg_catalog.pg_database': 'datacl',
  'pg_catalog.pg_default_acl': 'defaclacl',
  'pg_catalog.pg_foreign_data_wrapper': 'fdwacl',
  'pg_catalog.pg_foreign_server': 'srvacl',
  'pg_catalog.pg_init_privs': 'initprivs',
  'pg_catalog.pg_language': 'lanacl',
  'pg_catalog.pg_largeobject_metadata': 'lomacl',
  'pg_catalog.pg_namespace': 'nspacl',
  'pg_catalog.pg_parameter_acl': 'paracl',
  'pg_catalog.pg_proc': 'proacl',
  'pg_catalog.pg_tablespace': 'spcacl',
  'pg_catalog.pg_type': 'typacl'
});

/** Exact original source engine evidence only; no target/finalization reader. */
export function recoveryColdEngineEvidenceSource(): Buffer {
  return Buffer.from(COLD_COLLECTOR_EVIDENCE_SOURCE, 'utf8');
}

/** Native ACL semantics only; original authenticated physical bytes remain separate. */
const COLD_NATIVE_ACL_SOURCE =
  'const nativeCatalogAclColumns=' +
  JSON.stringify(RECOVERY_COLD_CATALOG_ACL_COLUMNS) +
  ';\n' +
  String.raw`
function originalAclSQL(expression) {
  requireFixed(expression === 'c.relacl' || expression === 'n.nspacl'
    || Object.values(nativeCatalogAclColumns).some(name=>expression==='"'+name+'"'));
  return "pg_catalog.jsonb_build_object('state',CASE WHEN "+expression+" IS NULL THEN 'null-default' WHEN pg_catalog.cardinality("
    +expression+")=0 THEN 'empty' ELSE 'items' END,'dimensions',pg_catalog.array_ndims("+expression+")"
    +",'lower',pg_catalog.array_lower("+expression+",1),'upper',pg_catalog.array_upper("+expression+",1),'items',"
    +"(SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('subscript',s.subscript,'privileges',"
    +"(SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('grantorOid',a.grantor::pg_catalog.text,"
    +"'grantorRole',grantor.rolname,'granteeOid',a.grantee::pg_catalog.text,'granteeRole',CASE WHEN a.grantee=0 THEN NULL ELSE grantee.rolname END,"
    +"'privilegeType',a.privilege_type,'isGrantable',a.is_grantable) ORDER BY a.privilege_type COLLATE pg_catalog.\"C\"),'[]'::pg_catalog.jsonb) "
    +"FROM pg_catalog.aclexplode(ARRAY["+expression+"[s.subscript]]) a "
    +"LEFT JOIN pg_catalog.pg_roles grantor ON grantor.oid=a.grantor LEFT JOIN pg_catalog.pg_roles grantee ON grantee.oid=a.grantee)) "
    +"ORDER BY s.subscript),'[]'::pg_catalog.jsonb) FROM pg_catalog.generate_subscripts("+expression+",1) s(subscript)))";
}
function requireOriginalNativeAcl(value, major) {
  shape(value, ['state', 'dimensions', 'lower', 'upper', 'items']);
  requireFixed([16, 17, 18].includes(major) && Array.isArray(value.items) && value.items.length <= 32767);
  if (value.state === 'null-default' || value.state === 'empty') {
    requireFixed(value.dimensions === null && value.lower === null && value.upper === null && value.items.length === 0);
    return value;
  }
  requireFixed(value.state === 'items' && value.dimensions === 1 && Number.isInteger(value.lower) && Number.isInteger(value.upper)
    && value.lower >= -2147483648 && value.upper <= 2147483647 && value.upper >= value.lower
    && value.upper - value.lower + 1 === value.items.length);
  const privileges = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'EXECUTE',
    'USAGE', 'CREATE', 'TEMPORARY', 'CONNECT', 'SET', 'ALTER SYSTEM', ...(major >= 17 ? ['MAINTAIN'] : [])]);
  const oid = (input, zero) => requireFixed(typeof input === 'string' && /^(0|[1-9][0-9]{0,9})$/.test(input)
    && BigInt(input) <= 4294967295n && (zero || input !== '0'));
  for (let index = 0; index < value.items.length; index++) {
    const item = value.items[index]; shape(item, ['subscript', 'privileges']);
    requireFixed(item.subscript === value.lower + index && Array.isArray(item.privileges)
      && item.privileges.length > 0 && item.privileges.length <= privileges.size,
      'COLD_UNRECOVERABLE_ZERO_PRIVILEGE_ACL_ITEM');
    let previous = ''; const first = item.privileges[0];
    for (const grant of item.privileges) {
      shape(grant, ['grantorOid', 'grantorRole', 'granteeOid', 'granteeRole', 'privilegeType', 'isGrantable']);
      oid(grant.grantorOid, false); oid(grant.granteeOid, true); text(grant.grantorRole, 63);
      requireFixed(grant.grantorRole.length > 0 && !grant.grantorRole.includes('\0'));
      if (grant.granteeOid === '0') requireFixed(grant.granteeRole === null);
      else { text(grant.granteeRole, 63); requireFixed(grant.granteeRole.length > 0 && !grant.granteeRole.includes('\0')); }
      requireFixed(grant.grantorOid === first.grantorOid && grant.granteeOid === first.granteeOid
        && grant.grantorRole === first.grantorRole && grant.granteeRole === first.granteeRole
        && typeof grant.isGrantable === 'boolean' && privileges.has(grant.privilegeType)
        && (previous === '' || Buffer.compare(Buffer.from(previous), Buffer.from(grant.privilegeType)) < 0));
      previous = grant.privilegeType;
    }
  }
  return value; // Preserve repeated identical original items; never deduplicate ACL arrays.
}
`;

const COLD_COLLECTOR_SQL_CATALOG_SOURCE =
  COLD_NATIVE_ACL_SOURCE +
  String.raw`
async function originalPostgresIdentity(pg, tool, originalEvidence) {
  const observed = await pg.json("SELECT pg_catalog.jsonb_build_object('version',pg_catalog.current_setting('server_version'),'major',pg_catalog.current_setting('server_version_num')::integer/10000,'systemIdentifier',(pg_catalog.pg_control_system()).system_identifier::text,'databaseOid',(SELECT oid::text FROM pg_catalog.pg_database WHERE datname=pg_catalog.current_database()),'databaseName',pg_catalog.current_database(),'snapshotId',pg_catalog.pg_export_snapshot(),'blockBytes',(pg_catalog.pg_control_init()).database_block_size,'walSegmentBytes',(pg_catalog.pg_control_init()).bytes_per_wal_segment,'readOnly',pg_catalog.current_setting('transaction_read_only'),'isolation',pg_catalog.current_setting('transaction_isolation'),'searchPath',pg_catalog.current_setting('search_path'),'role',CURRENT_USER,'maxIdentifierLength',pg_catalog.current_setting('max_identifier_length')::integer,'standardConformingStrings',pg_catalog.current_setting('standard_conforming_strings'),'fsync',pg_catalog.current_setting('fsync'),'fullPageWrites',pg_catalog.current_setting('full_page_writes'),'synchronousCommit',pg_catalog.current_setting('synchronous_commit'),'synchronousStandbyNames',pg_catalog.current_setting('synchronous_standby_names'),'summarizeWal',pg_catalog.current_setting('summarize_wal',true),'trackCommitTimestamp',pg_catalog.current_setting('track_commit_timestamp'))");
  shape(observed, ['version', 'major', 'systemIdentifier', 'databaseOid', 'databaseName', 'snapshotId', 'blockBytes', 'walSegmentBytes', 'readOnly', 'isolation', 'searchPath', 'role', 'maxIdentifierLength', 'standardConformingStrings', 'fsync', 'fullPageWrites', 'synchronousCommit', 'synchronousStandbyNames', 'summarizeWal', 'trackCommitTimestamp']);
  requireFixed(observed.version === tool.postgres.version && observed.major === tool.postgres.major
    && observed.blockBytes === tool.postgres.blockBytes && observed.walSegmentBytes === tool.postgres.walSegmentBytes
    && observed.databaseName === tool.postgres.database && observed.role === tool.postgres.loginRole
    && observed.readOnly === 'on' && observed.isolation === 'repeatable read' && observed.searchPath === 'pg_catalog' && observed.maxIdentifierLength === 63 && observed.standardConformingStrings === 'on'
    && observed.fsync==='on'&&observed.fullPageWrites==='on'&&observed.synchronousCommit==='on'
    &&observed.synchronousStandbyNames===''&&observed.trackCommitTimestamp==='on'
    &&(tool.postgres.major>=17?observed.summarizeWal==='off':observed.summarizeWal===null),
    'COLD_ACTUAL_PRIVATE_ENGINE_DURABILITY_POLICY_REFUSED');
  decimal(observed.systemIdentifier); decimal(observed.databaseOid); text(observed.snapshotId, 256);
  return { ...observed, buildSha256: tool.postgres.binarySha256,
    recoveryEvidenceSha256: originalEvidence.sha256,
    originalSettingsSha256: digest(Buffer.from(JSON.stringify(canonical(['gaia-cold-original-pg-config-v1', originalEvidence.evidence.postgres.sourceConfiguration])))) };
}
const RAW_RELATION_CATALOG_SQL = "SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('schema',n.nspname,'name',c.relname,'kind',c.relkind,'persistence',c.relpersistence,'partition',c.relispartition,'tablespace',c.reltablespace::text,'owner',pg_catalog.pg_get_userbyid(c.relowner),'acl',"+originalAclSQL('c.relacl')+",'options',c.reloptions,'rowSecurity',c.relrowsecurity,'forceRowSecurity',c.relforcerowsecurity,'replicaIdentity',c.relreplident,'partitionBound',pg_catalog.pg_get_expr(c.relpartbound,c.oid),'parents',(SELECT COALESCE(pg_catalog.jsonb_agg(pn.nspname||'.'||pc.relname ORDER BY inh.inhseqno),'[]'::jsonb) FROM pg_catalog.pg_inherits inh JOIN pg_catalog.pg_class pc ON pc.oid=inh.inhparent JOIN pg_catalog.pg_namespace pn ON pn.oid=pc.relnamespace WHERE inh.inhrelid=c.oid),'columns',(SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name',a.attname,'ordinal',a.attnum,'nullable',NOT a.attnotnull,'typeSchema',tn.nspname,'typeName',t.typname,'typeModifier',a.atttypmod,'collation',a.attcollation::text,'identity',a.attidentity,'generated',a.attgenerated,'default',pg_catalog.pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum),'[]'::jsonb) FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid JOIN pg_catalog.pg_namespace tn ON tn.oid=t.typnamespace LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),'indexes',(SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('name',ic.relname,'primary',i.indisprimary,'unique',i.indisunique,'valid',i.indisvalid,'ready',i.indisready,'live',i.indislive,'definition',pg_catalog.pg_get_indexdef(i.indexrelid),'predicate',pg_catalog.pg_get_expr(i.indpred,i.indrelid),'expressions',pg_catalog.pg_get_expr(i.indexprs,i.indrelid),'columnNumbers',i.indkey::text,'keyAttributeCount',i.indnkeyatts,'attributeCount',i.indnatts,'nullsNotDistinct',i.indnullsnotdistinct,'accessMethod',am.amname,'opclasses',(SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('schema',onsp.nspname,'name',opc.opcname,'default',opc.opcdefault,'familySchema',fnsp.nspname,'family',opf.opfname) ORDER BY ord) FROM pg_catalog.unnest(i.indclass::oid[]) WITH ORDINALITY AS oc(oid,ord) JOIN pg_catalog.pg_opclass opc ON opc.oid=oc.oid JOIN pg_catalog.pg_namespace onsp ON onsp.oid=opc.opcnamespace JOIN pg_catalog.pg_opfamily opf ON opf.oid=opc.opcfamily JOIN pg_catalog.pg_namespace fnsp ON fnsp.oid=opf.opfnamespace),'collations',(SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid',co.oid::text,'schema',cn.nspname,'name',co.collname,'provider',co.collprovider,'deterministic',co.collisdeterministic,'locale',co.collcollate,'ctype',co.collctype,'version',co.collversion) ORDER BY ord) FROM pg_catalog.unnest(i.indcollation::oid[]) WITH ORDINALITY AS cs(oid,ord) LEFT JOIN pg_catalog.pg_collation co ON co.oid=cs.oid LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace)) ORDER BY ic.relname COLLATE \"C\"),'[]'::jsonb) FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid JOIN pg_catalog.pg_am am ON am.oid=ic.relam WHERE i.indrelid=c.oid)) ORDER BY n.nspname COLLATE \"C\",c.relname COLLATE \"C\"),'[]'::jsonb) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('information_schema','pg_toast') AND n.nspname !~ '^pg_(temp|toast_temp)_' AND c.relkind IN ('r','m','p','f','v') AND (n.nspname<>'pg_catalog' OR c.relkind='r')";
const RAW_CATALOG_OBJECTS_SQL = "SELECT COALESCE(pg_catalog.jsonb_agg(item ORDER BY item->>'kind' COLLATE \"C\",item->>'identity' COLLATE \"C\"),'[]'::jsonb) FROM (SELECT pg_catalog.jsonb_build_object('kind','schema','identity',n.nspname,'definition',pg_catalog.jsonb_build_object('owner',pg_catalog.pg_get_userbyid(n.nspowner),'acl',"+originalAclSQL('n.nspacl')+")) item FROM pg_catalog.pg_namespace n WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') AND n.nspname !~ '^pg_(temp|toast_temp)_' UNION ALL SELECT pg_catalog.jsonb_build_object('kind','constraint','identity',n.nspname||'.'||c.relname||'.'||q.conname,'definition',pg_catalog.pg_get_constraintdef(q.oid,true)) FROM pg_catalog.pg_constraint q JOIN pg_catalog.pg_class c ON c.oid=q.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') UNION ALL SELECT pg_catalog.jsonb_build_object('kind','function','identity',n.nspname||'.'||p.proname||'('||pg_catalog.pg_get_function_identity_arguments(p.oid)||')','definition',pg_catalog.pg_get_functiondef(p.oid)) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.prokind IN ('f','p','w') UNION ALL SELECT pg_catalog.jsonb_build_object('kind','trigger','identity',n.nspname||'.'||c.relname||'.'||t.tgname,'definition',pg_catalog.pg_get_triggerdef(t.oid,true)) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema','pg_toast') UNION ALL SELECT pg_catalog.jsonb_build_object('kind','extension','identity',e.extname,'definition',pg_catalog.jsonb_build_object('version',e.extversion,'schema',n.nspname,'relocatable',e.extrelocatable,'config',e.extconfig::text,'condition',e.extcondition::text)) FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid=e.extnamespace) all_objects";
async function originalTypeCodecs(pg) {
  const raw = await pg.json("SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('oid',t.oid::text,'schema',n.nspname,'name',t.typname,'kind',t.typtype,'category',t.typcategory,'element',CASE WHEN t.typelem=0 THEN NULL ELSE en.nspname||'.'||et.typname END,'base',CASE WHEN t.typbasetype=0 THEN NULL ELSE bn.nspname||'.'||bt.typname END,'sendSchema',sn.nspname,'sendName',s.proname,'sendLanguage',l.lanname,'sendSymbol',s.prosrc,'sendLibrary',s.probin,'length',t.typlen,'byValue',t.typbyval,'alignment',t.typalign,'storage',t.typstorage,'notNull',t.typnotnull,'typeModifier',t.typtypmod,'default',t.typdefault,'enum',(SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('label',e.enumlabel,'sortOrder',e.enumsortorder::text) ORDER BY e.enumsortorder),'[]'::jsonb) FROM pg_catalog.pg_enum e WHERE e.enumtypid=t.oid)) ORDER BY n.nspname COLLATE \"C\",t.typname COLLATE \"C\"),'[]'::jsonb) FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace LEFT JOIN pg_catalog.pg_type et ON et.oid=t.typelem LEFT JOIN pg_catalog.pg_namespace en ON en.oid=et.typnamespace LEFT JOIN pg_catalog.pg_type bt ON bt.oid=t.typbasetype LEFT JOIN pg_catalog.pg_namespace bn ON bn.oid=bt.typnamespace LEFT JOIN pg_catalog.pg_proc s ON s.oid=t.typsend LEFT JOIN pg_catalog.pg_namespace sn ON sn.oid=s.pronamespace LEFT JOIN pg_catalog.pg_language l ON l.oid=s.prolang WHERE t.typisdefined");
  requireFixed(Array.isArray(raw)); const types = new Map();
  for (const type of raw) { text(type.schema, 63); text(type.name, 63); const name = type.schema + '.' + type.name; requireFixed(!types.has(name)); types.set(name, type); }
  return { raw, types };
}
function fixedBinarySender(name, types, seen = new Set()) {
  requireFixed(!seen.has(name), 'COLD_RECURSIVE_CODEC_REFUSED'); seen.add(name);
  const type = types.get(name); requireFixed(type, 'COLD_UNKNOWN_BINARY_CODEC');
  // Exact native delegates verified in retained official PG16/17/18 implementation bodies:
  // pg_node_tree_send -> textsend; statistics senders -> byteasend. Capture-only lossless
  // same-build bytes do NOT assert that their unsupported receive functions restore values.
  const specialized={ 'pg_catalog.pg_node_tree':'pg_node_tree_send','pg_catalog.pg_ndistinct':'pg_ndistinct_send',
    'pg_catalog.pg_dependencies':'pg_dependencies_send','pg_catalog.pg_mcv_list':'pg_mcv_list_send' };
  if(Object.hasOwn(specialized,name)){
    requireFixed(type.sendSchema==='pg_catalog'&&type.sendLanguage==='internal'&&type.sendLibrary===null
      &&type.sendName===specialized[name]&&type.sendSymbol===specialized[name]&&type.element===null&&type.base===null,
      'COLD_SPECIAL_CATALOG_SENDER_REFUSED');return 'pg_catalog.'+quoteIdentifier(type.sendName);
  }
  const approved = new Set(['boolsend','byteasend','charsend','namesend','int2send','int4send','int8send','int2vectorsend','oidvectorsend','regprocsend','textsend','oidsend','tidsend','xidsend','cidsend','json_send','jsonb_send','xml_send','point_send','lseg_send','path_send','box_send','poly_send','line_send','circle_send','cidr_send','float4send','float8send','unknownsend','moneysend','macaddr_send','inet_send','bpcharsend','varcharsend','date_send','time_send','timestamp_send','timestamptz_send','interval_send','timetz_send','bit_send','varbit_send','numeric_send','refcursor_send','regproceduresend','regopersend','regoperatorsend','regclasssend','regtypesend','regrolesend','regnamespacesend','uuid_send','pg_lsn_send','tsvector_send','gtsvector_send','tsquery_send','regconfigsend','regdictionarysend','enum_send','array_send']);
  requireFixed(type.sendSchema === 'pg_catalog' && type.sendLanguage === 'internal' && type.sendLibrary === null
    && approved.has(type.sendName) && type.sendSymbol === type.sendName, 'COLD_SOURCE_DEFINED_CODEC_REFUSED');
  if (type.element !== null) fixedBinarySender(type.element, types, new Set(seen));
  if (type.base !== null) fixedBinarySender(type.base, types, new Set(seen));
  return 'pg_catalog.' + quoteIdentifier(type.sendName);
}
function actualIndexColumns(actual, index) {
  requireFixed(typeof index.columnNumbers === 'string' && /^[0-9]+(?: [0-9]+)*$/.test(index.columnNumbers));
  natural(index.keyAttributeCount, 32767); natural(index.attributeCount, 32767);
  requireFixed(index.keyAttributeCount > 0 && index.keyAttributeCount <= index.attributeCount);
  const ordinals = index.columnNumbers.split(' ').map(Number); requireFixed(ordinals.length === index.attributeCount);
  return ordinals.slice(0, index.keyAttributeCount).map(ordinal => {
    const column = actual.columns.find(column => column.ordinal === ordinal); requireFixed(column, 'COLD_EXPRESSION_INDEX_KEY_REFUSED'); return column.name;
  });
}
function affectedIndexSemantics(actual, index) {
  requireFixed(index.valid && index.ready && index.live && index.accessMethod === 'btree'
    && index.predicate === null && index.expressions === null, 'COLD_UNSUPPORTED_AFFECTED_UNIQUE_INDEX');
  const columns = actualIndexColumns(actual, index);
  requireFixed(Array.isArray(index.opclasses) && index.opclasses.length === index.keyAttributeCount
    && Array.isArray(index.collations) && index.collations.length === index.keyAttributeCount);
  for (let position = 0; position < columns.length; position++) {
    const column = actual.columns.find(column => column.name === columns[position]); requireFixed(column);
    const op = index.opclasses[position], collation = index.collations[position];
    // Exact affected equality profiles are fixed, not a caller-supplied 'qualified' boolean.
    const opclasses = { uuid: 'uuid_ops', int2: 'int2_ops', int4: 'int4_ops', int8: 'int8_ops', bytea: 'bytea_ops',
      text: 'text_ops', varchar: 'text_ops', name: 'name_ops', bool: 'bool_ops', timestamptz: 'timestamptz_ops' };
    requireFixed(column.typeSchema === 'pg_catalog' && Object.hasOwn(opclasses, column.typeName)
      && op.schema === 'pg_catalog' && op.default === true && op.name === opclasses[column.typeName]
      && op.familySchema === 'pg_catalog', 'COLD_AFFECTED_EQUALITY_PROFILE_REFUSED');
    // Binary key absence is an authority only where the actual equality cannot equate unequal encoded bytes.
    if (['text', 'varchar', 'name'].includes(column.typeName)) requireFixed(collation && collation.schema === 'pg_catalog'
      && collation.deterministic === true && ['c', 'i', 'b', 'd'].includes(collation.provider), 'COLD_AFFECTED_COLLATION_REFUSED');
    else requireFixed(collation && collation.oid === null, 'COLD_UNEXPECTED_INDEX_COLLATION');
  }
  return columns;
}
async function qualifiedOriginalCatalog(pg, expectedSchema, actualPostgresMajor) {
  // This is consistency qualification within externally admitted TRUSTED_SOURCE_AUTHENTICATED_BACKUP.
  // A same-server catalog hash is never hostile-core-catalog attestation or native admission.
  shape(expectedSchema, ['version', 'relations', 'objects', 'typeCatalogSha256', 'relationCatalogSha256', 'objectCatalogSha256']);
  requireFixed(expectedSchema.version === 1 && Array.isArray(expectedSchema.relations) && Array.isArray(expectedSchema.objects));
  const rawRelations = await pg.json(RAW_RELATION_CATALOG_SQL), rawObjects = await pg.json(RAW_CATALOG_OBJECTS_SQL), codecs = await originalTypeCodecs(pg);
  requireFixed(Array.isArray(rawRelations) && Array.isArray(rawObjects));
  for (const relation of rawRelations) requireOriginalNativeAcl(relation.acl, actualPostgresMajor);
  for (const object of rawObjects) if (object.kind === 'schema') requireOriginalNativeAcl(object.definition.acl, actualPostgresMajor);
  requireFixed(digest(Buffer.from(JSON.stringify(canonical(rawRelations)))) === sha(expectedSchema.relationCatalogSha256)
    && digest(Buffer.from(JSON.stringify(canonical(rawObjects)))) === sha(expectedSchema.objectCatalogSha256)
    && digest(Buffer.from(JSON.stringify(canonical(codecs.raw)))) === sha(expectedSchema.typeCatalogSha256));
  const result=await projectQualifiedOriginalCatalogRows(pg,expectedSchema.relations,rawRelations,rawObjects,codecs,actualPostgresMajor,false);
  requireFixed(JSON.stringify(result.objects)===JSON.stringify(expectedSchema.objects));return result;
}
async function projectQualifiedOriginalCatalogRows(pg,expectedRelations,rawRelations,rawObjects,codecs,actualPostgresMajor,target){
  requireFixed(Array.isArray(rawRelations) && rawRelations.length === expectedRelations.length);
  if(expectedRelations.some(row=>row.identity==='pg_catalog.pg_attribute'&&row.columns.some(column=>column.name==='attmissingval')))
    await qualifyOriginalAttributeMissingSenders(pg,codecs.types);
  const relations = [];
  for (let index = 0; index < rawRelations.length; index++) {
    const expected=expectedRelations[index],actual=target?rawRelations.find(row=>row.schema+'.'+row.name===expected.identity):rawRelations[index];requireFixed(actual);
    requireFixed(actual.schema + '.' + actual.name === expected.identity && ['r', 'm', 'p'].includes(actual.kind)
      && actual.persistence === 'p' && Array.isArray(actual.columns) && actual.columns.length === expected.columns.length);
    const columns = actual.columns.map((column, position) => {
      const value = { name: column.name, type: column.typeSchema + '.' + column.typeName,
        ordinal: column.ordinal, nullable: column.nullable, codec: column.typeSchema==='pg_catalog'&&column.typeName==='_aclitem'
          &&nativeCatalogAclColumns[actual.schema+'.'+actual.name]===column.name?'postgres-native-acl-v1':'postgres-binary-v1' };
      requireFixed(JSON.stringify(value) === JSON.stringify(expected.columns[position]));
      binaryExpression({identity:actual.schema+'.'+actual.name},value,codecs.types); return value;
    });
    const affected = ['public.workspace_computers', 'public.workspace_execution_machines', 'public.knex_migrations'].includes(expected.identity)||target&&expected.identity==='public.workspace_machine_cold_admissions';
    const primary = actual.indexes.filter(item => item.primary); requireFixed(primary.length <= 1);
    const primaryKey = primary.length ? actualIndexColumns(actual, primary[0]) : [];
    requireFixed(JSON.stringify(primaryKey) === JSON.stringify(expected.primaryKey));
    const uniqueKeys = [];
    for (const item of actual.indexes) {
      if (!item.unique || item.primary) continue;
      // Untouched partial/expression index definitions remain in the complete raw schema fingerprint.
      // They are not falsely represented as a complete all-row equality-key inventory.
      if (item.predicate !== null || item.expressions !== null) { requireFixed(!affected, 'COLD_UNSUPPORTED_AFFECTED_UNIQUE_INDEX'); continue; }
      const selected = affected ? affectedIndexSemantics(actual, item) : actualIndexColumns(actual, item);
      uniqueKeys.push({ name: item.name, columns: selected, nullsDistinct: !item.nullsNotDistinct });
    }
    if (affected && primary.length) affectedIndexSemantics(actual, primary[0]);
    requireFixed(JSON.stringify(uniqueKeys) === JSON.stringify(expected.uniqueKeys));
    requireFixed(Array.isArray(expected.domains) && expected.domains.length > 0);
    // Domain membership is the fixed externally enrolled application projection; actual relation/codecs/keys above are observed.
    relations.push({ identity: actual.schema + '.' + actual.name, columns, primaryKey, uniqueKeys, domains: [...expected.domains] });
  }
  const objects = rawObjects.map(object => ({ kind: object.kind, identity: object.identity,
    semanticSha256: digest(Buffer.from(JSON.stringify(canonical(object.definition)))) }));
  const sequenceEvidence = await originalSequences(pg, actualPostgresMajor); objects.push(...sequenceEvidence.objects);
  for (const actual of rawRelations) objects.push({ kind: 'relation', identity: actual.schema + '.' + actual.name,
    semanticSha256: digest(Buffer.from(JSON.stringify(canonical(actual)))) });
  for (const type of codecs.raw) { const {oid,...definition}=type;
    // Original OIDs are separately committed by typeOids/native type-catalog qualification;
    // semantic definitions never predict a future migration-born numeric OID.
    objects.push({ kind: 'type', identity: type.schema + '.' + type.name,
      semanticSha256: digest(Buffer.from(JSON.stringify(canonical(definition)))) }); }
  objects.sort((left, right) => Buffer.compare(Buffer.from(left.kind), Buffer.from(right.kind))
    || Buffer.compare(Buffer.from(left.identity), Buffer.from(right.identity)));
  return { relations, objects, codecs: codecs.types, rawRelations, rawObjects, actualPostgresMajor,
    sequences: sequenceEvidence.sequences, migrationLedger: sequenceEvidence.migrationLedger };
}
`;

/** Fixed catalog acquisition/qualification source; never a caller SQL selector. */
export function recoveryColdOriginalSqlCatalogSource(): Buffer {
  return Buffer.from(COLD_COLLECTOR_SQL_CATALOG_SOURCE, 'utf8');
}

/** Source bytes reused by the fixed observer and actuator renderer; never a native/session capability. */
export function recoveryColdStreamingRootSource(): Buffer {
  return Buffer.from(COLD_COLLECTOR_STREAMING_ROOT_SOURCE, 'utf8');
}

/** Actual fixed SQL row renderer/reader source only; not a query selector or native grant. */
export function recoveryColdOriginalSqlRowsSource(): Buffer {
  return Buffer.from(COLD_COLLECTOR_SQL_ROWS_SOURCE, 'utf8');
}

export function recoveryColdOriginalCommitHistorySource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_COMMIT_HISTORY_SOURCE, 'utf8');
}

/** Exact fixed RESP/value-root implementation bytes for owning tests, not an authority or command selector. */
export function recoveryColdRedisReaderSource(): Buffer {
  return Buffer.from(COLD_COLLECTOR_DIGEST_SORT_SOURCE + COLD_COLLECTOR_REDIS_SOURCE, 'utf8');
}

/** Fixed private-input codec bytes only; source service/A/native membership remains external. */
export function recoveryColdOriginalRuntimeInputSource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_RUNTIME_INPUT_SOURCE, 'utf8');
}

/** Fixed source bytes only, never caller JavaScript or authority. */
export function recoveryColdNormalConfigurationGraphSource(): Buffer {
  // Only this private root entry can initialize the once-only state. Maintained-module edges
  // can reach the frozen filesystem facade but cannot import/mint/replace the state object.
  const module =
    'export let snapshot;\nexport function initialize(value){' +
    'if(snapshot!==undefined)throw new Error("COLD_NORMAL_STATE_REINITIALIZATION");snapshot=value;}\n';
  return Buffer.from(
    'const normalSnapshotStateModuleSource=' + JSON.stringify(module) + ';\n' + COLD_NORMAL_CONFIGURATION_GRAPH_SOURCE,
    'utf8'
  );
}

/** Source only. The native owner must prove original readonly mounts, real credential drop and LSM
 * qualification; this function never creates a namespace or makes root access emulate a service. */
export function recoveryColdNativeConfigurationViewSource(): Buffer {
  return Buffer.from(COLD_NORMAL_NATIVE_VIEW_SOURCE, 'utf8');
}

export function recoveryColdNormalConfigurationChildIOSource(): Buffer {
  return Buffer.from(COLD_NORMAL_CHILD_IO_SOURCE, 'utf8');
}

/** Fixed filesystem child/source bytes only; actual original profiles/native admission remain required. */
export function recoveryColdOriginalFilesystemChildSource(): Buffer {
  return Buffer.from(
    'const fixedFilesystemProgramSource=' +
      JSON.stringify(COLD_COLLECTOR_FILESYSTEM_SOURCE) +
      ';\n' +
      COLD_ORIGINAL_FILESYSTEM_CHILD_OWNER_SOURCE
  );
}

/** Fixed native catalog/control observations only; original transaction/native membership is
 * provided exclusively by the owning full collector, never by this source getter or its DATA. */
export function recoveryColdOriginalPostgresStorageSource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_PG_STORAGE_SOURCE, 'utf8');
}

export function recoveryColdNormalEnvironmentProjectionSource(): Buffer {
  return Buffer.from(COLD_NORMAL_ENVIRONMENT_PROJECTION_SOURCE, 'utf8');
}

/** Same closed role recipe for original and recipient scans; DATA is not native authority. */
export function recoveryColdOriginalEngineFileClassificationSource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_ENGINE_FILE_CLASSIFICATION_SOURCE, 'utf8');
}

export function recoveryColdOriginalFilesystemPartitionSource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_FILESYSTEM_PARTITION_SOURCE, 'utf8');
}

export function recoveryColdSourceEngineFactsCodecSource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_ENGINE_FACTS_CODEC_SOURCE, 'utf8');
}

export function recoveryColdContextualStatisticSource(): Buffer {
  return Buffer.from(COLD_CONTEXTUAL_STATISTIC_SOURCE, 'utf8');
}
export function recoveryCurrentNativeSourceInspectionSource(): Buffer {
  return Buffer.from(COLD_CURRENT_NATIVE_DATA_SOURCE, 'utf8');
}
/** Source bytes of fixed original predicates, not a source-data capability or a complete scan. */
export function recoveryColdOriginalEffectPredicatesSource(): Buffer {
  return Buffer.from(COLD_ORIGINAL_EFFECT_PREDICATES_SOURCE, 'utf8');
}
export function recoveryColdCompleteEffectScanSource(): Buffer {
  return Buffer.from(COLD_COMPLETE_EFFECT_SCAN_SOURCE, 'utf8');
}

/** One fixed, source-only executable. Source-native parsers remain official guest
 * exports; no R/publisher program or caller-selected entry is assembled. */
export function recoveryColdSourceObserverLibrarySource(): Buffer {
  const fragments = [
    Buffer.from(COLD_COLLECTOR_ENGINE_SOURCE),
    Buffer.from(COLD_COLLECTOR_CONTROL_AND_FRAMES_SOURCE),
    Buffer.from(COLD_COLLECTOR_PROFILE_SOURCE),
    recoveryColdNormalConfigurationProjectionSource(),
    recoveryColdOriginalRuntimeInputSource(),
    recoveryColdNormalEnvironmentProjectionSource(),
    recoveryColdNormalConfigurationGraphSource(),
    recoveryColdNativeConfigurationViewSource(),
    recoveryColdNormalConfigurationChildIOSource(),
    Buffer.from(COLD_NORMAL_CHILD_POSTEXEC_SOURCE),
    Buffer.from(COLD_NORMAL_CHILD_ENTRY_SOURCE),
    Buffer.from(COLD_NORMAL_RESULT_READER_SOURCE),
    recoveryColdEngineEvidenceSource(),
    recoveryColdOriginalSqlCatalogSource(),
    recoveryColdContextualStatisticSource(),
    recoveryColdStreamingRootSource(),
    recoveryColdOriginalSqlRowsSource(),
    Buffer.from(COLD_COLLECTOR_SQL_SEQUENCE_SOURCE),
    recoveryColdOriginalCommitHistorySource(),
    recoveryColdRedisReaderSource(),
    Buffer.from(COLD_COLLECTOR_REDIS_SNAPSHOT_SOURCE),
    recoveryColdOriginalFilesystemChildSource(),
    Buffer.from(COLD_CURRENT_SOURCE_FILES_SOURCE),
    recoveryColdOriginalPostgresStorageSource(),
    recoveryColdOriginalEngineFileClassificationSource(),
    recoveryColdOriginalFilesystemPartitionSource(),
    recoveryColdSourceEngineFactsCodecSource(),
    recoveryColdOriginalEffectPredicatesSource(),
    recoveryColdCompleteEffectScanSource(),
    recoveryCurrentNativeSourceInspectionSource(),
    Buffer.from(COLD_CURRENT_SOURCE_MAIN_SOURCE)
  ];
  const bytes = Buffer.concat(fragments.flatMap((fragment) => [fragment, Buffer.from('\n')]));
  coldShape(bytes.length > 0 && bytes.length <= 1048576);
  return bytes;
}

export function recoveryColdSourceObserverProgram(): Buffer {
  const bytes = Buffer.concat([
    recoveryColdSourceObserverLibrarySource(),
    Buffer.from(String.raw`
const originalEntry=(process.argv.length>=3&&process.argv[2]==='--original-normal-configuration')?runOriginalNormalConfigurationChild():runOriginalCurrentSourceCollector();
lifetime.main=originalEntry;lifetime.attempts.push(originalEntry);void originalEntry.then(()=>{},error=>holdOriginalCollector(error));
`)
  ]);
  coldShape(bytes.length > 0 && bytes.length <= 1048576);
  return bytes;
}

const currentSemanticSourceBrand: unique symbol = Symbol('same-original-current-semantic-source');
export interface RecoveryCurrentSemanticSource {
  readonly [currentSemanticSourceBrand]: true;
  readonly file: FileHandle;
  readonly binding: RecoveryBoundFile;
  readonly source: ColdCurrentNativeCaptureSource &
    Readonly<{
      computerRevision: number;
      registrationId: string;
      registrationRowSha256: string;
      data: ColdCurrentNativeCaptureSource['data'] & Readonly<{ preservedRootSha256: string }>;
    }>;
  readonly streamSha256: string;
  readonly nativeBindingSha256: string;
  readonly physicalManifestSha256: string;
  readonly roots: Readonly<{
    sqlSha256: string;
    filesystemSha256: string;
    effectsSha256: string;
    historySha256: string;
  }>;
}
interface CurrentSemanticOriginal {
  readonly loan: RecoveryOriginalCurrentSourceQ;
  readonly directory: RecoveryHeldDirectory;
  readonly session: import('../hyperv/HyperVRecoveryPhysicalRestore.js').HyperVColdOriginalCollectorSession;
  opening?: Promise<FileHandle>;
  writer?: FileHandle;
  reader?: FileHandle;
  binding?: RecoveryBoundFile;
  writerClosed: boolean;
  readerClosed: boolean;
  closedNative: boolean;
  first?: { actual: unknown };
  keeper: ReturnType<typeof setInterval>;
  result?: RecoveryCurrentSemanticSource;
}
const originalCurrentSemanticSources = new WeakMap<RecoveryCurrentSemanticSource, CurrentSemanticOriginal>();
const retainedCurrentSemanticSources = new Set<CurrentSemanticOriginal>();
/** Pure complete wire decoder only; it creates no source/Q/retirement authority. */
export function parseCurrentSourceSemanticRecords(
  raw: Buffer
): Readonly<{ records: readonly unknown[]; streamSha256: string }> {
  coldShape(
    Buffer.isBuffer(raw) &&
      raw.length > 8 &&
      raw.length <= 16777216 &&
      raw.subarray(0, 8).equals(Buffer.from('GCOBS002'))
  );
  const hash = createHash('sha256').update(raw.subarray(0, 8)),
    records: unknown[] = [],
    maxima = [1048576, 2097152, 1048576, 10485760, 1048576],
    kinds = ['engine', 'catalog', 'indices', 'slots', 'effects'],
    names = [
      'actual-original-collector',
      'sourceProjection.catalog',
      'sourceProjection.indices',
      'sourceProjection.slots',
      'sourceProjection.effects'
    ];
  let at = 8,
    total = 0,
    current: { bytes: number; hash: ReturnType<typeof createHash>; parts: Buffer[] } | undefined,
    final: string | undefined;
  const json = (bytes: Buffer): unknown => {
    const value: unknown = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
    const sorted = (item: unknown): unknown => {
      if (Array.isArray(item)) return item.map(sorted);
      if (item === null || typeof item !== 'object') return item;
      return Object.fromEntries(
        Object.keys(item)
          .sort(compareOrdinalStrings)
          .map((key) => [key, sorted(Reflect.get(item, key))])
      );
    };
    coldShape(Buffer.from(JSON.stringify(sorted(value))).equals(bytes));
    return value;
  };
  while (at < raw.length) {
    coldShape(raw.length - at >= 5 && !final);
    const length = raw.readUInt32BE(at);
    coldShape(length > 0 && length <= 1048576 && at + 4 + length <= raw.length);
    const frame = raw.subarray(at, at + 4 + length),
      tag = frame[4],
      payload = frame.subarray(5);
    at += frame.length;
    if (tag === 1) {
      coldShape(!current && records.length < 5 && payload.length <= 1024);
      const row = deploymentRecord(json(payload), ['version', 'ordinal', 'kind', 'identity']);
      coldShape(
        row.version === 2 &&
          row.ordinal === records.length + 1 &&
          row.kind === kinds[records.length] &&
          row.identity === names[records.length]
      );
      current = { bytes: 0, hash: createHash('sha256'), parts: [] };
    } else if (tag === 2) {
      coldShape(
        current && payload.length >= 5 && payload.length <= 65540 && payload.readUInt32BE() === records.length + 1
      );
      const bytes = payload.subarray(4);
      current.bytes += bytes.length;
      coldShape(current.bytes <= maxima[records.length]);
      current.hash.update(bytes);
      current.parts.push(bytes);
      total += bytes.length;
    } else if (tag === 3) {
      coldShape(current && payload.length <= 256);
      const row = deploymentRecord(json(payload), ['version', 'ordinal', 'bytes', 'sha256']);
      coldShape(
        row.version === 2 &&
          row.ordinal === records.length + 1 &&
          row.bytes === String(current.bytes) &&
          row.sha256 === current.hash.digest('hex')
      );
      records.push(json(Buffer.concat(current.parts, current.bytes)));
      current = undefined;
    } else {
      coldShape(tag === 4 && !current && records.length === 5 && payload.length <= 256);
      const row = deploymentRecord(json(payload), ['version', 'records', 'totalBytes', 'sha256']);
      const actual = hash.digest('hex');
      coldShape(
        row.version === 2 &&
          row.records === 5 &&
          row.totalBytes === String(total) &&
          row.sha256 === actual &&
          at === raw.length
      );
      final = actual;
    }
    if (tag !== 4) hash.update(frame);
  }
  coldShape(final && records.length === 5 && !current);
  return Object.freeze({ records: Object.freeze(records), streamSha256: final });
}

/** One actual source-Q collection nested in SAME FIRST/physical/Blob callbacks.
 * Callback is unavailable until original native/collector/streams close positively. */
export async function withOriginalCurrentSourceInspection<T>(
  loan: RecoveryOriginalCurrentSourceQ,
  use: (source: RecoveryCurrentSemanticSource) => Promise<T>
): Promise<T> {
  const host = await import('../deployment/RecoveryDeploymentHost.js');
  await host.assertOriginalCurrentSourceQ(loan);
  const input = await host.readOriginalCurrentSourceQ(loan),
    selected = input.selection,
    program = recoveryColdSourceObserverProgram(),
    sha256 = createHash('sha256').update(program).digest('hex');
  coldShape(sha256 === selected.enrollment.trustedObserver.collectorSha256);
  const { HyperVColdOriginalCollectorSession, assertOriginalCurrentQSessionClosed } =
    await import('../hyperv/HyperVRecoveryPhysicalRestore.js');
  const session = await HyperVColdOriginalCollectorSession.openOriginal(loan),
    owner: CurrentSemanticOriginal = {
      loan,
      directory: input.receipts,
      session,
      writerClosed: false,
      readerClosed: false,
      closedNative: false,
      keeper: undefined!
    };
  owner.keeper = setInterval(() => owner.session, 250);
  retainedCurrentSemanticSources.add(owner);
  try {
    await assertRecoveryDirectory(owner.directory);
    const path = '/proc/self/fd/' + owner.directory.file.fd + '/current-source-observation.wire';
    owner.opening = open(path, constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    owner.writer = await owner.opening;
    await privateFile(owner.writer);
    const before = await owner.writer.stat({ bigint: true });
    let bytes = 0;
    const parsed = await session.withOriginalCollectorFrames(
      {
        program,
        sha256,
        toolProfileSha256: selected.enrollment.trustedObserver.runtime.toolProfileSha256,
        schemaProfileSha256: selected.enrollment.trustedObserver.runtime.schemaProfileSha256
      },
      async (frames) => {
        for await (const chunk of frames) {
          bytes += chunk.length;
          coldShape(bytes <= 16777216);
          await writeAll(owner.writer!, chunk);
        }
        await owner.writer!.sync();
        await owner.directory.file.sync();
        owner.reader = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        owner.binding = await bindPrivateFile(owner.reader);
        coldShape(
          owner.binding.bytes === bytes &&
            owner.binding.stat.dev === before.dev &&
            owner.binding.stat.ino === before.ino
        );
        const raw = await readAt(owner.reader, bytes, 0);
        coldShape((await owner.reader.read(Buffer.alloc(1), 0, 1, bytes)).bytesRead === 0);
        const parsed = parseCurrentSourceSemanticRecords(raw);
        await assertBoundPrivateFile(owner.reader, owner.binding);
        return parsed;
      }
    );
    const nativeBindingSha256 = session.actualNative.nativeBindingSha256;
    await session.closeOriginalObservations();
    assertOriginalCurrentQSessionClosed(session, loan);
    owner.closedNative = true;
    await host.assertOriginalCurrentSourceQ(loan);
    await owner.writer.close();
    owner.writerClosed = true;
    coldShape(owner.reader && owner.binding);
    await assertBoundPrivateFile(owner.reader, owner.binding);
    const engine = deploymentRecord(parsed.records[0], [
        'version',
        'profile',
        'purpose',
        'sourceImagesSha256',
        'sourceCutSha256',
        'actualNativeBirthBindingSha256',
        'sourceContract',
        'toolProfileSha256',
        'schemaProfileSha256',
        'layoutProfileSha256',
        'actualToolProfile',
        'postgres',
        'applicationKeys'
      ]),
      catalog = deploymentRecord(parsed.records[1], [
        'schemaSha256',
        'relations',
        'objects',
        'immutableRelations',
        'immutableFileTrees',
        'originalFileTrees',
        'filesystemPartitionPolicy',
        'engineFacts',
        'currentNativeSource',
        'sequences',
        'migrationLedger',
        'effectInventory',
        'sourceKeyInventory',
        'sourceKeyInventorySha256'
      ]),
      payload = deploymentRecord(parsed.records[3], [
        'version',
        'profile',
        'sourceContract',
        'source',
        'slots',
        'blobRows',
        'native',
        'sql',
        'fullScanRoots'
      ]),
      source = deploymentRecord(payload.source, [
        'assignment',
        'bootId',
        'publicKeySha256',
        'credentialEpoch',
        'policy',
        'identityStateSha256',
        'assignmentStateSha256',
        'configurationSha256',
        'software',
        'native',
        'data',
        'computerRevision',
        'registrationId',
        'registrationRowSha256'
      ]);
    coldShape(
      engine.version === 3 &&
        engine.profile === 'gaia-current-composite-source-engine-v1' &&
        engine.purpose === 'source-Q' &&
        payload.version === 1 &&
        payload.profile === 'gaia-current-composite-source-semantic-data-v1'
    );
    const data = deploymentRecord(source.data, ['filesystemUuid', 'mountpoint', 'preservedRootSha256']),
      { computerRevision, registrationId, registrationRowSha256, data: ignoredData, ...captureFields } = source,
      capture = ColdCurrentNativeCaptureSourceSchema.parse({
        ...captureFields,
        data: { filesystemUuid: data.filesystemUuid, mountpoint: data.mountpoint }
      });
    void ignoredData;

    coldShape(
      recoveryDeploymentDigest(capture) === recoveryDeploymentDigest(selected.instruction.execution.source) &&
        recoveryDeploymentDigest(catalog.currentNativeSource) === recoveryDeploymentDigest(source)
    );
    const contract = deploymentRecord(engine.sourceContract, [
      'version',
      'profile',
      'sourceCutSha256',
      'physicalManifestSha256',
      'sourceIdentitySha256',
      'source'
    ]);
    coldShape(
      contract.version === 1 &&
        contract.profile === 'gaia-current-physical-source-contract-v1' &&
        contract.sourceCutSha256 === input.manifest.backend.sourceCutSha256 &&
        contract.physicalManifestSha256 === recoveryDeploymentDigest(input.manifest) &&
        contract.sourceIdentitySha256 === recoveryDeploymentDigest(capture) &&
        recoveryDeploymentDigest(payload.sourceContract) === recoveryDeploymentDigest(contract) &&
        engine.actualNativeBirthBindingSha256 === nativeBindingSha256
    );
    coldShape(
      typeof source.computerRevision === 'number' &&
        Number.isSafeInteger(source.computerRevision) &&
        source.computerRevision > 0 &&
        source.registrationId === capture.policy.id
    );
    deploymentDigest(source.registrationRowSha256);
    deploymentDigest(data.preservedRootSha256);
    const result: RecoveryCurrentSemanticSource = Object.freeze({
      [currentSemanticSourceBrand]: true as const,
      file: owner.reader,
      binding: owner.binding,
      source: Object.freeze({
        ...capture,
        computerRevision: computerRevision as number,
        registrationId: deploymentUuid(registrationId),
        registrationRowSha256: deploymentDigest(registrationRowSha256),
        data: Object.freeze({ ...capture.data, preservedRootSha256: deploymentDigest(data.preservedRootSha256) })
      }),
      streamSha256: parsed.streamSha256,
      nativeBindingSha256: deploymentDigest(engine.actualNativeBirthBindingSha256),
      physicalManifestSha256: deploymentDigest(contract.physicalManifestSha256),
      roots: Object.freeze({
        sqlSha256: recoveryDeploymentDigest(catalog.immutableRelations),
        filesystemSha256: recoveryDeploymentDigest(catalog.immutableFileTrees),
        effectsSha256: recoveryDeploymentDigest(parsed.records[4]),
        historySha256: recoveryDeploymentDigest(
          deploymentRecord(payload.native, Object.keys(payload.native as object)).namespaces
        )
      })
    });
    owner.result = result;
    originalCurrentSemanticSources.set(result, owner);
    await assertOriginalCurrentSemanticSource(result, loan);
    const value = await use(result);
    await assertOriginalCurrentSemanticSource(result, loan);
    await owner.reader.close();
    owner.readerClosed = true;
    clearInterval(owner.keeper);
    retainedCurrentSemanticSources.delete(owner);
    return value;
  } catch (error) {
    owner.first ??= { actual: error };
    return new Promise<never>(() => {});
  }
}

export async function assertOriginalCurrentSemanticSource(
  source: RecoveryCurrentSemanticSource,
  loan: RecoveryOriginalCurrentSourceQ
): Promise<void> {
  const owner = originalCurrentSemanticSources.get(source);
  requireRecovery(
    owner?.closedNative &&
      owner.result === source &&
      owner.loan === loan &&
      owner.writerClosed &&
      !owner.readerClosed &&
      !owner.first,
    'SAME positively closed original source-Q before result getters'
  );
  const { assertOriginalCurrentSourceQ } = await import('../deployment/RecoveryDeploymentHost.js');
  const { assertOriginalCurrentQSessionClosed } = await import('../hyperv/HyperVRecoveryPhysicalRestore.js');
  assertOriginalCurrentQSessionClosed(owner.session, loan);
  await assertOriginalCurrentSourceQ(loan);
  await assertRecoveryDirectory(owner.directory);
  requireRecovery(owner.reader === source.file && owner.binding === source.binding, 'SAME original semantic DATA FD');
  await assertBoundPrivateFile(source.file, source.binding);
}

/** Complete protected source DATA for the bounded producer. The return value is
 * not a source loan: every caller must retain the SAME original source owner. */
export async function readOriginalCurrentWholeTransformBaseline(
  source: RecoveryCurrentSemanticSource,
  loan: RecoveryOriginalCurrentSourceQ
) {
  await assertOriginalCurrentSemanticSource(source, loan);
  const raw = await readAt(source.file, source.binding.bytes, 0);
  try {
    const decoded = parseCurrentSourceSemanticRecords(raw);
    requireRecovery(decoded.streamSha256 === source.streamSha256, 'SAME original complete source stream');
    const [engine, catalog, indices, payload, effects] = decoded.records;
    await assertOriginalCurrentSemanticSource(source, loan);
    const value = {
      source: source.source,
      streamSha256: source.streamSha256,
      physicalManifestSha256: source.physicalManifestSha256,
      engine,
      catalog,
      indices,
      payload,
      effects
    };
    const freeze = (input: unknown): void => {
      if (input && typeof input === 'object') {
        Object.values(input).forEach(freeze);
        Object.freeze(input);
      }
    };
    freeze(value);
    return value;
  } finally {
    raw.fill(0);
  }
}
