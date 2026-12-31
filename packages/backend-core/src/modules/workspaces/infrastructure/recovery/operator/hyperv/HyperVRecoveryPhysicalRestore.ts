import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import childProcesses, { type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, type FileHandle } from 'node:fs/promises';
import { requireRecovery, type RecoveryRecordReference } from '../catalog/RecoveryCoordinator.js';
import {
  deploymentRecord,
  deploymentText,
  deploymentDigest,
  deploymentUuid,
  recoveryDeploymentDigest
} from '../deployment/RecoveryDeploymentPlan.js';
import {
  assertOriginalCurrentSourceQ,
  readOriginalCurrentSourceQ,
  withOriginalCurrentSourceQCatalog,
  beginOriginalCurrentSourceQEffect,
  completeOriginalCurrentSourceQEffect,
  parseOriginalColdFilesystemNamespace,
  type RecoveryOriginalCurrentSourceQ,
  type RecoveryCurrentSourceQInputs,
  type RecoveryCurrentSourceDiskData
} from '../deployment/RecoveryDeploymentHost.js';
import {
  assertRecoveryDirectory,
  assertBoundPrivateFile,
  bindPrivateFile,
  readAt,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';
import { parseBackendConfigurationObservationRecord } from '../../../../../../config/config.js';
const COMMAND =
  String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -File C:\ProgramData\GAIA\Recovery\Write-HyperVRecoveryImport.ps1 -Cold`;
const COLD_FRAME_LIMIT = 1048576,
  COLD_CONTROL_LIMIT = 131072,
  COLD_CONTROL_TOTAL = 1048576,
  COLD_WIRE_LIMIT = 16777216;
const COLD_NATIVE_METADATA_LIMIT = 4 * 1024 * 1024;
const retainedSourceSessions = new Set<HyperVColdOriginalCollectorSession>();
const sourceMint = Symbol('same-current-source-Q-original');
interface ColdResponse {
  readonly raw: Buffer;
  readonly value: Record<string, unknown>;
}
interface ColdNativeFile {
  readonly volume: string;
  readonly fileId: string;
  readonly created: string;
  readonly relativePath: string;
  readonly sha256: string;
  readonly bytes: number;
}
export interface HyperVColdNativeCopyLeg {
  readonly ordinal: number;
  readonly role: 'observation-working' | 'engine-working' | 'clean-os';
  readonly source: Readonly<{ volume: string; fileId: string; created: string; sha256: string; bytes: number }>;
  readonly copy: Readonly<{ volume: string; fileId: string; created: string; sha256: string; bytes: number }>;
  readonly authenticatedSha256: string;
  readonly authenticatedBytes: number;
  readonly nativeCopyEvidenceSha256: string;
  readonly disk: null | Readonly<{
    sourceIdentifier: string;
    copyIdentifier: string;
    vpdResetEvidenceSha256: string | null;
  }>;
}
export interface HyperVColdSourceNamespaceMapping {
  readonly originalNamespace: string;
  readonly originalPrefix: string;
  readonly rootOrdinal: number;
  readonly relativePrefix: string;
  readonly filesystemUuid: string;
}
export interface HyperVColdActualNative {
  readonly version: 1;
  readonly purpose: 'source-Q';
  readonly hostUuid: string;
  readonly parent: RecoveryCurrentSourceQInputs['selection']['enrollment']['trustedObserver']['originalParent'];
  readonly operationId: string;
  readonly claimSha256: string;
  readonly nativeBindingSha256: string;
  readonly nativePolicySha256: string;
  readonly vmId: string;
  readonly configurationId: string;
  readonly pipeName: string;
  readonly files: readonly ColdNativeFile[];
  readonly importedVmIds: readonly string[];
  readonly copyLegs: readonly HyperVColdNativeCopyLeg[];
  readonly diskAssociations: readonly Readonly<{
    ordinal: number;
    fileId: string;
    diskIdentifier: string;
    controllerNumber: 0;
    controllerLocation: number;
    source: null | Readonly<{
      ordinal: number;
      participant: 'azure-backend' | 'execution';
      sourceIdentitySha256: string;
      sha256: string;
    }>;
  }>[];
  readonly network: null;
  readonly geometry: Readonly<{ version: 2; stagedInputFiles: number; observationDisks: number; engineDisks: number }>;
  readonly sourceNamespaceMappings: readonly Readonly<HyperVColdSourceNamespaceMapping>[];
  readonly sourceDisks: readonly RecoveryCurrentSourceDiskData[];
  readonly sourceDiskObservations: readonly Readonly<{
    ordinal: number;
    format: 'VHD' | 'VHDX';
    vhdType: 'Fixed' | 'Dynamic';
    diskBytes: number;
    diskIdentifier: string;
  }>[];
  readonly physicalManifestSha256: string;
  readonly sourceIdentitySha256: string;
  readonly source: RecoveryCurrentSourceQInputs['selection']['instruction']['execution']['source'];
}
interface Metadata {
  readonly sequence: number;
  readonly phase: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly queue: Buffer[];
  readonly hash: ReturnType<typeof createHash>;
  received: number;
  queued: number;
  complete: boolean;
  consumed: boolean;
  writer?: FileHandle;
  reader?: FileHandle;
  binding?: RecoveryBoundFile;
  writerClosed: boolean;
  readerClosed: boolean;
}
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function coldPacket(tag: number, payload: Buffer): Buffer {
  requireRecovery(
    (tag === 1 || tag === 2 || tag === 3) && payload.length + 1 <= COLD_FRAME_LIMIT,
    'Bounded cold native packet required'
  );
  const prefix = Buffer.alloc(5);
  prefix.writeUInt32BE(payload.length + 1);
  prefix[4] = tag;
  return Buffer.concat([prefix, payload]);
}

function coldCanonical(value: unknown): Buffer {
  const normalize = (item: unknown): unknown => {
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'string') {
      requireRecovery(
        !item.includes('\0') && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(item),
        'Invalid cold metadata string'
      );
      return item;
    }
    if (typeof item === 'number') {
      requireRecovery(Number.isSafeInteger(item) && item >= 0, 'Safe unsigned metadata number required');
      return item;
    }
    if (Array.isArray(item)) return item.map(normalize);
    requireRecovery(
      typeof item === 'object' && item && Object.getPrototypeOf(item) === Object.prototype,
      'Closed plain cold metadata required'
    );
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(item).sort(compareOrdinalStrings)) {
      output[key] = normalize(Reflect.get(item, key));
    }
    return output;
  };
  return Buffer.from(JSON.stringify(normalize(value)), 'utf8');
}

function coldJson(raw: Buffer, keys?: string[]): Record<string, unknown> {
  requireRecovery(raw.length > 0 && raw.length < COLD_CONTROL_LIMIT, 'Bounded cold metadata required');
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  requireRecovery(
    value !== null && typeof value === 'object' && !Array.isArray(value) && coldCanonical(value).equals(raw),
    'Canonical cold metadata required'
  );
  return deploymentRecord(value, keys ?? Object.keys(value));
}

function coldNativeText(value: unknown, maximumBytes: number, empty = false): string {
  requireRecovery(
    typeof value === 'string' &&
      (empty || value.length > 0) &&
      Buffer.byteLength(value, 'utf8') <= maximumBytes &&
      // eslint-disable-next-line no-control-regex -- Reject hostile control characters in native metadata.
      !/[\u0000-\u001f\u007f]/u.test(value),
    'Bounded canonical native text required'
  );
  return value;
}

export class ColdCollectorWire {
  private buffer = Buffer.alloc(0);
  private magic = false;
  private ordinal = 0;
  private total = 0;
  private wire = 0;
  private current?: { bytes: number; maximum: number; hash: ReturnType<typeof createHash> };
  private readonly stream = createHash('sha256');
  private final?: string;

  get complete(): boolean {
    return this.final !== undefined;
  }

  get sha256(): string {
    requireRecovery(this.final, 'Original collector incomplete');
    return this.final;
  }

  push(bytes: Buffer): void {
    requireRecovery(
      Buffer.isBuffer(bytes) && !this.final && bytes.length > 0 && bytes.length <= COLD_FRAME_LIMIT,
      'Unexpected original collector bytes'
    );
    this.wire += bytes.length;
    requireRecovery(this.wire <= COLD_WIRE_LIMIT, 'Original collector total wire limit');
    this.buffer = Buffer.concat([this.buffer, bytes]);
    if (!this.magic) {
      if (this.buffer.length < 8) {
        return;
      }
      const magic = this.buffer.subarray(0, 8);
      requireRecovery(magic.equals(Buffer.from('GCOBS002', 'ascii')), 'Original collector magic differs');
      this.stream.update(magic);
      this.buffer = this.buffer.subarray(8);
      this.magic = true;
    }
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32BE(0);
      requireRecovery(length > 0 && length <= COLD_FRAME_LIMIT, 'Original collector frame bound');
      if (this.buffer.length < length + 4) return;
      const framed = this.buffer.subarray(0, length + 4),
        tag = framed[4],
        payload = framed.subarray(5);
      this.buffer = this.buffer.subarray(length + 4);
      if (tag === 1) {
        requireRecovery(!this.current && this.ordinal < 5, 'Unexpected original START');
        const row = coldJson(payload, ['version', 'ordinal', 'kind', 'identity']);
        const kinds = ['engine', 'catalog', 'indices', 'slots', 'effects'],
          identities = [
            'actual-original-collector',
            'sourceProjection.catalog',
            'sourceProjection.indices',
            'sourceProjection.slots',
            'sourceProjection.effects'
          ];
        requireRecovery(
          row.version === 2 &&
            row.ordinal === this.ordinal + 1 &&
            row.kind === kinds[this.ordinal] &&
            row.identity === identities[this.ordinal],
          'Original collector membership differs'
        );
        const maxima = [1048576, 2097152, 1048576, 10485760, 1048576];
        this.current = { bytes: 0, maximum: maxima[this.ordinal], hash: createHash('sha256') };
        this.ordinal++;
      } else if (tag === 2) {
        requireRecovery(
          this.current && payload.length >= 5 && payload.length <= 65540 && payload.readUInt32BE(0) === this.ordinal,
          'Unexpected original DATA'
        );
        this.current.bytes += payload.length - 4;
        requireRecovery(this.current.bytes <= this.current.maximum, 'Original logical record bound');
        this.current.hash.update(payload.subarray(4));
        this.total += payload.length - 4;
      } else if (tag === 3) {
        requireRecovery(this.current, 'Unexpected original END');
        const row = coldJson(payload, ['version', 'ordinal', 'bytes', 'sha256']);
        requireRecovery(
          row.version === 2 &&
            row.ordinal === this.ordinal &&
            row.bytes === String(this.current.bytes) &&
            row.sha256 === this.current.hash.digest('hex'),
          'Original collector record count/hash differs'
        );
        this.current = undefined;
      } else if (tag === 4) {
        requireRecovery(!this.current && this.ordinal === 5, 'Incomplete original collection');
        const row = coldJson(payload, ['version', 'records', 'totalBytes', 'sha256']);
        const actual = this.stream.digest('hex');
        requireRecovery(
          row.version === 2 &&
            row.records === 5 &&
            row.totalBytes === String(this.total) &&
            row.sha256 === actual &&
            this.buffer.length === 0,
          'Original collector final stream count/hash differs'
        );
        this.final = actual;
      } else requireRecovery(false, 'Unknown original collector tag');
      if (tag !== 4) this.stream.update(framed);
      if (this.final) break;
    }
  }
}

export interface RecoveryColdNativeExecutionPhaseObservation {
  readonly version: 1;
  readonly profile: 'gaia-original-cold-native-execution-phase-v1';
  readonly phase: 'configuration-replay';
  readonly operationId: string;
  readonly sourceCutSha256: string;
  readonly sourceImagesSha256: string;
  readonly actualNativeBirthBindingSha256: string;
  readonly bootId: string;
  readonly invocationId: string;
  readonly controlGroup: string;
  readonly systemdExecTask: Readonly<{ pid: number; startTimeTicks: string }>;
  readonly child: Readonly<{ pid: number; ppid: number; startTimeTicks: string; mountNamespaceId: string }>;
  readonly stdout: Readonly<{ kind: 'pipe'; dev: string; ino: string }>;
  readonly stderr: Readonly<{ kind: 'pipe'; dev: string; ino: string }>;
  readonly journal: null;
}

export function parseColdNativeConfigurationPhaseObservation(
  input: unknown
): RecoveryColdNativeExecutionPhaseObservation {
  const row = deploymentRecord(input, [
    'version',
    'profile',
    'phase',
    'operationId',
    'sourceCutSha256',
    'sourceImagesSha256',
    'actualNativeBirthBindingSha256',
    'bootId',
    'invocationId',
    'controlGroup',
    'systemdExecTask',
    'child',
    'stdout',
    'stderr',
    'journal'
  ]);
  requireRecovery(
    row.version === 1 &&
      row.profile === 'gaia-original-cold-native-execution-phase-v1' &&
      row.phase === 'configuration-replay' &&
      row.journal === null,
    'Closed original configuration phase required'
  );
  const task = (input: unknown): Readonly<{ pid: number; startTimeTicks: string }> => {
    const value = deploymentRecord(input, ['pid', 'startTimeTicks']),
      ticks = deploymentText(value.startTimeTicks);
    requireRecovery(
      typeof value.pid === 'number' &&
        Number.isSafeInteger(value.pid) &&
        value.pid > 0 &&
        value.pid <= 2147483647 &&
        /^[1-9]\d{0,29}$/.test(ticks),
      'Actual original task identity required'
    );
    return Object.freeze({ pid: value.pid, startTimeTicks: ticks });
  };
  const systemdExecTask = task(row.systemdExecTask),
    childRow = deploymentRecord(row.child, ['pid', 'ppid', 'startTimeTicks', 'mountNamespaceId']),
    childTask = task({ pid: childRow.pid, startTimeTicks: childRow.startTimeTicks }),
    mountNamespaceId = deploymentText(childRow.mountNamespaceId),
    invocationId = deploymentText(row.invocationId),
    controlGroup = deploymentText(row.controlGroup);
  requireRecovery(
    childRow.ppid === systemdExecTask.pid &&
      childTask.pid !== systemdExecTask.pid &&
      /^mnt:\[[1-9]\d{0,29}\]$/.test(mountNamespaceId) &&
      /^[0-9a-f]{32}$/.test(invocationId) &&
      controlGroup === '/system.slice/gaia-cold-recovery-bootstrap.service',
    'Indirect config child must retain actual direct-systemd task and namespace'
  );
  const pipe = (input: unknown): Readonly<{ kind: 'pipe'; dev: string; ino: string }> => {
    const value = deploymentRecord(input, ['kind', 'dev', 'ino']),
      dev = deploymentText(value.dev),
      ino = deploymentText(value.ino);
    requireRecovery(
      value.kind === 'pipe' && /^(0|[1-9]\d{0,29})$/.test(dev) && /^(0|[1-9]\d{0,29})$/.test(ino),
      'SAME actual config pipe endpoints required'
    );
    return Object.freeze({ kind: 'pipe', dev, ino });
  };

  return Object.freeze({
    version: 1,
    profile: 'gaia-original-cold-native-execution-phase-v1',
    phase: 'configuration-replay',
    operationId: deploymentUuid(row.operationId),
    sourceCutSha256: deploymentDigest(row.sourceCutSha256),
    sourceImagesSha256: deploymentDigest(row.sourceImagesSha256),
    actualNativeBirthBindingSha256: deploymentDigest(row.actualNativeBirthBindingSha256),
    bootId: deploymentUuid(row.bootId),
    invocationId,
    controlGroup,
    systemdExecTask,
    child: Object.freeze({ ...childTask, ppid: systemdExecTask.pid, mountNamespaceId }),
    stdout: pipe(row.stdout),
    stderr: pipe(row.stderr),
    journal: null
  });
}

function parseColdNativeFile(value: unknown): ColdNativeFile {
  const row = deploymentRecord(value, ['volume', 'fileId', 'created', 'relativePath', 'sha256', 'bytes']);
  requireRecovery(
    /^[a-f0-9]{8}$/.test(deploymentText(row.volume)) &&
      /^[a-f0-9]{16}$/.test(deploymentText(row.fileId)) &&
      /^[a-f0-9]{16}$/.test(deploymentText(row.created)),
    'Actual native volume/file/FILETIME required'
  );
  const relativePath = coldNativeText(row.relativePath, 1024),
    parts = relativePath.split('/');
  requireRecovery(
    Buffer.byteLength(relativePath, 'utf8') <= 1024 &&
      parts.length <= 32 &&
      !relativePath.includes('\\') &&
      !relativePath.includes(':') &&
      parts.every(
        (part) =>
          part.length > 0 &&
          part.length <= 255 &&
          part !== '.' &&
          part !== '..' &&
          // eslint-disable-next-line no-control-regex -- Reject hostile control characters in Win32 path components.
          !/[<>"|?*\u0000-\u001f\u007f]/u.test(part) &&
          !/[. ]$/u.test(part) &&
          !/^(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(part)
      ),
    'Bounded canonical Win32 relative born path required'
  );
  requireRecovery(
    typeof row.bytes === 'number' && Number.isSafeInteger(row.bytes) && row.bytes > 0 && row.bytes <= 2 ** 40,
    'Actual born file length required'
  );

  return Object.freeze({
    volume: String(row.volume),
    fileId: String(row.fileId),
    created: String(row.created),
    relativePath,
    sha256: deploymentDigest(row.sha256),
    bytes: row.bytes
  });
}

function parseColdSourceNamespaceMappings(value: unknown): readonly Readonly<HyperVColdSourceNamespaceMapping>[] {
  requireRecovery(
    Array.isArray(value) && value.length > 0 && value.length <= 128 && coldCanonical(value).length <= 262144,
    'Complete bounded independently enrolled source namespace mappings required'
  );
  let namespace: string | undefined, previous: Buffer | undefined;
  const filesystems = new Map<number, string>();
  const path = (input: unknown, absolute: boolean) => {
    const text = coldNativeText(input, 4096, !absolute);
    requireRecovery(!text.includes('\\'), 'Bounded original Linux namespace path required');
    if (absolute) {
      requireRecovery(text.startsWith('/'), 'Original H namespace prefix must be absolute');
      if (text === '/') return text;
    } else if (text === '') return text;
    requireRecovery(
      (absolute ? text.slice(1) : text).split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
        (absolute || !text.startsWith('/')),
      'Original H namespace alias/traversal refused'
    );
    return text;
  };
  const result = value.map((input) => {
    const row = deploymentRecord(input, [
      'originalNamespace',
      'originalPrefix',
      'rootOrdinal',
      'relativePrefix',
      'filesystemUuid'
    ]);
    const originalNamespace = deploymentText(row.originalNamespace);
    requireRecovery(
      /^mnt:\[[1-9]\d{0,29}\]$/.test(originalNamespace) && (namespace === undefined || namespace === originalNamespace),
      'SAME original H mount namespace required'
    );
    namespace = originalNamespace;
    requireRecovery(
      typeof row.rootOrdinal === 'number' &&
        Number.isSafeInteger(row.rootOrdinal) &&
        row.rootOrdinal >= 0 &&
        row.rootOrdinal < 16,
      'Exact enrolled original filesystem-root ordinal required'
    );
    const originalPrefix = path(row.originalPrefix, true),
      relativePrefix = path(row.relativePrefix, false),
      filesystemUuid = deploymentUuid(row.filesystemUuid);
    const bytes = Buffer.from(originalPrefix, 'utf8');
    requireRecovery(
      !previous || Buffer.compare(previous, bytes) < 0,
      'Complete unique bytewise original path mapping required'
    );
    previous = bytes;
    requireRecovery(
      !filesystems.has(row.rootOrdinal) || filesystems.get(row.rootOrdinal) === filesystemUuid,
      'Original root ordinal cannot change its approved filesystem UUID'
    );
    filesystems.set(row.rootOrdinal, filesystemUuid);
    return Object.freeze({
      originalNamespace,
      originalPrefix,
      rootOrdinal: row.rootOrdinal,
      relativePrefix,
      filesystemUuid
    });
  });

  return Object.freeze(result);
}

function parseColdCopyLeg(value: unknown): HyperVColdNativeCopyLeg {
  const row = deploymentRecord(value, [
    'ordinal',
    'role',
    'source',
    'copy',
    'authenticatedSha256',
    'authenticatedBytes',
    'nativeCopyEvidenceSha256',
    'disk'
  ]);
  requireRecovery(
    typeof row.ordinal === 'number' && Number.isSafeInteger(row.ordinal) && row.ordinal >= 0 && row.ordinal <= 255,
    'Actual copy ordinal required'
  );
  const role = deploymentText(row.role);
  requireRecovery(
    role === 'observation-working' || role === 'engine-working' || role === 'clean-os',
    'Closed actual copy purpose required'
  );
  const tuple = (value: unknown) => {
    const item = deploymentRecord(value, ['volume', 'fileId', 'created', 'sha256', 'bytes']);
    requireRecovery(
      /^[a-f0-9]{8}$/.test(deploymentText(item.volume)) &&
        /^[a-f0-9]{16}$/.test(deploymentText(item.fileId)) &&
        /^[a-f0-9]{16}$/.test(deploymentText(item.created)) &&
        typeof item.bytes === 'number' &&
        Number.isSafeInteger(item.bytes) &&
        item.bytes > 0 &&
        item.bytes <= 2 ** 40,
      'Actual copy file tuple required'
    );
    return Object.freeze({
      volume: String(item.volume),
      fileId: String(item.fileId),
      created: String(item.created),
      sha256: deploymentDigest(item.sha256),
      bytes: item.bytes
    });
  };
  const source = tuple(row.source),
    copy = tuple(row.copy),
    authenticatedSha256 = deploymentDigest(row.authenticatedSha256);
  requireRecovery(
    !(source.volume === copy.volume && source.fileId === copy.fileId) &&
      row.authenticatedBytes === source.bytes &&
      authenticatedSha256 === source.sha256,
    'Copy must authenticate exact distinct original bytes before permitted VPD mutation'
  );
  let disk: HyperVColdNativeCopyLeg['disk'] = null;
  if (row.disk !== null) {
    const observed = deploymentRecord(row.disk, ['sourceIdentifier', 'copyIdentifier', 'vpdResetEvidenceSha256']);
    const sourceIdentifier = deploymentUuid(observed.sourceIdentifier),
      copyIdentifier = deploymentUuid(observed.copyIdentifier);
    const vpdResetEvidenceSha256 =
      observed.vpdResetEvidenceSha256 === null ? null : deploymentDigest(observed.vpdResetEvidenceSha256);
    if (vpdResetEvidenceSha256 !== null)
      requireRecovery(sourceIdentifier !== copyIdentifier, 'Actual VPD reset cannot retain its source identifier');
    if (role === 'observation-working' || role === 'engine-working' || role === 'clean-os')
      requireRecovery(
        vpdResetEvidenceSha256 !== null && sourceIdentifier !== copyIdentifier,
        'New working/recipient disk needs actual approved VPD reset evidence'
      );
    disk = Object.freeze({ sourceIdentifier, copyIdentifier, vpdResetEvidenceSha256 });
  } else requireRecovery(copy.sha256 === source.sha256, 'Nondisk native copy changed original bytes');

  return Object.freeze({
    ordinal: row.ordinal,
    role,
    source,
    copy,
    authenticatedSha256,
    authenticatedBytes: source.bytes,
    nativeCopyEvidenceSha256: deploymentDigest(row.nativeCopyEvidenceSha256),
    disk
  });
}

/** Closed DATA over the actual native response, never a constructor/custody substitute. */
export function parseCurrentSourceNative(
  value: unknown,
  input: RecoveryCurrentSourceQInputs,
  claim: Readonly<RecoveryRecordReference>
): HyperVColdActualNative {
  const row = deploymentRecord(value, [
    'version',
    'purpose',
    'hostUuid',
    'parent',
    'operationId',
    'claimSha256',
    'nativePolicySha256',
    'vmId',
    'configurationId',
    'pipeName',
    'files',
    'importedVmIds',
    'copyLegs',
    'diskAssociations',
    'network',
    'geometry',
    'sourceNamespaceMappings',
    'sourceDisks',
    'sourceDiskObservations',
    'physicalManifestSha256',
    'sourceIdentitySha256',
    'source',
    'nativeBindingSha256'
  ]);
  const selected = input.selection,
    q = selected.instruction.inspection!,
    expected = input.disks.map(
      ({ ordinal, participant, sourceIdentitySha256, format, vhdType, diskBytes, bytes, sha256 }) => ({
        ordinal,
        participant,
        sourceIdentitySha256,
        format,
        vhdType,
        diskBytes,
        bytes,
        sha256
      })
    );
  requireRecovery(
    row.version === 1 &&
      row.purpose === 'source-Q' &&
      row.hostUuid === q.host.hostUuid &&
      row.operationId === selected.instruction.operationId &&
      row.claimSha256 === claim.sha256 &&
      row.nativePolicySha256 === q.host.nativePolicySha256 &&
      row.network === null &&
      coldCanonical(row.parent).equals(coldCanonical(selected.enrollment.trustedObserver.originalParent)) &&
      coldCanonical(row.sourceDisks).equals(coldCanonical(expected)) &&
      coldCanonical(row.source).equals(coldCanonical(selected.instruction.execution.source)) &&
      row.sourceIdentitySha256 === recoveryDeploymentDigest(selected.instruction.execution.source) &&
      row.physicalManifestSha256 === recoveryDeploymentDigest(input.manifest),
    'SAME complete physical source/native parent/claim required'
  );
  const vmId = deploymentUuid(row.vmId),
    configurationId = deploymentText(row.configurationId),
    pipeName = deploymentText(row.pipeName);
  requireRecovery(
    pipeName === String.raw`\\.\pipe\gaia-cold-` + selected.instruction.operationId + '-Q',
    'Exact original Q COM pipe required'
  );
  const g = deploymentRecord(row.geometry, ['version', 'stagedInputFiles', 'observationDisks', 'engineDisks']),
    backend = input.disks.filter((d) => d.participant === 'azure-backend');
  requireRecovery(
    g.version === 2 &&
      g.stagedInputFiles === expected.length &&
      g.observationDisks === expected.length &&
      g.engineDisks === backend.length &&
      backend.length >= 1 &&
      backend.length <= 2,
    'Complete direct-source Q geometry required'
  );
  const geometry = Object.freeze({
    version: 2 as const,
    stagedInputFiles: expected.length,
    observationDisks: expected.length,
    engineDisks: backend.length
  });
  requireRecovery(
    Array.isArray(row.files) &&
      row.files.length === 2 * expected.length + backend.length + 1 &&
      Array.isArray(row.copyLegs) &&
      row.copyLegs.length === expected.length + backend.length + 1 &&
      Array.isArray(row.importedVmIds) &&
      row.importedVmIds.length === 0,
    'Complete source-Q files/copy lineage; no recipient imports'
  );
  const files = row.files.map(parseColdNativeFile),
    copyLegs = row.copyLegs.map(parseColdCopyLeg),
    parent = selected.enrollment.trustedObserver.originalParent;
  requireRecovery(
    new Set(files.map((file) => file.volume + ':' + file.fileId)).size === files.length &&
      files.every((file) => file.volume === parent.volume && file.fileId !== parent.fileId),
    'Born native file alias/foreign parent refused'
  );
  for (const disk of expected) {
    const name = 'inputs/input-' + String(disk.ordinal).padStart(5, '0') + (disk.format === 'VHDX' ? '.vhdx' : '.vhd');
    requireRecovery(
      files.filter((file) => file.relativePath === name && file.sha256 === disk.sha256 && file.bytes === disk.bytes)
        .length === 1,
      'SAME staged source disk file required'
    );
  }
  for (const [role, count] of [
    ['clean-os', 1],
    ['observation-working', expected.length],
    ['engine-working', backend.length]
  ] as const)
    requireRecovery(
      copyLegs.filter((leg) => leg.role === role).length === count,
      'Complete working copy roles required'
    );
  requireRecovery(
    new Set(copyLegs.map((leg) => leg.copy.volume + ':' + leg.copy.fileId)).size === copyLegs.length &&
      copyLegs.every((leg) =>
        files.some(
          (file) =>
            file.volume === leg.copy.volume &&
            file.fileId === leg.copy.fileId &&
            file.created === leg.copy.created &&
            file.bytes === leg.copy.bytes &&
            file.sha256 === leg.copy.sha256
        )
      ),
    'Every actual distinct working copy must retain its birth file'
  );
  const sourceDiskObservations = (() => {
    requireRecovery(
      Array.isArray(row.sourceDiskObservations) && row.sourceDiskObservations.length === expected.length,
      'Every original source disk observed'
    );
    return row.sourceDiskObservations.map((raw, index) => {
      const d = deploymentRecord(raw, ['ordinal', 'format', 'vhdType', 'diskBytes', 'diskIdentifier']),
        e = expected[index];
      requireRecovery(
        d.ordinal === index &&
          d.format === e.format &&
          (d.vhdType === 'Fixed' || d.vhdType === 'Dynamic') &&
          typeof d.diskBytes === 'number' &&
          Number.isSafeInteger(d.diskBytes) &&
          d.diskBytes >= 512 &&
          d.diskBytes <= 2 ** 40 &&
          d.diskBytes % 512 === 0 &&
          (e.vhdType === null || d.vhdType === e.vhdType) &&
          (e.diskBytes === null || d.diskBytes === e.diskBytes),
        'Actual original VHD geometry differs'
      );
      return Object.freeze({
        ordinal: index,
        format: e.format,
        vhdType: d.vhdType,
        diskBytes: d.diskBytes,
        diskIdentifier: deploymentUuid(d.diskIdentifier)
      });
    });
  })();
  const attachmentCount = expected.length + backend.length + 1;
  requireRecovery(
    Array.isArray(row.diskAssociations) && row.diskAssociations.length === attachmentCount,
    'Complete one-controller attachment census required'
  );
  const seenSource = new Map<number, Set<string>>();
  const diskAssociations = row.diskAssociations.map((raw, index) => {
    const d = deploymentRecord(raw, [
      'ordinal',
      'fileId',
      'diskIdentifier',
      'controllerNumber',
      'controllerLocation',
      'source'
    ]);
    requireRecovery(
      d.ordinal === index && d.controllerNumber === 0 && d.controllerLocation === index,
      'Exact sole SCSI attachment position required'
    );
    const fileId = deploymentText(d.fileId),
      diskIdentifier = deploymentUuid(d.diskIdentifier),
      legs = copyLegs.filter((leg) => leg.copy.fileId === fileId && leg.disk?.copyIdentifier === diskIdentifier);
    requireRecovery(legs.length === 1, 'Every attachment retains actual immutable source/VPD lineage');
    const leg = legs[0];
    let source: HyperVColdActualNative['diskAssociations'][number]['source'] = null;
    if (index === 0) {
      requireRecovery(
        leg.role === 'clean-os' &&
          d.source === null &&
          leg.source.sha256 === selected.enrollment.trustedObserver.runtime.image.sha256,
        'Exact independently qualified clean OS required'
      );
    } else {
      const s = deploymentRecord(d.source, ['ordinal', 'participant', 'sourceIdentitySha256', 'sha256']);
      requireRecovery(
        typeof s.ordinal === 'number' &&
          Number.isSafeInteger(s.ordinal) &&
          s.ordinal >= 0 &&
          s.ordinal < expected.length,
        'Exact original disk ordinal'
      );
      const e = expected[s.ordinal],
        staged = files.find(
          (file) =>
            file.relativePath ===
            'inputs/input-' + String(e.ordinal).padStart(5, '0') + (e.format === 'VHDX' ? '.vhdx' : '.vhd')
        )!;
      requireRecovery(
        s.participant === e.participant &&
          s.sourceIdentitySha256 === e.sourceIdentitySha256 &&
          s.sha256 === e.sha256 &&
          leg.source.volume === staged.volume &&
          leg.source.fileId === staged.fileId &&
          leg.source.created === staged.created &&
          leg.authenticatedSha256 === e.sha256 &&
          leg.authenticatedBytes === e.bytes &&
          leg.disk?.sourceIdentifier === sourceDiskObservations[e.ordinal].diskIdentifier &&
          (leg.role === 'observation-working' || (leg.role === 'engine-working' && e.participant === 'azure-backend')),
        'Exact original participant/disk copy join required'
      );
      const roles = seenSource.get(e.ordinal) ?? new Set<string>();
      requireRecovery(!roles.has(leg.role), 'Duplicate original disk copy role');
      roles.add(leg.role);
      seenSource.set(e.ordinal, roles);
      source = Object.freeze({
        ordinal: e.ordinal,
        participant: e.participant,
        sourceIdentitySha256: e.sourceIdentitySha256,
        sha256: e.sha256
      });
    }
    return Object.freeze({
      ordinal: index,
      fileId,
      diskIdentifier,
      controllerNumber: 0 as const,
      controllerLocation: index,
      source
    });
  });
  for (const e of expected) {
    const roles = seenSource.get(e.ordinal);
    requireRecovery(
      roles?.has('observation-working') &&
        roles.size === (e.participant === 'azure-backend' ? 2 : 1) &&
        (e.participant !== 'azure-backend' || roles.has('engine-working')),
      'Every disk has exactly its approved observation/engine copies'
    );
  }
  const sourceNamespaceMappings = parseColdSourceNamespaceMappings(row.sourceNamespaceMappings),
    body = { ...row };
  delete body.nativeBindingSha256;
  requireRecovery(
    sha(coldCanonical(body)) === deploymentDigest(row.nativeBindingSha256),
    'Complete actual native birth hash differs'
  );

  return Object.freeze({
    ...row,
    version: 1 as const,
    purpose: 'source-Q' as const,
    hostUuid: q.host.hostUuid,
    parent,
    operationId: selected.instruction.operationId,
    claimSha256: claim.sha256,
    nativePolicySha256: q.host.nativePolicySha256,
    vmId,
    configurationId,
    pipeName,
    files: Object.freeze(files),
    importedVmIds: Object.freeze([]),
    copyLegs: Object.freeze(copyLegs),
    diskAssociations: Object.freeze(diskAssociations),
    network: null,
    geometry,
    sourceNamespaceMappings,
    sourceDisks: Object.freeze(expected),
    sourceDiskObservations: Object.freeze(sourceDiskObservations),
    physicalManifestSha256: recoveryDeploymentDigest(input.manifest),
    sourceIdentitySha256: recoveryDeploymentDigest(selected.instruction.execution.source),
    source: selected.instruction.execution.source,
    nativeBindingSha256: deploymentDigest(row.nativeBindingSha256)
  });
}

/** One actual original current-Q process. Unknown originals are retained, never
 * killed, adopted, replayed, closed by timeout or converted into DATA receipts. */
export class HyperVColdOriginalCollectorSession {
  #child?: ChildProcess;
  #stdin?: ChildProcess['stdin'];
  #stdout?: ChildProcess['stdout'];
  #stderr?: ChildProcess['stderr'];
  #closure?: { code: number | null; signal: NodeJS.Signals | null };
  readonly #ended = new Set<'stdout' | 'stderr'>();
  readonly #changes = new Set<() => void>();
  #buffer = Buffer.alloc(0);
  #sequence = 0;
  #control = 0;
  #bulkBytes = 0;
  #pending?: { sequence: number; phase: string; resolve(value: ColdResponse): void };
  #writing?: Promise<void>;
  #metadata?: Metadata;
  readonly #metadataFiles: Metadata[] = [];
  readonly #bulk: Buffer[] = [];
  #bulkQueued = 0;
  #collector?: ColdCollectorWire;
  #bulkComplete = false;
  #bulkConsumed = false;
  #native?: HyperVColdActualNative;
  readonly #header: Buffer;
  readonly #claim: Readonly<RecoveryRecordReference>;
  #first?: { actual: unknown };
  #spawnEntered = false;
  #closeEntered = false;
  #stdinEnded = false;
  #closed = false;
  #collectEntered = false;
  #consumerEnd = false;
  #runtimeReference?: Readonly<{ profile: 'gaia-original-source-runtime-wrapper-v1'; bytes: number; sha256: string }>;
  #ssh?: { file: FileHandle; before: BigIntStats };
  #sshOpening?: Promise<FileHandle>;
  readonly #nonce = randomBytes(32).toString('base64url');
  readonly #keeper: ReturnType<typeof setInterval>;

  private constructor(
    mint: symbol,
    private readonly loan: RecoveryOriginalCurrentSourceQ,
    private readonly input: RecoveryCurrentSourceQInputs,
    claim: Readonly<RecoveryRecordReference>,
    private readonly deadline: number
  ) {
    requireRecovery(mint === sourceMint, 'Actual original Q factory required');
    this.#claim = claim;
    const selected = input.selection,
      inspection = selected.instruction.inspection!,
      h = inspection.host,
      observer = selected.enrollment.trustedObserver;
    const sourceDisks = input.disks.map(({ file: _, binding: __, ...data }) => data);
    this.#header = coldCanonical({
      version: 1,
      profile: 'gaia-current-composite-source-q-v1',
      purpose: 'source-Q',
      operationId: selected.instruction.operationId,
      enrollmentSha256: selected.enrollmentSha256,
      captureInstructionSha256: selected.instructionSha256,
      claim,
      parent: observer.originalParent,
      hostUuid: h.hostUuid,
      principalSid: h.principalSid,
      importerSha256: h.importerSha256,
      protectScriptSha256: h.protectScriptSha256,
      coldNativePolicySha256: h.nativePolicySha256,
      runtime: observer.runtime,
      sourceImagesSha256: sha(coldCanonical(sourceDisks)),
      sourceCutSha256: input.manifest.backend.sourceCutSha256,
      physicalManifestSha256: recoveryDeploymentDigest(input.manifest),
      sourceIdentitySha256: recoveryDeploymentDigest(selected.instruction.execution.source),
      source: selected.instruction.execution.source,
      sourceDisks,
      files: input.disks.map(({ ordinal, bytes, sha256 }) => ({ ordinal, bytes, sha256 }))
    });
    requireRecovery(this.#header.length < COLD_CONTROL_LIMIT, 'Complete Q header fits fixed CONTROL');
    this.#keeper = setInterval(() => {
      if (!this.#closed && performance.now() >= deadline) this.fail(new Error('Original current-Q deadline expired'));
    }, 250);
    retainedSourceSessions.add(this);
    Object.freeze(this);
  }

  static async openOriginal(loan: RecoveryOriginalCurrentSourceQ): Promise<HyperVColdOriginalCollectorSession> {
    await assertOriginalCurrentSourceQ(loan);
    const input = await readOriginalCurrentSourceQ(loan);
    requireRecovery(input.selection.instruction.inspection, 'Explicit current source-Q selection required');
    const claim = await withOriginalCurrentSourceQCatalog(loan, (catalog) => catalog.claimOriginalCurrentSourceQ(loan));
    const owner = new HyperVColdOriginalCollectorSession(
      sourceMint,
      loan,
      input,
      claim,
      performance.now() + Date.parse(input.selection.instruction.deadlineUtc) - Date.now()
    );
    try {
      await owner.prepare();
      return owner;
    } catch (error) {
      return owner.hold(error);
    }
  }

  get actualNative(): HyperVColdActualNative {
    this.usable();
    requireRecovery(this.#native, 'Original Q birth required');
    return this.#native;
  }

  private usable() {
    requireRecovery(
      !this.#closed && !this.#first && performance.now() < this.deadline,
      'Original current-Q closed/refused/expired'
    );
  }

  private async assertInputs() {
    this.usable();
    await assertOriginalCurrentSourceQ(this.loan);
    for (const held of [this.input.credential, this.input.knownHosts]) {
      await assertBoundPrivateFile(held.file, held.binding);
      sameIdentity(held.binding.stat, await lstat(held.path, { bigint: true }));
    }
    await assertRecoveryDirectory(this.input.receipts);
    await this.assertSsh();
    this.usable();
  }

  private async assertSsh() {
    const held = this.#ssh;
    requireRecovery(held, 'Original SSH FD required');
    sameIdentity(held.before, await held.file.stat({ bigint: true }));
    sameIdentity(held.before, await lstat('/usr/bin/ssh', { bigint: true }));
    const hash = createHash('sha256');
    for (let at = 0; at < Number(held.before.size);) {
      const bytes = await readAt(held.file, Math.min(65536, Number(held.before.size) - at), at);
      hash.update(bytes);
      at += bytes.length;
    }
    requireRecovery(
      hash.digest('hex') === this.input.selection.instruction.inspection!.host.sshSha256,
      'Exact original SSH executable required'
    );
    sameIdentity(held.before, await held.file.stat({ bigint: true }));
  }

  private async prepare() {
    requireRecovery(
      process.platform === 'linux' && process.getuid?.() === 0,
      'Protected Linux-root original Q owner required'
    );
    const before = await lstat('/usr/bin/ssh', { bigint: true });
    requireRecovery(
      before.isFile() &&
        before.uid === 0n &&
        before.nlink === 1n &&
        (before.mode & 0o022n) === 0n &&
        before.size > 0n &&
        before.size <= 32n * 1024n * 1024n,
      'Protected original SSH executable'
    );
    this.#sshOpening = open('/usr/bin/ssh', constants.O_RDONLY | constants.O_NOFOLLOW);
    const file = await this.#sshOpening;
    this.#ssh = { file, before };
    await this.assertInputs();
    const effect = await beginOriginalCurrentSourceQEffect(this.loan, 'source-q-prepare', sha(this.#header));
    const staged = this.expect('staged');
    this.spawn();
    await this.write(Buffer.concat([Buffer.from('GACQDS01', 'ascii'), coldPacket(1, this.#header)]));
    for (const disk of this.input.disks) {
      await this.assertInputs();
      await this.sendFile(disk.ordinal, disk.file, disk.binding);
    }
    await staged;
    await this.request('inspect-source-disks');
    await this.request('copy-working');
    const born = await this.request('create-Q'),
      metadata = await this.nativeObservation(born);
    this.#native = parseCurrentSourceNative(metadata.actualNative, this.input, this.#claim);
    const births = deploymentRecord(metadata.births, ['vmIds', 'files']);
    requireRecovery(
      coldCanonical(births.vmIds).equals(coldCanonical([this.#native.vmId])) &&
        coldCanonical(births.files).equals(coldCanonical(this.#native.files)),
      'Complete newly born Q and file census required'
    );
    requireRecovery(
      coldCanonical(this.#native.sourceNamespaceMappings).equals(
        coldCanonical(
          parseOriginalColdFilesystemNamespace(
            this.input.qualifications.record.backend.filesystemNamespace
          ).bindings.map(({ originalPrefix, rootOrdinal, relativePrefix, filesystemUuid }) => ({
            originalNamespace: this.input.qualifications.record.backend.filesystemNamespace.mountNamespaceId,
            originalPrefix,
            rootOrdinal,
            relativePrefix,
            filesystemUuid
          }))
        )
      ),
      'SAME original FIRST backend namespace and native source policy required'
    );
    await this.assertOriginal();
    await this.deliverInputs();
    await this.assertOriginal();
    await completeOriginalCurrentSourceQEffect(this.loan, effect, sha(born.raw));
  }

  private spawn() {
    requireRecovery(!this.#spawnEntered && this.#ssh, 'One original SSH spawn');
    this.#spawnEntered = true;
    const h = this.input.selection.instruction.inspection!.host,
      args = [
        '-F',
        '/dev/null',
        '-T',
        '-p',
        String(h.port),
        '-i',
        this.input.credential.path,
        '-o',
        'BatchMode=yes',
        '-o',
        'IdentitiesOnly=yes',
        '-o',
        'IdentityAgent=none',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ClearAllForwardings=yes',
        '-o',
        'ControlMaster=no',
        '-o',
        'ControlPath=none',
        '-o',
        'RequestTTY=no',
        '-o',
        'StrictHostKeyChecking=yes',
        '-o',
        'UserKnownHostsFile=' + this.input.knownHosts.path,
        '-o',
        'GlobalKnownHostsFile=/dev/null',
        '-o',
        'HostKeyAlias=' + h.hostKeyAlias,
        '--',
        h.user + '@' + h.host,
        COMMAND
      ];
    const child = childProcesses.spawn('/usr/bin/ssh', args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' }
    });
    this.#child = child;
    this.#stdin = child.stdin;
    this.#stdout = child.stdout;
    this.#stderr = child.stderr;
    const install = (work: () => unknown) => {
      try {
        work();
      } catch (error) {
        this.fail(error);
      }
    };
    install(() => child.on('error', (error) => this.fail(error)));
    install(() =>
      child.once('close', (code, signal) => {
        this.#closure = { code, signal };
        this.notify();
        if (!this.#closeEntered || code !== 0 || signal !== null)
          this.fail(new Error('Original Q SSH closed before positive settlement'));
      })
    );
    for (const [name, stream] of [
      ['stdout', this.#stdout],
      ['stderr', this.#stderr]
    ] as const) {
      requireRecovery(stream, 'Original Q actual pipes required');
      install(() => stream.on('error', (error) => this.fail(error)));
      install(() =>
        stream.once('end', () => {
          this.#ended.add(name);
          this.notify();
          if (!this.#closeEntered) this.fail(new Error('Original Q premature EOF'));
        })
      );
      install(() =>
        stream.once('close', () => {
          if (!this.#ended.has(name)) this.fail(new Error('Original Q pipe closed without EOF'));
        })
      );
      install(() =>
        stream.on('data', (bytes: Buffer) => {
          if (this.#first) {
            return;
          }
          try {
            requireRecovery(
              name === 'stdout' && Buffer.isBuffer(bytes) && bytes.length <= COLD_FRAME_LIMIT,
              'Original Q stderr/output refused'
            );
            this.#buffer = Buffer.concat([this.#buffer, bytes]);
            requireRecovery(this.#buffer.length <= 2 * COLD_FRAME_LIMIT, 'Original Q bounded input buffer');
            this.consume();
          } catch (error) {
            this.fail(error);
          }
        })
      );
    }
    requireRecovery(this.#stdin, 'Original Q stdin');
    install(() => this.#stdin!.on('error', (error) => this.fail(error)));
    this.usable();
  }

  private async sendFile(ordinal: number, file: FileHandle, binding: RecoveryBoundFile) {
    await assertBoundPrivateFile(file, binding);
    const hash = createHash('sha256');
    for (let at = 0; at < binding.bytes;) {
      this.usable();
      const bytes = await readAt(file, Math.min(65536, binding.bytes - at), at);
      hash.update(bytes);
      const prefix = Buffer.alloc(12);
      prefix.writeUInt32BE(ordinal);
      prefix.writeBigUInt64BE(BigInt(at), 4);
      await this.write(coldPacket(2, Buffer.concat([prefix, bytes])));
      at += bytes.length;
    }
    requireRecovery(
      (await file.read(Buffer.alloc(1), 0, 1, binding.bytes)).bytesRead === 0 && hash.digest('hex') === binding.sha256,
      'Original input exact hash/EOF'
    );
    await assertBoundPrivateFile(file, binding);
    await this.write(coldPacket(3, coldCanonical({ ordinal, bytes: String(binding.bytes), sha256: binding.sha256 })));
  }

  private async sendBytes(ordinal: number, raw: Buffer) {
    requireRecovery(raw.length > 0 && raw.length <= 1048576, 'Bounded exact original private file');
    for (let at = 0; at < raw.length;) {
      const bytes = raw.subarray(at, Math.min(raw.length, at + 65536)),
        prefix = Buffer.alloc(12);
      prefix.writeUInt32BE(ordinal);
      prefix.writeBigUInt64BE(BigInt(at), 4);
      await this.write(coldPacket(2, Buffer.concat([prefix, bytes])));
      at += bytes.length;
    }
    await this.write(coldPacket(3, coldCanonical({ ordinal, bytes: String(raw.length), sha256: sha(raw) })));
  }

  private async readHeld(held: Readonly<{ file: FileHandle; binding: RecoveryBoundFile }>, maximum: number) {
    requireRecovery(held.binding.bytes > 0 && held.binding.bytes <= maximum, 'Original private input bound');
    await assertBoundPrivateFile(held.file, held.binding);
    const raw = await readAt(held.file, held.binding.bytes, 0);
    requireRecovery(
      raw.length === held.binding.bytes &&
        sha(raw) === held.binding.sha256 &&
        (await held.file.read(Buffer.alloc(1), 0, 1, raw.length)).bytesRead === 0,
      'Same original private input bytes/EOF'
    );
    await assertBoundPrivateFile(held.file, held.binding);
    return raw;
  }

  private async deliverInputs() {
    const selected = this.input.selection,
      record = this.input.qualifications.record,
      native = this.actualNative,
      original = selected.enrollment.sourceRuntimeInput;
    const raw = await this.readHeld(this.input.runtime, 262144),
      wrapper = Buffer.from(
        JSON.stringify({
          version: 1,
          profile: 'gaia-original-source-runtime-wrapper-v1',
          purpose: 'source-Q',
          operationId: selected.instruction.operationId,
          sourceCutSha256: this.input.manifest.backend.sourceCutSha256,
          sourceImagesSha256: sha(coldCanonical(this.input.disks.map(({ file: _, binding: __, ...data }) => data))),
          actualNativeBirthBindingSha256: native.nativeBindingSha256,
          originalInputReference: original,
          originalInputSha256: original.reference.sha256,
          originalInputBytes: raw.length,
          privateOriginalInput: raw.toString('base64')
        }) + '\n'
      );
    requireRecovery(
      raw.length === original.bytes && sha(raw) === original.reference.sha256 && wrapper.length <= 262144,
      'Original FIRST raw source runtime wrapper'
    );
    const reference = Object.freeze({
      profile: 'gaia-original-source-runtime-wrapper-v1' as const,
      bytes: wrapper.length,
      sha256: sha(wrapper)
    });
    await this.request('reserve-original-input', { sourceDeploymentInput: reference });
    const delivered = this.expect('original-input-delivered');
    await this.sendBytes(0, wrapper);
    const result = await delivered;
    requireRecovery(
      coldCanonical(result.value.sourceDeploymentInput).equals(coldCanonical(reference)),
      'Actual Q FD/copy acknowledgement required'
    );
    this.#runtimeReference = reference;
    raw.fill(0);
    wrapper.fill(0);
    const receiver = {
      purpose: 'source-Q',
      runtime: selected.enrollment.trustedObserver.runtime,
      sha256: recoveryDeploymentDigest({
        version: 1,
        profile: 'gaia-cold-normal-configuration-clean-receiver-v1',
        purpose: 'source-Q',
        runtime: selected.enrollment.trustedObserver.runtime
      })
    };
    const backend = parseBackendConfigurationObservationRecord(record.backend.record),
      execution = Buffer.from(
        JSON.stringify({
          origin: backend.origin,
          process: {
            platform: backend.process.platform,
            argv: backend.process.argv,
            execArgv: backend.process.execArgv,
            credentials: backend.process.credentials
          },
          cwd: backend.cwd,
          environment: backend.environment,
          loadOptions: backend.loadOptions,
          originalObjectInput: backend.originalObjectInput,
          validated: backend.validated,
          validatedSha256: backend.validatedSha256
        }) + '\n'
      );
    const buffers = [
      await this.readHeld(this.input.qualifications.permission, 65536),
      await this.readHeld(this.input.qualifications.ancestors, 65536),
      execution,
      coldCanonical(receiver)
    ];
    const references = Object.fromEntries(
      ['permission', 'ancestors', 'execution', 'receiver'].map((name, index) => [
        name,
        { bytes: buffers[index].length, sha256: sha(buffers[index]) }
      ])
    );
    await this.request('reserve-source-normal-inputs', { references });
    for (let ordinal = 0; ordinal < buffers.length; ordinal++) {
      await this.assertInputs();
      const expected = references[['permission', 'ancestors', 'execution', 'receiver'][ordinal]],
        reply = this.expect('source-normal-input-delivered');
      await this.sendBytes(ordinal, buffers[ordinal]);
      const actual = await reply;
      requireRecovery(
        actual.value.ordinal === ordinal && coldCanonical(actual.value.reference).equals(coldCanonical(expected)),
        'Actual SAME input/native copy/guest FD acknowledgement'
      );
    }
    await this.assertInputs();
    for (const raw of buffers) raw.fill(0);
  }

  async assertOriginal() {
    await this.assertInputs();
    requireRecovery(
      !this.#pending && (!this.#collectEntered || this.#bulkComplete || !this.#collector),
      'Original Q actual phase already active'
    );
    const reply = await this.request('assert-original'),
      metadata = await this.nativeObservation(reply),
      observed = parseCurrentSourceNative(metadata.actualNative, this.input, this.#claim);
    requireRecovery(
      metadata.births === null && coldCanonical(observed).equals(coldCanonical(this.actualNative)),
      'SAME original Q/native files/association changed'
    );
    await this.assertInputs();
  }

  async withOriginalCollectorFrames<T>(
    fixed: Readonly<{ program: Buffer; sha256: string; toolProfileSha256: string; schemaProfileSha256: string }>,
    use: (frames: AsyncIterable<Buffer>) => Promise<T>
  ): Promise<T> {
    this.usable();
    requireRecovery(
      !this.#collectEntered &&
        this.#runtimeReference &&
        Buffer.isBuffer(fixed.program) &&
        fixed.program.length > 0 &&
        fixed.program.length <= 1048576 &&
        sha(fixed.program) === fixed.sha256,
      'Sole actual fixed current collector bytes'
    );
    const selected = this.input.selection,
      observer = selected.enrollment.trustedObserver,
      runtime = observer.runtime;
    requireRecovery(
      fixed.sha256 === observer.collectorSha256 &&
        fixed.toolProfileSha256 === runtime.toolProfileSha256 &&
        fixed.schemaProfileSha256 === runtime.schemaProfileSha256,
      'Original qualified clean-image collector/tool/schema hashes required'
    );
    this.#collectEntered = true;
    try {
      await this.assertOriginal();
      const effect = await beginOriginalCurrentSourceQEffect(this.loan, 'source-q-collect', fixed.sha256);
      const sourceDisks = this.input.disks.map(({ file: _, binding: __, ...data }) => data),
        begin = {
          version: 2,
          type: 'collector-begin',
          nonce: this.#nonce,
          purpose: 'source-Q',
          toolProfileSha256: runtime.toolProfileSha256,
          schemaProfileSha256: runtime.schemaProfileSha256,
          layoutProfileSha256: runtime.layoutProfileSha256,
          sourceImagesSha256: sha(coldCanonical(sourceDisks)),
          sourceCutSha256: this.input.manifest.backend.sourceCutSha256,
          actualNativeBindingSha256: this.actualNative.nativeBindingSha256,
          sourceDeploymentInput: this.#runtimeReference,
          expectedStatePolicySha256: null,
          projectionContext: {
            version: 1,
            computerId: selected.instruction.execution.source.assignment.computerId,
            sourceMachineId: selected.instruction.execution.source.assignment.machineId,
            recipientMachineId: null,
            operationId: selected.instruction.operationId
          },
          sourceContract: {
            version: 1,
            profile: 'gaia-current-physical-source-contract-v1',
            sourceCutSha256: this.input.manifest.backend.sourceCutSha256,
            physicalManifestSha256: recoveryDeploymentDigest(this.input.manifest),
            sourceIdentitySha256: recoveryDeploymentDigest(selected.instruction.execution.source),
            source: selected.instruction.execution.source
          }
        };
      await this.prepareSourcePhase(begin, fixed.sha256);
      this.#collector = new ColdCollectorWire();
      await this.request('collector-begin', { begin, programSha256: fixed.sha256 });
      const result = await use(this.frames());
      requireRecovery(
        this.#bulkComplete && this.#bulkConsumed && this.#bulk.length === 0 && this.#collector.complete,
        'Actual full original collector stream must be consumed'
      );
      const end = await this.request('consumer-END', {
        type: 'consumer-end',
        nonce: this.#nonce,
        streamSha256: this.#collector.sha256
      });
      this.#consumerEnd = true;
      await this.assertOriginal();
      await completeOriginalCurrentSourceQEffect(this.loan, effect, sha(end.raw));
      return result;
    } catch (error) {
      return this.hold(error);
    }
  }

  private async prepareSourcePhase(begin: Readonly<Record<string, unknown>>, programSha256: string) {
    const reply = await this.request('prepare-source-normal-view', { begin, programSha256 }),
      o = parseColdNativeConfigurationPhaseObservation(reply.value.observation),
      phaseSha256 = sha(coldCanonical(o));
    requireRecovery(
      reply.value.observationSha256 === phaseSha256 &&
        o.operationId === this.input.selection.instruction.operationId &&
        o.sourceCutSha256 === this.input.manifest.backend.sourceCutSha256 &&
        o.sourceImagesSha256 === begin.sourceImagesSha256 &&
        o.actualNativeBirthBindingSha256 === this.actualNative.nativeBindingSha256,
      'SAME actual paused current Q child/phase binding required'
    );
    await this.request('assert-source-normal-phase', { sha256: phaseSha256 });
    await this.assertInputs();
    const actual = parseBackendConfigurationObservationRecord(this.input.qualifications.record.backend.record),
      names = new Set<string>(),
      environment: Array<{ name: string; value: string }> = [],
      values: Readonly<Record<string, string | undefined>> = {
        INVOCATION_ID: o.invocationId,
        SYSTEMD_EXEC_PID: String(o.systemdExecTask.pid),
        JOURNAL_STREAM: undefined
      };
    for (const cell of actual.environment) {
      requireRecovery(!names.has(cell.name), 'Duplicate original environment key');
      names.add(cell.name);
      if (Object.hasOwn(values, cell.name)) {
        const value = values[cell.name];
        if (value !== undefined) environment.push({ name: cell.name, value });
      } else environment.push({ ...cell });
    }
    for (const name of ['INVOCATION_ID', 'SYSTEMD_EXEC_PID'])
      if (!names.has(name)) environment.push({ name, value: values[name]! });
    const raw = Buffer.from(
      JSON.stringify({
        version: 2,
        profile: 'gaia-original-source-normal-execution-v2',
        origin: actual.origin,
        process: {
          platform: actual.process.platform,
          argv: actual.process.argv,
          execArgv: actual.process.execArgv,
          credentials: actual.process.credentials
        },
        cwd: actual.cwd,
        environment,
        loaderEnvironment: actual.environment,
        loadOptions: actual.loadOptions,
        originalObjectInput: actual.originalObjectInput,
        validated: actual.validated,
        validatedSha256: actual.validatedSha256,
        originalRecordSha256: sha(Buffer.from(JSON.stringify(actual) + '\n')),
        phaseObservationSha256: phaseSha256
      }) + '\n'
    );
    requireRecovery(raw.length > 0 && raw.length <= 1048576, 'Complete original current phase file cap');
    // Retain the actual exclusive Host writer/reader throughout the original phase.
    // Native observations and serialized bytes alone never substitute for this FD.
    const held = await this.retainPrivateFile('source-phase-execution.json', raw),
      reference = { bytes: raw.length, sha256: sha(raw) };
    await this.request('assert-source-normal-phase', { sha256: phaseSha256 });
    await this.assertInputs();
    await this.request('reserve-source-phase-execution', { sha256: phaseSha256, reference });
    const delivered = this.expect('source-phase-execution-delivered');
    await this.sendFile(2, held.reader!, held.binding!);
    const accepted = await delivered;
    requireRecovery(
      accepted.value.sha256 === phaseSha256 && coldCanonical(accepted.value.reference).equals(coldCanonical(reference)),
      'SAME phase delivery acknowledgement'
    );
    const installed = deploymentRecord(accepted.value.installedFile, ['path', 'bytes', 'sha256', 'native']),
      stat = deploymentRecord(installed.native, [
        'dev',
        'ino',
        'mode',
        'uid',
        'gid',
        'nlink',
        'size',
        'mtimeNs',
        'ctimeNs'
      ]);
    requireRecovery(
      installed.path === '/run/gaia-recovery/original-normal-execution-input.json' &&
        installed.bytes === raw.length &&
        installed.sha256 === reference.sha256 &&
        stat.mode === 0o100400 &&
        stat.uid === 0 &&
        stat.gid === 0 &&
        stat.nlink === 1 &&
        stat.size === String(raw.length),
      'Actual guest protected phase FD/path/bytes required'
    );
    for (const key of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'])
      requireRecovery(
        typeof stat[key] === 'string' && /^(0|[1-9]\d{0,29})$/.test(stat[key] as string),
        'Exact guest native scalar'
      );
    await assertBoundPrivateFile(held.reader!, held.binding!);
    await this.request('assert-source-normal-phase', { sha256: phaseSha256 });
    await this.request('source-normal-phase-END', { sha256: phaseSha256 });
    raw.fill(0);
    const executed = await this.request('execute-source-normal-view', { sha256: phaseSha256 });
    deploymentRecord(executed.value, [
      'version',
      'phase',
      'sequence',
      'operationId',
      'claimSha256',
      'sha256',
      'result',
      'originalChild',
      'writerCloseReturned'
    ]);
    const result = deploymentRecord(executed.value.result, ['bytes', 'sha256']),
      child = deploymentRecord(executed.value.originalChild, ['pid', 'exitCode', 'argvSha256', 'stdout', 'stderr']);
    requireRecovery(
      executed.value.sha256 === phaseSha256 &&
        executed.value.writerCloseReturned === true &&
        child.pid === o.child.pid &&
        child.exitCode === 0 &&
        typeof result.bytes === 'number' &&
        Number.isSafeInteger(result.bytes) &&
        result.bytes > 0 &&
        result.bytes <= 1048576,
      'SAME original paused config child/result/close'
    );
    deploymentDigest(result.sha256);
    deploymentDigest(child.argvSha256);
    for (const name of ['stdout', 'stderr']) {
      const log = deploymentRecord(child[name], ['bytes', 'sha256']);
      requireRecovery(
        typeof log.bytes === 'number' && Number.isSafeInteger(log.bytes) && log.bytes >= 0 && log.bytes <= 1048576,
        'Bounded actual config logs'
      );
      deploymentDigest(log.sha256);
    }
    const stderr = deploymentRecord(child.stderr, ['bytes', 'sha256']);
    requireRecovery(
      stderr.bytes === 0 && stderr.sha256 === sha(Buffer.alloc(0)),
      'Original actual config stderr must settle empty'
    );
    await this.assertInputs();
  }

  private async *frames(): AsyncGenerator<Buffer> {
    requireRecovery(this.#collector && !this.#bulkConsumed, 'Original collector may be consumed once');
    while (!this.#bulkComplete || this.#bulk.length) {
      this.usable();
      while (this.#bulk.length) {
        const bytes = this.#bulk.shift()!;
        this.#bulkQueued -= bytes.length;
        yield bytes;
        this.consume();
        this.#stdout?.resume();
      }
      if (!this.#bulkComplete && !this.#bulk.length) await this.changed();
    }
    requireRecovery(this.#collector.complete && this.#bulk.length === 0, 'Original stream complete');
    this.#bulkConsumed = true;
  }

  private async nativeObservation(response: ColdResponse): Promise<Record<string, unknown>> {
    const metadata = this.#metadata;
    requireRecovery(
      metadata &&
        !metadata.consumed &&
        metadata.sequence === response.value.sequence &&
        metadata.phase === response.value.phase,
      'SAME original native sidecar'
    );
    await assertRecoveryDirectory(this.input.receipts);
    const path =
      '/proc/self/fd/' +
      this.input.receipts.file.fd +
      '/native-observation-' +
      String(metadata.sequence).padStart(3, '0') +
      '.json';
    metadata.writer = await open(
      path,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    );
    const before = await metadata.writer.stat({ bigint: true });
    requireRecovery(
      before.isFile() &&
        before.uid === 0n &&
        before.nlink === 1n &&
        (before.mode & 0o777n) === 0o600n &&
        before.size === 0n,
      'Exclusive original root writer'
    );
    let offset = 0;
    while (!metadata.complete || metadata.queue.length) {
      while (metadata.queue.length) {
        const bytes = metadata.queue.shift()!;
        metadata.queued -= bytes.length;
        let at = 0;
        while (at < bytes.length) {
          this.usable();
          const write = await metadata.writer.write(bytes, at, bytes.length - at, offset);
          requireRecovery(
            write.bytesWritten > 0 && write.bytesWritten <= bytes.length - at,
            'Original metadata short write'
          );
          at += write.bytesWritten;
          offset += write.bytesWritten;
        }
      }
      this.consume();
      this.#stdout?.resume();
      if (!metadata.complete && !metadata.queue.length) await this.changed();
    }
    requireRecovery(
      offset === metadata.bytes &&
        metadata.received === metadata.bytes &&
        metadata.hash.digest('hex') === metadata.sha256,
      'Exact complete original sidecar bytes/hash'
    );
    await metadata.writer.sync();
    metadata.reader = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    metadata.binding = await bindPrivateFile(metadata.reader, { bytes: metadata.bytes, sha256: metadata.sha256 });
    requireRecovery(
      metadata.binding.stat.dev === before.dev && metadata.binding.stat.ino === before.ino,
      'SAME original metadata writer/reader'
    );
    await metadata.writer.close();
    metadata.writerClosed = true;
    await assertBoundPrivateFile(metadata.reader, metadata.binding);
    const raw = await readAt(metadata.reader, metadata.bytes, 0);
    requireRecovery(
      (await metadata.reader.read(Buffer.alloc(1), 0, 1, raw.length)).bytesRead === 0,
      'Original sidecar EOF'
    );
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    requireRecovery(coldCanonical(value).equals(raw), 'Whole canonical actual native sidecar');
    const row = deploymentRecord(value, [
      'version',
      'sequence',
      'phase',
      'operationId',
      'claimSha256',
      'purpose',
      'geometry',
      'births',
      'actualNative'
    ]);
    requireRecovery(
      row.version === 1 &&
        row.sequence === metadata.sequence &&
        row.phase === metadata.phase &&
        row.operationId === this.input.selection.instruction.operationId &&
        row.claimSha256 === this.#claim.sha256 &&
        row.purpose === 'source-Q' &&
        coldCanonical(row.geometry).equals(
          coldCanonical(deploymentRecord(row.actualNative, Object.keys(row.actualNative as object)).geometry)
        ),
      'Exact original sidecar sequence/cut/native geometry'
    );
    await assertBoundPrivateFile(metadata.reader, metadata.binding);
    metadata.consumed = true;
    return row;
  }

  private async retainPrivateFile(name: string, raw: Buffer): Promise<Metadata> {
    await assertRecoveryDirectory(this.input.receipts);
    requireRecovery(
      name === 'source-phase-execution.json' && raw.length > 0 && raw.length <= 1048576,
      'Fixed actual phase file role'
    );
    const metadata: Metadata = {
      sequence: this.#sequence,
      phase: 'source-phase-execution',
      bytes: raw.length,
      sha256: sha(raw),
      queue: [],
      hash: createHash('sha256'),
      received: raw.length,
      queued: 0,
      complete: true,
      consumed: true,
      writerClosed: false,
      readerClosed: false
    };
    this.#metadataFiles.push(metadata);
    const path = '/proc/self/fd/' + this.input.receipts.file.fd + '/' + name;
    metadata.writer = await open(
      path,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600
    );
    const before = await metadata.writer.stat({ bigint: true });
    requireRecovery(
      before.isFile() &&
        before.uid === 0n &&
        before.nlink === 1n &&
        (before.mode & 0o777n) === 0o600n &&
        before.size === 0n,
      'Exclusive original phase writer'
    );
    for (let at = 0; at < raw.length;) {
      const wrote = await metadata.writer.write(raw, at, raw.length - at, at);
      requireRecovery(wrote.bytesWritten > 0, 'Actual phase file short write');
      at += wrote.bytesWritten;
    }
    await metadata.writer.sync();
    await this.input.receipts.file.sync();
    metadata.reader = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    metadata.binding = await bindPrivateFile(metadata.reader, { bytes: raw.length, sha256: metadata.sha256 });
    requireRecovery(
      metadata.binding.stat.dev === before.dev && metadata.binding.stat.ino === before.ino,
      'Actual phase same writer/reader'
    );
    await metadata.writer.close();
    metadata.writerClosed = true;
    await assertBoundPrivateFile(metadata.reader, metadata.binding);
    return metadata;
  }

  async closeOriginalObservations(): Promise<void> {
    this.usable();
    requireRecovery(
      !this.#closeEntered &&
        !this.#pending &&
        !this.#writing &&
        this.#collectEntered &&
        this.#bulkComplete &&
        this.#bulkConsumed &&
        this.#consumerEnd,
      'All original Q work consumed before close'
    );
    try {
      await this.assertInputs();
      const effect = await beginOriginalCurrentSourceQEffect(
        this.loan,
        'source-q-close',
        this.actualNative.nativeBindingSha256
      );
      this.#closeEntered = true;
      const reply = await this.request('close-observations');
      requireRecovery(reply.value.observationsClosed === true, 'Actual native/guest original close acknowledgement');
      requireRecovery(this.#stdin && !this.#stdinEnded, 'SAME original stdin EOF once');
      await new Promise<void>((resolve, reject) => {
        try {
          this.#stdin!.end(() => resolve());
        } catch (error) {
          reject(error);
        }
      });
      this.#stdinEnded = true;
      while (!this.#closure || this.#ended.size !== 2) {
        this.usable();
        await this.changed();
      }
      requireRecovery(
        this.#spawnEntered &&
          this.#child &&
          this.#closure.code === 0 &&
          this.#closure.signal === null &&
          this.#buffer.length === 0 &&
          this.#stdinEnded,
        'Original Q SSH natural zero + both EOF'
      );
      for (const held of this.#metadataFiles) {
        requireRecovery(
          held.complete && held.consumed && held.writerClosed && held.reader && held.binding && !held.readerClosed,
          'Every original metadata/phase writer settled'
        );
        await assertBoundPrivateFile(held.reader, held.binding);
        await held.reader.close();
        held.readerClosed = true;
      }
      await this.assertInputs();
      requireRecovery(this.#ssh, 'Original SSH FD retained');
      await this.#ssh.file.close();
      await completeOriginalCurrentSourceQEffect(this.loan, effect, sha(reply.raw));
      this.#closed = true;
      clearInterval(this.#keeper);
      retainedSourceSessions.delete(this);
    } catch (error) {
      return this.hold(error);
    }
  }

  private consume() {
    this.usable();
    while (
      this.#buffer.length >= 4 &&
      this.#bulkQueued < COLD_FRAME_LIMIT &&
      (this.#metadata?.queued ?? 0) < COLD_FRAME_LIMIT
    ) {
      const length = this.#buffer.readUInt32BE(0);
      requireRecovery(length > 0 && length <= COLD_FRAME_LIMIT, 'Original Q frame cap');
      if (this.#buffer.length < length + 4) return;
      const tag = this.#buffer[4],
        payload = Buffer.from(this.#buffer.subarray(5, length + 4));
      this.#buffer = this.#buffer.subarray(length + 4);
      if (tag === 1) {
        this.#control += payload.length;
        requireRecovery(
          payload.length < COLD_CONTROL_LIMIT && this.#control <= COLD_CONTROL_TOTAL && this.#pending,
          'Unsolicited/control-budget original Q reply'
        );
        const row = coldJson(payload),
          pending = this.#pending;
        requireRecovery(
          row.version === 2 &&
            row.sequence === pending.sequence &&
            row.phase === pending.phase &&
            row.operationId === this.input.selection.instruction.operationId &&
            row.claimSha256 === this.#claim.sha256,
          'SAME original Q sequence/phase/cut'
        );
        if (Object.hasOwn(row, 'nativeObservation')) {
          deploymentRecord(row, ['version', 'phase', 'sequence', 'operationId', 'claimSha256', 'nativeObservation']);
          const reference = deploymentRecord(row.nativeObservation, ['bytes', 'sha256']);
          requireRecovery(
            typeof reference.bytes === 'number' &&
              Number.isSafeInteger(reference.bytes) &&
              reference.bytes > 0 &&
              reference.bytes <= COLD_NATIVE_METADATA_LIMIT &&
              (!this.#metadata || this.#metadata.consumed),
            'Sole fixed native sidecar'
          );
          this.#metadata = {
            sequence: pending.sequence,
            phase: pending.phase,
            bytes: reference.bytes,
            sha256: deploymentDigest(reference.sha256),
            queue: [],
            hash: createHash('sha256'),
            received: 0,
            queued: 0,
            complete: false,
            consumed: false,
            writerClosed: false,
            readerClosed: false
          };
          this.#metadataFiles.push(this.#metadata);
        }
        this.#pending = undefined;
        pending.resolve({ raw: payload, value: row });
      } else if (tag === 2) {
        requireRecovery(this.#collector && !this.#bulkComplete, 'Unsolicited original collector stream');
        this.#bulkBytes += payload.length;
        requireRecovery(this.#bulkBytes <= COLD_WIRE_LIMIT, 'Original collector lifetime bound');
        this.#collector.push(payload);
        this.#bulk.push(payload);
        this.#bulkQueued += payload.length;
        if (this.#collector.complete) this.#bulkComplete = true;
      } else if (tag === 5 || tag === 6) {
        const metadata = this.#metadata;
        requireRecovery(metadata && !metadata.complete && !metadata.consumed, 'Unsolicited original native sidecar');
        if (tag === 5) {
          requireRecovery(
            payload.length >= 9 && payload.length <= 65544 && payload.readBigUInt64BE() === BigInt(metadata.received),
            'Exact sidecar chunk/offset'
          );
          const bytes = Buffer.from(payload.subarray(8));
          metadata.received += bytes.length;
          requireRecovery(metadata.received <= metadata.bytes, 'Sidecar total cap');
          metadata.hash.update(bytes);
          metadata.queue.push(bytes);
          metadata.queued += bytes.length;
        } else {
          const end = coldJson(payload, ['sequence', 'bytes', 'sha256']);
          requireRecovery(
            payload.length <= 256 &&
              end.sequence === metadata.sequence &&
              end.bytes === String(metadata.bytes) &&
              end.sha256 === metadata.sha256 &&
              metadata.received === metadata.bytes,
            'Exact sidecar END'
          );
          metadata.complete = true;
        }
      } else {
        requireRecovery(false, 'Unexpected original Q frame');
      }
      this.notify();
    }
    if (this.#bulkQueued >= COLD_FRAME_LIMIT || (this.#metadata?.queued ?? 0) >= COLD_FRAME_LIMIT)
      this.#stdout?.pause();
  }

  private expect(phase: string): Promise<ColdResponse> {
    this.usable();
    requireRecovery(!this.#pending && this.#sequence < 128, 'Original Q request pending/control cap');
    return new Promise((resolve) => {
      this.#pending = { phase, sequence: this.#sequence++, resolve };
    });
  }

  private async request(phase: string, fields: Record<string, unknown> = {}): Promise<ColdResponse> {
    const sequence = this.#sequence,
      response = this.expect(phase),
      raw = coldCanonical({
        version: 2,
        phase,
        sequence,
        operationId: this.input.selection.instruction.operationId,
        claimSha256: this.#claim.sha256,
        ...fields
      });
    requireRecovery(raw.length < COLD_CONTROL_LIMIT, 'Original Q command cap');
    await this.write(coldPacket(1, raw));
    return response;
  }

  private async write(bytes: Buffer) {
    this.usable();
    requireRecovery(this.#stdin && !this.#writing, 'One actual original write');
    const stream = this.#stdin;
    const writing = new Promise<void>((resolve, reject) => {
      try {
        stream.write(bytes, (error) => (error ? reject(error) : resolve()));
      } catch (error) {
        reject(error);
      }
    });
    this.#writing = writing;
    try {
      await writing;
      this.#writing = undefined;
      this.usable();
    } catch (error) {
      return this.hold(error);
    }
  }

  /** Original private closure only. No caller result/END label is accepted. */
  assertOriginalClosedFor(loan: RecoveryOriginalCurrentSourceQ): void {
    requireRecovery(
      this.loan === loan &&
        this.#closed &&
        !this.#first &&
        this.#spawnEntered &&
        this.#child &&
        this.#closeEntered &&
        this.#stdinEnded &&
        this.#closure?.code === 0 &&
        this.#closure.signal === null &&
        this.#ended.size === 2 &&
        !this.#pending &&
        !this.#writing &&
        this.#buffer.length === 0 &&
        this.#collectEntered &&
        this.#consumerEnd &&
        this.#bulkComplete &&
        this.#bulkConsumed &&
        this.#collector?.complete &&
        this.#metadataFiles.every((row) => row.complete && row.consumed && row.writerClosed && row.readerClosed),
      'SAME actual original Q/native/process/pipes/metadata closure required'
    );
  }

  private changed(): Promise<void> {
    this.usable();
    return new Promise((resolve) => this.#changes.add(resolve));
  }

  private notify() {
    for (const change of this.#changes) {
      change();
    }
    this.#changes.clear();
  }

  private fail(error: unknown) {
    this.#first ??= { actual: error };
    retainedSourceSessions.add(this);
    this.notify();
  }

  private hold(error: unknown): Promise<never> {
    this.fail(error);
    return new Promise<never>(() => {});
  }
}

function sameIdentity(a: BigIntStats, b: BigIntStats) {
  requireRecovery(
    ['dev', 'ino', 'size', 'ctimeNs', 'mtimeNs', 'mode', 'nlink', 'uid', 'gid'].every(
      (key) => a[key as keyof BigIntStats] === b[key as keyof BigIntStats]
    ),
    'Original native file identity changed'
  );
}

const originalCurrentQClosed = HyperVColdOriginalCollectorSession.prototype.assertOriginalClosedFor;
export function assertOriginalCurrentQSessionClosed(
  session: HyperVColdOriginalCollectorSession,
  loan: RecoveryOriginalCurrentSourceQ
): void {
  originalCurrentQClosed.call(session, loan);
}
// These are fixed original production owners, not overridable transport callbacks.
Object.freeze(HyperVColdOriginalCollectorSession.prototype);
Object.freeze(HyperVColdOriginalCollectorSession);
