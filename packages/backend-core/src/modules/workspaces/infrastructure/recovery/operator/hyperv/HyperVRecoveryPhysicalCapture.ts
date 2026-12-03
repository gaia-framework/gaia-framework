import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import childProcesses, { type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { requireRecovery, digest, type RecoveryRecordReference } from '../catalog/RecoveryCoordinator.js';
import { deploymentRecord, deploymentDigest, recoveryDeploymentDigest } from '../deployment/RecoveryDeploymentPlan.js';
import {
  bindRecoveryDirectory,
  createRecoveryChildDirectory,
  createRecoveryFile,
  assertRecoveryDirectory,
  bindPrivateFile,
  sameFile,
  writeAll,
  type RecoveryHeldDirectory,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';
import {
  parseRecoveryExecutionPhysicalManifest,
  parsePhysicalExportFileInternal,
  parsePhysicalOriginalDiskInternal,
  parsePhysicalOriginalVmHeaderInternal,
  type RecoveryExecutionPhysicalManifest,
  type RecoveryPhysicalFile,
  type RecoveryPhysicalOriginalVm,
  type RecoveryPhysicalOriginalDisk
} from '../bundle/RecoveryPhysicalBundle.js';
import {
  HyperVRecoveryDeploymentFence,
  assertOriginalCurrentExecutionFence,
  executionCaptureBinding
} from './HyperVRecoveryDeploymentFence.js';
import {
  assertOriginalCurrentColdCaptureCatalog,
  readOriginalCurrentColdCapture,
  type RecoveryOriginalCurrentColdCapture,
  type RecoveryCurrentColdCaptureSelection
} from '../deployment/RecoveryDeploymentHost.js';
import type { RecoveryAzureColdControl } from '../azure/RecoveryAzureColdControl.js';
import type { RecoveryCatalogFiles } from '../catalog/RecoveryCatalogFiles.js';
export interface HyperVRecoveryExportStatus {
  exportReference: string;
  bindingSha256: string;
  exportEffectSha256: string;
  readerScriptSha256: string;
  state: 'running' | 'completed';
  capturedAt: string;
  inventorySha256: string;
  entryCount: number;
  totalBytes: string;
}
export interface HyperVRecoveryExportPage {
  status: HyperVRecoveryExportStatus;
  page: number;
  rows: string[];
}
export interface HyperVRecoveryOriginalExportControl {
  readonly selectionSha256: string;
  readonly readerScriptSha256: string;
  originalSourceCounts(): { sourceCount: number; diskCount: number };
  assertOriginal(): Promise<void>;
  assertTransport(): Promise<void>;
  originalReaderArguments(): readonly string[];
  beginExport(): Promise<HyperVRecoveryExportStatus>;
  observeExport(): Promise<HyperVRecoveryExportStatus>;
  inventoryPage(page: number): Promise<HyperVRecoveryExportPage>;
  completeExport(manifestSha256: string): Promise<void>;
  retainUnknown(): void;
}
interface InventoryRow {
  file: RecoveryPhysicalFile;
  originalVm: Omit<RecoveryPhysicalOriginalVm, 'disks'>;
  originalDisk: RecoveryPhysicalOriginalDisk | null;
  components: 'machine-data'[];
}
interface HeldCopy {
  file: FileHandle;
  name: string;
  original?: RecoveryBoundFile;
}
export interface RecoveryHeldExecutionPhysicalExport {
  readonly manifest: Readonly<RecoveryExecutionPhysicalManifest>;
  readonly files: ReadonlyMap<number, FileHandle>;
}
const originalExecutionExports = new WeakMap<
  RecoveryHeldExecutionPhysicalExport,
  {
    owner: HyperVRecoveryPhysicalCapture;
    scope: RecoveryOriginalCurrentColdCapture;
    control: RecoveryAzureColdControl;
    live: boolean;
  }
>();
export class HyperVRecoveryPhysicalCaptureUncertainError extends Error {
  readonly outcome = 'unknown' as const;
  readonly retryAllowed = false;

  constructor(readonly retainedOwner: HyperVRecoveryPhysicalCapture) {
    super('Original physical execution export uncertain; retain original child, pipes, file and source denial');
  }
}

export class HyperVRecoveryPhysicalCapture {
  private entered = false;
  private refused = false;
  private failure?: HyperVRecoveryPhysicalCaptureUncertainError;
  private work?: Promise<unknown>;
  #consumedResult?: { actual: unknown };
  private parent?: RecoveryHeldDirectory;
  private directory?: RecoveryHeldDirectory;
  private pendingFile?: FileHandle;
  private receipt?: FileHandle;
  private currentReader?: PhysicalExportReader;
  private readonly readers: PhysicalExportReader[] = [];
  private readonly copies: HeldCopy[] = [];
  private originalStatus?: HyperVRecoveryExportStatus;
  private readonly rows: InventoryRow[] = [];
  private originalPort?: HyperVRecoveryOriginalExportControl;

  private constructor(
    private readonly fence: HyperVRecoveryDeploymentFence,
    private readonly scope: RecoveryOriginalCurrentColdCapture,
    private readonly controlOwner: RecoveryAzureColdControl,
    private readonly catalog: RecoveryCatalogFiles,
    private readonly selection: RecoveryCurrentColdCaptureSelection,
    private readonly claim: Readonly<RecoveryRecordReference>,
    private readonly deadline: number
  ) {}

  static async prepareOriginal(
    fence: HyperVRecoveryDeploymentFence,
    scope: RecoveryOriginalCurrentColdCapture,
    control: RecoveryAzureColdControl,
    catalog: RecoveryCatalogFiles,
    selection: RecoveryCurrentColdCaptureSelection,
    claim: Readonly<RecoveryRecordReference>,
    deadline: number
  ): Promise<HyperVRecoveryPhysicalCapture> {
    assertOriginalCurrentExecutionFence(fence);
    await assertOriginalCurrentColdCaptureCatalog(scope, control, catalog);
    const same = await readOriginalCurrentColdCapture(scope, control);
    requireRecovery(same === selection, 'Same actual current capture selection');
    return new HyperVRecoveryPhysicalCapture(fence, scope, control, catalog, selection, claim, deadline);
  }

  withOriginalExport<T>(use: (exported: RecoveryHeldExecutionPhysicalExport) => Promise<T>): Promise<T> {
    requireRecovery(!this.entered && !this.refused, 'Physical execution export is once-only');
    this.entered = true;
    const actual = this.fence.withOriginalExportControl(async (port) => {
      this.originalPort = port;
      return this.exportStage(use);
    });
    this.work = actual;
    return actual.then(
      (value) => {
        this.#consumedResult = { actual: value };
        this.work = undefined;
        return value;
      },
      () => {
        throw this.fail();
      }
    );
  }

  private port(): HyperVRecoveryOriginalExportControl {
    requireRecovery(this.originalPort && !this.refused, 'Same original current native export port');
    return this.originalPort;
  }

  async assertOriginal(): Promise<void> {
    this.usable();
    assertOriginalCurrentExecutionFence(this.fence);
    await assertOriginalCurrentColdCaptureCatalog(this.scope, this.controlOwner, this.catalog);
    await this.port().assertOriginal();
    await this.assertLocalCopies();
  }

  private async exportStage<T>(use: (exported: RecoveryHeldExecutionPhysicalExport) => Promise<T>): Promise<T> {
    const status = await this.completedExport();
    await this.readInventory(status);
    const manifest = this.manifest(status);

    const parent = this.selection.instruction.execution.transferDirectory;
    this.parent = await bindRecoveryDirectory(parent.path);
    requireRecovery(
      this.parent.original.dev.toString() === parent.device && this.parent.original.ino.toString() === parent.inode,
      'Same private original transfer parent'
    );
    this.directory = await createRecoveryChildDirectory(
      this.parent,
      'physical-export-' + this.selection.instruction.operationId
    );
    await this.parent.file.sync();

    const files = new Map<number, FileHandle>();
    for (const entry of manifest.files) {
      const file = await this.copyExportFile(this.directory, status, entry);
      files.set(entry.ordinal, file);
    }

    await this.assertOriginal();
    await this.writeReceipt(manifest);
    await this.port().completeExport(recoveryDeploymentDigest(manifest));

    const exported: RecoveryHeldExecutionPhysicalExport = Object.freeze({ manifest: Object.freeze(manifest), files });
    const original = { owner: this, scope: this.scope, control: this.controlOwner, live: true };
    originalExecutionExports.set(exported, original);
    const result = await use(exported);
    await this.assertOriginal();
    original.live = false;

    for (const copy of this.copies) await copy.file.close();
    if (this.receipt) await this.receipt.close();
    await this.directory.file.close();
    await this.parent.file.close();
    return result;
  }

  private async completedExport(): Promise<HyperVRecoveryExportStatus> {
    const deadline = Math.min(this.deadline, performance.now() + 3_600_000);
    await this.assertOriginal();
    let status = await this.port().beginExport();
    let observations = 0;
    while (status.state === 'running') {
      requireRecovery(
        ++observations <= 61 && performance.now() + 60_000 < deadline,
        'Original export exceeded finite observation budget'
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 60_000));
      this.usable();
      status = await this.port().observeExport();
    }

    this.originalStatus = structuredClone(status);
    this.requireStatus(status);
    return status;
  }

  private async copyExportFile(
    directory: RecoveryHeldDirectory,
    status: HyperVRecoveryExportStatus,
    entry: RecoveryPhysicalFile
  ): Promise<FileHandle> {
    this.usable();
    await this.port().assertTransport();
    await this.assertLocalCopies();
    const name = String(entry.ordinal) + '.export';
    const file = await createRecoveryFile(directory, name);
    this.pendingFile = file;
    const copy: HeldCopy = { file, name };
    this.copies.push(copy);
    this.pendingFile = undefined;

    const reader = new PhysicalExportReader(this.port(), status, entry, file, this.deadline);
    this.currentReader = reader;
    this.readers.push(reader);
    await reader.run();
    this.currentReader = undefined;

    await file.sync();
    copy.original = await bindPrivateFile(file, { bytes: entry.bytes, sha256: entry.sha256 });
    return file;
  }

  private manifest(status: HyperVRecoveryExportStatus): RecoveryExecutionPhysicalManifest {
    const i = this.selection.instruction,
      expected = i.execution.vm;
    const originals: RecoveryPhysicalOriginalVm[] = [];
    for (const row of this.rows) {
      let vm = originals.find((v) => v.id === row.originalVm.id);
      if (!vm) {
        vm = { ...row.originalVm, disks: [] };
        originals.push(vm);
      }
      requireRecovery(
        vm.configurationId === row.originalVm.configurationId && vm.creationTime === row.originalVm.creationTime,
        'Original VM row changed'
      );
      if (row.originalDisk) vm.disks.push(row.originalDisk);
    }
    requireRecovery(
      originals.length === 1 &&
        originals[0].id === expected.id &&
        originals[0].configurationId === expected.configurationId &&
        originals[0].creationTime === expected.creationTime,
      'Exactly dedicated original execution VM'
    );
    const ids = this.rows
      .filter((r) => r.components.includes('machine-data'))
      .map((r) => r.file.sourceDiskFileId)
      .sort(compareOrdinalStrings);
    const manifest = parseRecoveryExecutionPhysicalManifest({
      format: 'gaia-current-execution-source-export',
      version: 1,
      operationId: i.operationId,
      instructionSha256: this.selection.instructionSha256,
      nativeSelectionSha256: i.execution.host.selectionSha256,
      hostUuid: i.execution.host.hostUuid,
      sourceOriginalSha256: i.execution.host.originalSha256,
      sourceIdentitySha256: recoveryDeploymentDigest(i.execution.source),
      bindingSha256: executionCaptureBinding(this.selection),
      exclusionSha256: this.fence.originalExclusionEvidenceDigest(),
      capturedAt: status.capturedAt,
      consistency: 'crash-consistent',
      original: originals[0],
      coverage: { component: 'machine-data', vmId: expected.id, diskFileIds: ids },
      files: this.rows.map((r) => r.file)
    });
    const counts = this.port().originalSourceCounts();
    requireRecovery(
      counts.sourceCount === 1 &&
        counts.diskCount === manifest.original.disks.length &&
        manifest.files.reduce((sum, f) => sum + f.bytes, 0).toString() === status.totalBytes,
      'Complete original execution file/disk/byte census'
    );
    return manifest;
  }

  private fail(): HyperVRecoveryPhysicalCaptureUncertainError {
    this.refused = true;
    this.failure ??= new HyperVRecoveryPhysicalCaptureUncertainError(this);
    try {
      this.originalPort?.retainUnknown();
    } catch {
      /* Original child/pipes/files stay on this retained owner. */
    }
    return this.failure;
  }

  assertOriginalConsumedResult(actual: unknown): void {
    requireRecovery(
      !this.refused && this.work === undefined && this.#consumedResult && this.#consumedResult.actual === actual,
      'Same completed original export consumer result required'
    );
  }

  private async assertLocalCopies(): Promise<void> {
    if (this.parent) await assertRecoveryDirectory(this.parent);
    if (this.directory) await assertRecoveryDirectory(this.directory);
    for (const copy of this.copies) if (copy.original) await sameFile(copy.file, copy.original.stat);
  }

  private async readInventory(status: HyperVRecoveryExportStatus): Promise<void> {
    const hash = createHash('sha256'),
      pages = Math.ceil(status.entryCount / 8);
    requireRecovery(pages > 0 && pages <= 32, 'Original inventory page count differs');
    for (let page = 0; page < pages; page++) {
      this.usable();
      const value = await this.port().inventoryPage(page);
      this.requireStatus(value.status);
      requireRecovery(
        value.page === page &&
          digest(value.status) === digest(status) &&
          value.rows.length === Math.min(8, status.entryCount - page * 8),
        'Original inventory page differs'
      );
      for (const encoded of value.rows) {
        requireRecovery(
          Buffer.byteLength(JSON.stringify(encoded)) + 1 <= 1792,
          'Original inventory row wire bound exceeded'
        );
        const bytes = Buffer.from(encoded, 'base64');
        requireRecovery(bytes.toString('base64') === encoded, 'Noncanonical inventory row');
        const length = Buffer.alloc(4);
        length.writeUInt32BE(bytes.length);
        hash.update(length);
        hash.update(bytes);
        const input: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        this.rows.push(parseRow(input));
      }
    }
    requireRecovery(
      this.rows.length === status.entryCount && hash.digest('hex') === status.inventorySha256,
      'Original inventory bytes differ'
    );
  }

  private requireStatus(status: HyperVRecoveryExportStatus): void {
    requireRecovery(
      status.state === 'completed' &&
        status.exportReference === this.selection.instruction.execution.exportReference &&
        status.bindingSha256 === executionCaptureBinding(this.selection) &&
        status.exportEffectSha256 === this.originalStatus?.exportEffectSha256 &&
        status.readerScriptSha256 === this.port().readerScriptSha256,
      'Original completed export differs'
    );
    requireRecovery(
      Number.isSafeInteger(status.entryCount) && status.entryCount > 0 && status.entryCount <= 256,
      'Original export membership bound exceeded'
    );
    deploymentDigest(status.inventorySha256);
  }

  private async writeReceipt(manifest: RecoveryExecutionPhysicalManifest): Promise<void> {
    requireRecovery(this.directory, 'Actual original private export receipt directory required');
    const file = await createRecoveryFile(this.directory, 'export-observed.json');
    this.pendingFile = file;
    this.receipt = file;
    this.pendingFile = undefined;
    await writeAll(
      file,
      Buffer.from(
        JSON.stringify({
          version: 1,
          selectionSha256: this.port().selectionSha256,
          claim: this.claim,
          originalStatus: this.originalStatus,
          manifest
        }) + '\n'
      )
    );
    await file.sync();
    await this.directory.file.sync();
  }

  private usable(): void {
    requireRecovery(
      !this.refused && performance.now() < this.deadline,
      'Original physical capture refused or deadline exceeded'
    );
  }
}

function parseRow(input: unknown): InventoryRow {
  const value = deploymentRecord(input, ['file', 'originalVm', 'originalDisk', 'components']),
    file = parsePhysicalExportFileInternal(value.file),
    originalVm = parsePhysicalOriginalVmHeaderInternal(value.originalVm);
  requireRecovery(
    file.sourceVmId === originalVm.id && Array.isArray(value.components),
    'Original execution row association'
  );
  const components = value.components.map((value) => {
    requireRecovery(value === 'machine-data', 'No fictitious native backend component');
    return value;
  });
  requireRecovery(new Set(components).size === components.length, 'Duplicate physical domain');
  const originalDisk = value.originalDisk === null ? null : parsePhysicalOriginalDiskInternal(value.originalDisk);
  requireRecovery(
    file.kind === 'disk'
      ? originalDisk !== null && originalDisk.fileId === file.sourceDiskFileId && components.length === 1
      : originalDisk === null && components.length === 0,
    'Every execution disk and only disk rows require machine-data coverage'
  );
  return { file, originalVm, originalDisk, components };
}

export async function assertOriginalCurrentExecutionExport(
  exported: RecoveryHeldExecutionPhysicalExport,
  scope: RecoveryOriginalCurrentColdCapture,
  control: RecoveryAzureColdControl
): Promise<void> {
  const original = originalExecutionExports.get(exported);
  requireRecovery(
    original && original.live && original.scope === scope && original.control === control,
    'SAME live original execution export before fields/methods'
  );
  await original.owner.assertOriginal();
}

/** One owned fixed binary-reader process. Failure never kills/destroys/retries/adopts/disposes live work. */
class PhysicalExportReader {
  private child?: ChildProcess;
  private stdout?: ChildProcess['stdout'];
  private stderr?: ChildProcess['stderr'];
  private stdin?: ChildProcess['stdin'];
  private attempted = false;
  private written = false;
  private inputEnded = false;
  private refused = false;
  private closed?: { code: number | null; signal: NodeJS.Signals | null };
  private readonly ended = new Set<'stdout' | 'stderr'>();
  private firstError?: { actual: unknown };
  private stderrBytes = 0;
  private activeWrite?: Promise<void>;
  private inputBytes?: Buffer;
  private inputWrite?: Promise<void>;
  private inputEnd?: Promise<void>;
  private readonly waiters = new Set<() => void>();
  private readonly decoder: HyperVExportFrameDecoder;

  constructor(
    private readonly control: HyperVRecoveryOriginalExportControl,
    private readonly status: HyperVRecoveryExportStatus,
    private readonly entry: RecoveryPhysicalFile,
    private readonly file: FileHandle,
    private readonly deadline: number
  ) {
    this.decoder = new HyperVExportFrameDecoder(control.selectionSha256, status, entry, file);
  }

  async run(): Promise<void> {
    await this.control.assertTransport();
    requireRecovery(!this.attempted, 'Physical reader cannot be reissued');
    this.attempted = true;
    try {
      const actual = childProcesses.spawn('/usr/bin/ssh', [...this.control.originalReaderArguments()], {
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C', HOME: '/nonexistent', SSH_AUTH_SOCK: '' }
      });
      this.child = actual;
      this.acquirePipes(actual);
      this.installObservers(actual);
      if (!this.refused) this.sendInput();
    } catch (error) {
      this.fail(error);
    }
    await this.settlement();
    requireRecovery(
      !this.refused && this.closed?.code === 0 && this.closed.signal === null && this.written && this.inputEnded,
      'Original physical reader refused'
    );
    this.decoder.finish();
    await this.control.assertTransport();
  }

  custodyObservation() {
    return {
      attempted: this.attempted,
      childRetained: this.child !== undefined,
      stdinRetained: this.stdin !== undefined,
      stdoutRetained: this.stdout !== undefined,
      stderrRetained: this.stderr !== undefined,
      closed: this.closed,
      outputEof: this.ended.has('stdout'),
      errorEof: this.ended.has('stderr'),
      activeWriteRetained: this.activeWrite !== undefined,
      inputBytesRetained: this.inputBytes !== undefined,
      inputWriteRetained: this.inputWrite !== undefined,
      inputEndRetained: this.inputEnd !== undefined,
      refused: this.refused,
      firstErrorRetained: this.firstError !== undefined
    };
  }

  private acquirePipes(child: ChildProcess): void {
    this.observe(() => {
      this.stdin = child.stdin;
      requireRecovery(this.stdin !== null, 'Original reader input absent');
    });
    this.observe(() => {
      this.stdout = child.stdout;
      requireRecovery(this.stdout !== null, 'Original reader output absent');
    });
    this.observe(() => {
      this.stderr = child.stderr;
      requireRecovery(this.stderr !== null, 'Original reader error pipe absent');
    });
  }

  private observe(install: () => void): void {
    try {
      install();
    } catch (error) {
      this.fail(error);
    }
  }

  private installObservers(child: ChildProcess): void {
    this.observe(() => {
      child.on('error', (error) => this.fail(error));
    });
    this.observe(() => {
      child.on('close', (code, signal) => {
        this.closed = { code, signal };
        this.changed();
      });
    });
    for (const name of ['stdout', 'stderr'] as const) {
      const stream = this[name];
      if (!stream) continue;
      this.observe(() => {
        stream.on('error', (error) => this.fail(error));
      });
      this.observe(() => {
        stream.on('end', () => {
          this.ended.add(name);
          this.changed();
        });
      });
      this.observe(() => {
        stream.on('data', (bytes: Buffer) => this.consume(name, bytes));
      });
      this.observe(() => {
        stream.resume();
      });
    }
    if (this.stdin)
      this.observe(() => {
        this.stdin!.on('error', (error) => this.fail(error));
      });
  }

  private sendInput(): void {
    requireRecovery(this.stdin, 'Original reader input absent');
    const bytes = Buffer.from(
      JSON.stringify({
        version: 1,
        selectionSha256: this.control.selectionSha256,
        exportReference: this.status.exportReference,
        exportEffectSha256: this.status.exportEffectSha256,
        inventorySha256: this.status.inventorySha256,
        ordinal: this.entry.ordinal,
        readerScriptSha256: this.status.readerScriptSha256
      }) + '\n'
    );
    this.inputBytes = bytes;
    let wrote!: () => void, writeFailed!: (error: Error) => void, ended!: () => void;
    this.inputWrite = new Promise<void>((resolve, reject) => {
      wrote = resolve;
      writeFailed = reject;
    });
    this.inputEnd = new Promise<void>((resolve) => {
      ended = resolve;
    });
    void this.inputWrite.catch((error) => this.fail(error));
    this.stdin.write(bytes, (error) => {
      if (error) {
        writeFailed(error);
        this.fail(error);
      } else {
        this.written = true;
        wrote();
      }
      this.changed();
    });
    this.stdin.end(() => {
      this.inputEnded = true;
      ended();
      this.changed();
    });
  }

  private consume(name: 'stdout' | 'stderr', bytes: Buffer): void {
    try {
      requireRecovery(Buffer.isBuffer(bytes), 'Physical reader emitted text');
      if (name === 'stderr') {
        this.stderrBytes = Math.min(8193, this.stderrBytes + bytes.length);
        if (bytes.length > 0) {
          this.fail(new Error('Physical reader stderr refused'));
        }
        return;
      }
      if (this.refused) return;
      this.stdout?.pause();
      requireRecovery(!this.activeWrite, 'Concurrent physical payload write refused');
      const actual = this.decoder.consume(bytes);
      this.activeWrite = actual;
      void actual.then(
        () => {
          this.activeWrite = undefined;
          this.resume('stdout');
          this.changed();
        },
        (error) => {
          this.activeWrite = undefined;
          this.fail(error);
          this.resume('stdout');
          this.changed();
        }
      );
    } catch (error) {
      this.fail(error);
      this.resume('stdout');
    }
  }

  private async settlement(): Promise<void> {
    const remaining = Math.max(0, this.deadline - performance.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    await new Promise<void>((resolve) => {
      const inspect = () => {
        if (
          (this.closed && this.ended.size === 2 && !this.activeWrite && this.written && this.inputEnded) ||
          this.refused
        ) {
          this.waiters.delete(inspect);
          if (timer) {
            clearTimeout(timer);
          }
          resolve();
        }
      };
      this.waiters.add(inspect);
      timer = setTimeout(() => {
        this.fail(new Error('Original physical reader deadline exceeded'));
      }, remaining);
      inspect();
    });
    // On uncertainty return an error to the original owner, retaining all actual objects/work.
  }

  private changed(): void {
    for (const inspect of this.waiters) inspect();
  }

  private fail(error: unknown): void {
    this.firstError ??= { actual: error };
    this.refused = true;
    try {
      this.control.retainUnknown();
    } catch {
      /* Original process/pipes/file remain on this retained owner. */
    }
    this.resume('stdout');
    this.resume('stderr');
    this.changed();
  }

  private resume(name: 'stdout' | 'stderr'): void {
    try {
      this[name]?.resume();
    } catch (error) {
      this.firstError ??= { actual: error };
      this.refused = true;
    }
  }
}

export { PhysicalExportReader as HyperVPhysicalExportReaderInternal };

/** The fixed root/native header grammar. Decode isolated string/number tokens only:
 * whole-object JSON.parse would discard decoded duplicates before closed-key checks.
 */
function decodePhysicalFrameHeader(text: string): Record<string, unknown> {
  let offset = 0;
  function whitespace(): void {
    while (offset < text.length && /[ \t\r\n]/.test(text.charAt(offset))) offset++;
  }
  function token(character: string): void {
    whitespace();
    requireRecovery(text.charAt(offset) === character, 'Invalid physical header delimiter');
    offset++;
  }
  function string(): string {
    whitespace();
    requireRecovery(text.charAt(offset) === '"', 'Physical header string required');
    const start = offset++;
    while (offset < text.length) {
      const character = text.charAt(offset++);
      if (character === '\\') {
        offset++;
        continue;
      }
      if (character === '"') {
        const value: unknown = JSON.parse(text.slice(start, offset));
        if (typeof value !== 'string') throw new Error('Physical header string required');
        return value;
      }
    }
    throw new Error('Unterminated physical header string');
  }
  function number(): number {
    whitespace();
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(offset));
    if (match === null) throw new Error('Physical header number required');
    offset += match[0].length;
    const value: unknown = JSON.parse(match[0]);
    if (typeof value !== 'number') throw new Error('Physical header number required');
    return value;
  }
  function object(native: boolean): Record<string, unknown> {
    const fields: readonly string[] = native
      ? ['volume', 'fileId', 'created']
      : [
          'version',
          'selectionSha256',
          'exportEffectSha256',
          'inventorySha256',
          'ordinal',
          'bytes',
          'sha256',
          'nativeFileIdentity'
        ];
    const seen = new Set<string>(),
      row: Record<string, unknown> = {};
    token('{');
    whitespace();
    while (text.charAt(offset) !== '}') {
      if (seen.size > 0) token(',');
      const key = string();
      requireRecovery(fields.includes(key) && !seen.has(key), 'Unknown or duplicate decoded physical header key');
      seen.add(key);
      token(':');
      if (!native && key === 'nativeFileIdentity') row[key] = object(true);
      else if (!native && (key === 'version' || key === 'ordinal')) row[key] = number();
      else row[key] = string();
      whitespace();
    }
    token('}');
    requireRecovery(seen.size === fields.length, 'Incomplete physical header fields');
    return row;
  }
  const result = object(false);
  whitespace();
  requireRecovery(offset === text.length, 'Trailing physical header data');
  return result;
}

/** Raw bytes only; independent tests use real test-owned FileHandles, never text payload encoding. */
export class HyperVExportFrameDecoder {
  private prefix = Buffer.alloc(0);
  private header = false;
  private bytes = 0;
  private readonly hash = createHash('sha256');
  private finished = false;

  constructor(
    private readonly selectionSha256: string,
    private readonly status: HyperVRecoveryExportStatus,
    private readonly entry: RecoveryPhysicalFile,
    private readonly file: FileHandle
  ) {}

  async consume(chunk: Buffer): Promise<void> {
    requireRecovery(!this.finished && Buffer.isBuffer(chunk), 'Original raw reader bytes required');
    let offset = 0;
    while (!this.header && offset < chunk.length) {
      const wanted = this.prefix.length < 12 ? 12 : 12 + this.prefix.readUInt32BE(8);
      requireRecovery(wanted <= 16396, 'Physical binary header exceeds bound');
      const size = Math.min(wanted - this.prefix.length, chunk.length - offset);
      this.prefix = Buffer.concat([this.prefix, chunk.subarray(offset, offset + size)]);
      offset += size;
      if (this.prefix.length >= 12) {
        requireRecovery(this.prefix.subarray(0, 8).equals(Buffer.from('GAIAHVE1')), 'Wrong physical binary magic');
        const length = this.prefix.readUInt32BE(8);
        requireRecovery(length > 0 && length <= 16384, 'Invalid binary header length');
        if (this.prefix.length === length + 12) {
          this.verifyHeader(this.prefix.subarray(12));
          this.header = true;
          this.prefix = Buffer.alloc(0);
        }
      }
    }
    if (offset < chunk.length) {
      for (let position = offset; position < chunk.length; position += 65536) {
        const value = chunk.subarray(position, Math.min(position + 65536, chunk.length));
        this.bytes += value.length;
        requireRecovery(this.bytes <= this.entry.bytes, 'Extra physical binary bytes');
        await writeAll(this.file, value);
        this.hash.update(value);
      }
    }
  }

  private verifyHeader(bytes: Buffer): void {
    const input = decodePhysicalFrameHeader(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const row = deploymentRecord(input, [
      'version',
      'selectionSha256',
      'exportEffectSha256',
      'inventorySha256',
      'ordinal',
      'bytes',
      'sha256',
      'nativeFileIdentity'
    ]);
    requireRecovery(
      row.version === 1 &&
        row.selectionSha256 === this.selectionSha256 &&
        row.exportEffectSha256 === this.status.exportEffectSha256 &&
        row.inventorySha256 === this.status.inventorySha256 &&
        row.ordinal === this.entry.ordinal &&
        row.bytes === String(this.entry.bytes) &&
        row.sha256 === this.entry.sha256,
      'Original physical reader header differs'
    );
    const identity = deploymentRecord(row.nativeFileIdentity, ['volume', 'fileId', 'created']);
    for (const name of ['volume', 'fileId', 'created'] as const)
      requireRecovery(
        identity[name] === this.entry.nativeFileIdentity[name],
        'Original binary native identity differs'
      );
  }

  finish(): void {
    requireRecovery(
      !this.finished && this.header && this.bytes === this.entry.bytes && this.hash.digest('hex') === this.entry.sha256,
      'Truncated or changed physical payload'
    );
    this.finished = true;
  }
}
