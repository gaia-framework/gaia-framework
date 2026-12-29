import childProcesses, { type ChildProcess } from 'node:child_process';
import { constants, type BigIntStats } from 'node:fs';
import { open, lstat, type FileHandle } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { requireRecovery, type RecoveryRecordReference } from '../catalog/RecoveryCoordinator.js';
import {
  deploymentRecord,
  deploymentDigest,
  deploymentText,
  recoveryDeploymentDigest
} from '../deployment/RecoveryDeploymentPlan.js';
import {
  bindRecoveryDirectory,
  assertRecoveryDirectory,
  bindPrivateFile,
  assertBoundPrivateFile,
  readAt,
  type RecoveryHeldDirectory,
  type RecoveryBoundFile
} from '../bundle/RecoveryPrivateFiles.js';
import {
  assertOriginalCurrentColdCaptureCatalog,
  readOriginalCurrentColdCapture,
  type RecoveryOriginalCurrentColdCapture,
  type RecoveryCurrentColdCaptureSelection
} from '../deployment/RecoveryDeploymentHost.js';
import type { RecoveryAzureColdControl } from '../azure/RecoveryAzureColdControl.js';
import { RecoveryCatalogFiles, type CurrentCaptureEffect } from '../catalog/RecoveryCatalogFiles.js';
import {
  HyperVRecoveryPhysicalCapture,
  type HyperVRecoveryOriginalExportControl,
  type HyperVRecoveryExportStatus,
  type RecoveryHeldExecutionPhysicalExport
} from './HyperVRecoveryPhysicalCapture.js';
const COMMAND =
  String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -File C:\ProgramData\GAIA\Recovery\Protect-HyperVRecoveryDeployment.ps1 -ExecutionCapture`;
const READER_COMMAND =
  String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -NoLogo -NoProfile -NonInteractive -File C:\ProgramData\GAIA\Recovery\Read-HyperVRecoveryExport.ps1 -Run`;
const LIMIT = 1024 ** 2,
  LINE_LIMIT = 32768,
  REQUEST_LIMIT = 128,
  DEADLINE_MS = 30000;
type Operation =
  'hello' | 'observe' | 'exclude' | 'assert' | 'close' | 'begin-export' | 'observe-export' | 'export-inventory';
interface HostBinding {
  host: string;
  port: number;
  user: string;
  hostKeyAlias: string;
  hostUuid: string;
  principalSid: string;
  scriptSha256: string;
  topologySha256: string;
  originalSha256: string;
  selectionSha256: string;
  sshSha256: string;
  credentialPath: string;
  knownHostsPath: string;
  knownHostsSha256: string;
  receiptDirectory: string;
  physicalCapture: { readerScriptSha256: string; topologyTemplateSha256: string };
}
interface Reply {
  version: 1;
  sequence: number;
  operation: Operation;
  requestSha256: string;
  hostUuid: string;
  principalSid: string;
  scriptSha256: string;
  topologySha256: string;
  originalSha256: string;
  selectionSha256: string;
  phase: 'observed' | 'excluded' | 'closed';
  sourceCount: number;
  diskCount: number;
  nicCount: number;
  offCount: number;
  disconnectedCount: number;
  automaticStartDeniedCount: number;
  physicalTopologyTemplateSha256: string;
  executionSource: unknown;
  capture?: HyperVRecoveryExportStatus;
  page?: number;
  rows?: string[];
}
interface PendingRequest {
  sequence: number;
  operation: Operation;
  requestSha256: string;
  resolve(value: Reply): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
  deadline: number;
  written: boolean;
  reply?: Reply;
}
interface HeldFile {
  path: string;
  file: FileHandle;
  original: RecoveryBoundFile;
}
interface OpeningFile {
  path: string;
  file: FileHandle;
  before: BigIntStats;
}
const originalFences = new WeakSet<HyperVRecoveryDeploymentFence>(),
  retainedFences = new Set<HyperVRecoveryDeploymentFence>();
const originalMint = Symbol('original-current-execution-source-fence');
export class HyperVRecoveryFenceUncertainError extends Error {
  readonly outcome = 'unknown' as const;
  readonly retryAllowed = false;

  constructor(readonly retainedOwner: HyperVRecoveryDeploymentFence) {
    super(
      'Original execution source custody uncertain; retain original native jobs, processes, pipes, files and permanent exclusions'
    );
  }
}

export class HyperVRecoveryDeploymentFence {
  private child?: ChildProcess;
  private stdin?: ChildProcess['stdin'];
  private stdout?: ChildProcess['stdout'];
  private stderr?: ChildProcess['stderr'];
  private attempted = false;
  private closedChild?: { code: number | null; signal: NodeJS.Signals | null };
  private readonly ended = new Set<'stdout' | 'stderr'>();
  private readonly held: HeldFile[] = [];
  private readonly parents: RecoveryHeldDirectory[] = [];
  private receipts?: RecoveryHeldDirectory;
  private opening?: OpeningFile;
  private ssh?: { file: FileHandle; before: BigIntStats };
  private request?: PendingRequest;
  private sequence = 0;
  private output = 0;
  private line = Buffer.alloc(0);
  private refusal?: HyperVRecoveryFenceUncertainError;
  private active = false;
  private readonly work?: Promise<unknown>;
  private excluded = false;
  private closed = false;
  private sealed?: object;
  private closeWork?: Promise<void>;
  private readonly settled = new Set<() => void>();
  private statusReplies = 0;
  private inventoryReplies = 0;
  private otherReplies = 0;
  private observation?: Reply;
  private exclusionObservation?: Reply;
  private captureOwner?: HyperVRecoveryPhysicalCapture;
  private exportEntered = false;
  private exportPortEntered = false;
  private readonly keeper: ReturnType<typeof setInterval>;

  private constructor(
    mint: symbol,
    private readonly scope: RecoveryOriginalCurrentColdCapture,
    private readonly control: RecoveryAzureColdControl,
    private readonly catalog: RecoveryCatalogFiles,
    private readonly claim: Readonly<RecoveryRecordReference>,
    private readonly selection: RecoveryCurrentColdCaptureSelection,
    private readonly binding: HostBinding,
    private readonly deadline: number
  ) {
    requireRecovery(mint === originalMint, 'Original native mint required');
    originalFences.add(this);
    retainedFences.add(this);
    this.keeper = setInterval(() => this.child, 250);
  }

  static async openOriginal(
    scope: RecoveryOriginalCurrentColdCapture,
    control: RecoveryAzureColdControl,
    catalog: RecoveryCatalogFiles,
    claim: Readonly<RecoveryRecordReference>
  ): Promise<HyperVRecoveryDeploymentFence> {
    await assertOriginalCurrentColdCaptureCatalog(scope, control, catalog);
    await control.assertOriginalCurrentCaptureSourceInputs(scope);
    const selected = await readOriginalCurrentColdCapture(scope, control),
      h = selected.instruction.execution.host;
    const binding: HostBinding = {
      host: h.host,
      port: h.port,
      user: h.user,
      hostKeyAlias: h.hostKeyAlias,
      hostUuid: h.hostUuid,
      principalSid: h.principalSid,
      scriptSha256: h.scriptSha256,
      topologySha256: h.topologySha256,
      originalSha256: h.originalSha256,
      selectionSha256: h.selectionSha256,
      sshSha256: h.sshSha256,
      credentialPath: h.credential.path,
      knownHostsPath: h.knownHosts.path,
      knownHostsSha256: h.knownHosts.sha256,
      receiptDirectory: h.receiptDirectory.path,
      physicalCapture: { readerScriptSha256: h.readerScriptSha256, topologyTemplateSha256: h.topologyTemplateSha256 }
    };
    const owner = new HyperVRecoveryDeploymentFence(
      originalMint,
      scope,
      control,
      catalog,
      originalReference(claim),
      selected,
      Object.freeze(binding),
      performance.now() + Date.parse(selected.instruction.deadlineUtc) - Date.now()
    );
    try {
      await owner.prepareTransport();
      owner.startOriginalProcess();
      owner.observation = await owner.rpc('hello', {});
      await owner.assertScope();
      return owner;
    } catch {
      throw owner.fail();
    }
  }

  private async assertScope(): Promise<void> {
    this.usable();
    await assertOriginalCurrentColdCaptureCatalog(this.scope, this.control, this.catalog);
    if (this.excluded) {
      await this.control.assertOriginalCurrentBackendExcluded(this.scope);
    } else {
      await this.control.assertOriginalCurrentCaptureSourceInputs(this.scope);
    }
    requireRecovery(performance.now() < this.deadline, 'Original capture deadline elapsed');
  }

  async excludeOriginalSources(): Promise<void> {
    requireRecovery(!this.active && !this.excluded && !this.exportEntered, 'Execution source exclusion is once-only');
    this.active = true;
    try {
      await this.assertScope();
      await this.control.assertOriginalCurrentBackendExcluded(this.scope);
      await this.assertTransport();
      const accepted = await this.catalog.beginOriginalCurrentCaptureEffect(
        this.scope,
        this.control,
        'execution-exclude',
        recoveryDeploymentDigest({ selection: this.binding.selectionSha256, claim: this.claim })
      );
      const reply = await this.rpc('exclude', {
        selectionSha256: this.binding.selectionSha256,
        claim: this.claim,
        accepted: accepted.intent
      });
      requireExcluded(reply);
      this.observation = reply;
      this.exclusionObservation = reply;
      this.excluded = true;
      await this.assertScope();
      await this.catalog.completeOriginalCurrentCaptureEffect(accepted, recoveryDeploymentDigest(reply));
    } catch {
      throw this.fail();
    } finally {
      this.active = false;
    }
  }

  originalExclusionEvidenceDigest(): string {
    this.usable();
    requireRecovery(this.excluded && this.exclusionObservation, 'Actual original execution exclusion');
    return recoveryDeploymentDigest(this.exclusionObservation);
  }

  async assertOriginal(): Promise<void> {
    requireRecovery(this.excluded, 'Original execution source is not excluded');
    await this.assertScope();
    await this.assertTransport();
    const reply = await this.rpc('assert', {
      selectionSha256: this.binding.selectionSha256,
      claim: this.claim,
      phase: 'excluded'
    });
    requireExcluded(reply);
    this.observation = reply;
    await this.assertScope();
  }

  async withOriginalPhysicalCapture<T>(use: (exported: RecoveryHeldExecutionPhysicalExport) => Promise<T>): Promise<T> {
    requireRecovery(!this.active && this.excluded && !this.exportEntered, 'Sole original execution export consumer');
    this.exportEntered = true;
    this.active = true;
    try {
      await this.assertOriginal();
      const owner = await HyperVRecoveryPhysicalCapture.prepareOriginal(
        this,
        this.scope,
        this.control,
        this.catalog,
        this.selection,
        this.claim,
        this.deadline
      );
      this.captureOwner = owner;
      const result = await owner.withOriginalExport(use);
      owner.assertOriginalConsumedResult(result);
      await this.assertOriginal();
      return result;
    } catch {
      throw this.fail();
    } finally {
      this.active = false;
    }
  }

  /** This private production port is loaned only from the same genuine fence to
   * its actual physical capture owner. No DTO may mint the original controller. */
  async withOriginalExportControl<T>(work: (port: HyperVRecoveryOriginalExportControl) => Promise<T>): Promise<T> {
    requireRecovery(
      originalFences.has(this) && this.exportEntered && this.active && !this.exportPortEntered,
      'SAME unused original physical capture callback'
    );
    this.exportPortEntered = true;
    await this.assertOriginal();
    let entered = false;
    let accepted: CurrentCaptureEffect | undefined;
    const current = () => {
      this.usable();
      requireRecovery(
        this.active && this.exportEntered && performance.now() < this.deadline,
        'Original execution export scope closed'
      );
    };
    const call = async (operation: 'begin-export' | 'observe-export' | 'export-inventory', page?: number) => {
      current();
      await this.assertOriginal();
      requireRecovery(accepted, 'SAME original export acceptance');
      const i = this.selection.instruction.execution,
        payload =
          operation === 'begin-export'
            ? {
                selectionSha256: this.binding.selectionSha256,
                claim: this.claim,
                accepted: accepted.intent,
                exportReference: i.exportReference,
                bindingSha256: executionCaptureBinding(this.selection),
                readerScriptSha256: this.binding.physicalCapture.readerScriptSha256
              }
            : {
                selectionSha256: this.binding.selectionSha256,
                claim: this.claim,
                exportReference: i.exportReference,
                exportEffectSha256: accepted.intent.sha256,
                ...(page === undefined ? {} : { page })
              };
      const reply = await this.rpc(operation, payload, Math.min(this.deadline, performance.now() + DEADLINE_MS));
      requireExcluded(reply);
      requireRecovery(
        reply.capture &&
          reply.capture.exportReference === i.exportReference &&
          reply.capture.bindingSha256 === executionCaptureBinding(this.selection) &&
          reply.capture.exportEffectSha256 === accepted.intent.sha256,
        'Same original export result'
      );
      return reply;
    };
    const port: HyperVRecoveryOriginalExportControl = {
      selectionSha256: this.binding.selectionSha256,
      readerScriptSha256: this.binding.physicalCapture.readerScriptSha256,
      originalSourceCounts: () => {
        current();
        requireRecovery(this.observation, 'Original native source observation');
        return { sourceCount: this.observation.sourceCount, diskCount: this.observation.diskCount };
      },
      assertOriginal: () => this.assertOriginal(),
      assertTransport: () => this.assertTransport(),
      originalReaderArguments: () => {
        current();
        const args = sshArguments(this.binding);
        args[args.length - 1] = READER_COMMAND;
        return args;
      },
      beginExport: async () => {
        current();
        requireRecovery(!entered, 'Original export cannot be reissued');
        entered = true;
        accepted = await this.catalog.beginOriginalCurrentCaptureEffect(
          this.scope,
          this.control,
          'execution-export',
          executionCaptureBinding(this.selection)
        );
        const reply = await call('begin-export');
        return reply.capture!;
      },
      observeExport: async () => {
        const reply = await call('observe-export');
        return reply.capture!;
      },
      inventoryPage: async (page) => {
        requireRecovery(Number.isSafeInteger(page) && page >= 0 && page < 32, 'Original inventory page');
        const reply = await call('export-inventory', page);
        requireRecovery(reply.page === page && reply.rows, 'Same original inventory page');
        return { status: reply.capture!, page, rows: reply.rows };
      },
      completeExport: async (manifestSha256) => {
        requireRecovery(accepted, 'Original entered export');
        await this.assertOriginal();
        await this.catalog.completeOriginalCurrentCaptureEffect(accepted, manifestSha256);
      },
      retainUnknown: () => {
        this.fail();
      }
    };
    const result = await work(port);
    current();
    await this.assertOriginal();
    return result;
  }

  async closeObservations(): Promise<void> {
    requireRecovery(
      !this.active && this.excluded && this.captureOwner && !this.request && !this.sealed && !this.closeWork,
      'Only positively consumed source observations close'
    );
    this.sealed = Object.freeze({ kind: 'execution-source-observation-close' });
    const actual = (async () => {
      try {
        const deadline = Math.min(this.deadline, performance.now() + DEADLINE_MS);
        await this.assertTransport();
        const reply = await this.rpc('close', {}, deadline);
        requireRecovery(reply.phase === 'closed', 'Actual original native observation close');
        await this.naturalClosure(deadline);
        this.usable();
        requireRecovery(
          this.closedChild?.code === 0 && this.closedChild.signal === null,
          'Original process must close naturally with code zero'
        );
        for (const row of this.held) {
          await row.file.close();
        }
        for (const parent of this.parents) await parent.file.close();
        await this.receipts!.file.close();
        await this.ssh!.file.close();
        this.closed = true;
        clearInterval(this.keeper);
        retainedFences.delete(this);
      } catch {
        throw this.fail();
      }
    })();
    this.closeWork = actual;
    return actual;
  }

  private usable(): void {
    requireRecovery(
      originalFences.has(this) && !this.refusal && !this.closed,
      'Original execution source owner closed/refused'
    );
  }

  private fail(): HyperVRecoveryFenceUncertainError {
    this.refusal ??= new HyperVRecoveryFenceUncertainError(this);
    retainedFences.add(this);
    const pending = this.request;
    if (pending) {
      clearTimeout(pending.timer);
      this.request = undefined;
      pending.reject(this.refusal);
    }
    for (const settle of this.settled) {
      settle();
    }
    return this.refusal;
  }

  private async prepareTransport(): Promise<void> {
    requireRecovery(process.platform === 'linux', 'Protected Linux keeper required');
    this.receipts = await bindRecoveryDirectory(this.binding.receiptDirectory);
    await this.openPrivate(this.binding.credentialPath, this.selection.instruction.execution.host.credential.sha256);
    await this.openPrivate(this.binding.knownHostsPath, this.binding.knownHostsSha256);
    const before = await lstat('/usr/bin/ssh', { bigint: true });
    requireSystemFile(before);
    const file = await open('/usr/bin/ssh', constants.O_RDONLY | constants.O_NOFOLLOW);
    this.ssh = { file, before };
    await this.assertSsh();
  }

  private async openPrivate(path: string, expectedSha256?: string): Promise<void> {
    requireRecovery(resolve(path) === path && dirname(path) !== path, 'Canonical protected transport file required');
    const parent = await bindRecoveryDirectory(dirname(path));
    this.parents.push(parent);
    const before = await lstat(path, { bigint: true });
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    this.opening = { path, file, before }; // Actual FD before binding or collection bookkeeping.
    const original = await bindPrivateFile(file);
    sameIdentity(before, original.stat);
    if (expectedSha256) requireRecovery(original.sha256 === expectedSha256, 'Original public SSH host binding differs');
    const row = { path, file, original };
    this.held.push(row);
    this.opening = undefined;
  }

  private async assertTransport(): Promise<void> {
    this.usable();
    requireRecovery(this.held.length === 2 && this.receipts && this.ssh, 'Original SSH observations required');
    for (const row of this.held) await this.assertReceipt(row);
    for (const parent of this.parents) await assertRecoveryDirectory(parent);
    await assertRecoveryDirectory(this.receipts);
    await this.assertSsh();
    this.usable();
  }

  private async assertReceipt(row: HeldFile): Promise<void> {
    await assertBoundPrivateFile(row.file, row.original);
    sameIdentity(row.original.stat, await lstat(row.path, { bigint: true }));
  }

  private async assertSsh(): Promise<void> {
    requireRecovery(this.ssh, 'Original SSH executable unavailable');
    const { file, before } = this.ssh;
    requireSystemFile(await file.stat({ bigint: true }));
    sameIdentity(before, await file.stat({ bigint: true }));
    sameIdentity(before, await lstat('/usr/bin/ssh', { bigint: true }));
    const hash = createHash('sha256');
    let offset = 0;
    while (offset < Number(before.size)) {
      const bytes = await readAt(file, Math.min(32768, Number(before.size) - offset), offset);
      hash.update(bytes);
      offset += bytes.length;
    }
    requireRecovery(hash.digest('hex') === this.binding.sshSha256, 'Installed original SSH executable differs');
    sameIdentity(before, await file.stat({ bigint: true }));
  }

  private startOriginalProcess(): void {
    requireRecovery(
      !this.attempted && this.held.length === 2 && this.ssh,
      'One original SSH entry with both held transport inputs and executable required'
    );
    this.attempted = true;
    try {
      // OpenSSH closes inherited non-stdio FDs itself. Named inputs are in original held private
      // operator directories; this profile excludes guest/same-UID mutation of that namespace.
      const child = childProcesses.spawn('/usr/bin/ssh', sshArguments(this.binding), {
        shell: false,
        windowsHide: true,
        env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
        stdio: ['pipe', 'pipe', 'pipe']
      });
      this.child = child;
      this.install(() => {
        this.stdin = child.stdin;
      });
      this.install(() => {
        this.stdout = child.stdout;
      });
      this.install(() => {
        this.stderr = child.stderr;
      });
      this.watchOriginal(child);
    } catch {
      throw this.fail();
    }
  }

  private watchOriginal(child: ChildProcess): void {
    // Independent registrations continue after a failure; no replay of process creation.
    this.install(() => child.on('error', () => this.fail()));
    this.install(() =>
      child.once('close', (code, signal) => {
        this.closedChild = { code, signal };
        this.observeClosure();
      })
    );
    this.watchPipe('stdout', this.stdout);
    this.watchPipe('stderr', this.stderr);
    if (!this.stdin) this.fail();
    else this.install(() => this.stdin!.on('error', () => this.fail()));
  }

  private install(register: () => void): void {
    try {
      register();
    } catch {
      this.fail();
    }
  }

  private watchPipe(name: 'stdout' | 'stderr', stream: ChildProcess['stdout'] | undefined): void {
    if (!stream) {
      this.fail();
      return;
    }
    this.install(() => stream.on('error', () => this.fail()));
    this.install(() =>
      stream.once('end', () => {
        this.ended.add(name);
        this.observeClosure();
      })
    );
    this.install(() =>
      stream.on('close', () => {
        if (!this.ended.has(name)) this.fail();
      })
    );
    this.install(() => stream.on('data', (bytes: Buffer) => this.consume(name, bytes)));
    this.install(() => {
      stream.resume();
    });
  }

  private consume(name: 'stdout' | 'stderr', bytes: Buffer): void {
    this.output = Math.min(LIMIT + 1, this.output + bytes.length);
    if (this.output > LIMIT) {
      this.fail();
      return;
    }
    if (this.refusal) return; // Continue independent stream draining without retaining bytes.
    if (name === 'stderr') {
      if (bytes.length > 0) {
        this.fail();
      }
      return;
    }
    if (this.line.length + bytes.length > LINE_LIMIT) {
      this.fail();
      return;
    }
    this.line = Buffer.concat([this.line, bytes]);
    const newline = this.line.indexOf(10);
    if (newline < 0) return;
    const line = this.line.subarray(0, newline);
    this.line = this.line.subarray(newline + 1);
    if (this.line.length !== 0) {
      this.fail();
      return;
    }
    try {
      this.receive(line);
    } catch {
      this.fail();
    }
  }

  private receive(bytes: Buffer): void {
    const pending = this.request;
    requireRecovery(pending, 'Unsolicited host reply');
    if (this.binding.physicalCapture) this.requireCaptureWireBudget(pending.operation, bytes.length + 1);
    const reply = parseReply(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
      this.binding,
      this.selection,
      bytes.length + 1
    );
    requireRecovery(
      reply.sequence === pending.sequence &&
        reply.operation === pending.operation &&
        reply.requestSha256 === pending.requestSha256,
      'Original host request/reply differs'
    );
    requireRecovery(!pending.reply, 'Duplicate host reply');
    pending.reply = reply;
    this.completeRequest(pending);
  }

  private requireCaptureWireBudget(operation: Operation, bytes: number): void {
    if (operation === 'observe-export')
      requireRecovery(++this.statusReplies <= 61 && bytes <= 2048, 'Capture status wire budget exceeded');
    else if (operation === 'export-inventory')
      requireRecovery(++this.inventoryReplies <= 32 && bytes <= 16384, 'Capture inventory wire budget exceeded');
    else
      requireRecovery(
        ++this.otherReplies <= 35 && bytes <= (operation === 'begin-export' ? 2048 : 4096),
        'Capture control wire budget exceeded'
      );
  }

  private completeRequest(pending: PendingRequest): void {
    if (!pending.written || !pending.reply || this.refusal) return;
    if (performance.now() >= pending.deadline) {
      this.fail();
      return;
    }
    requireRecovery(this.request === pending, 'Original accepted request required');
    clearTimeout(pending.timer);
    this.request = undefined;
    pending.resolve(pending.reply);
  }

  private rpc(operation: Operation, payload: object, deadline = performance.now() + DEADLINE_MS): Promise<Reply> {
    this.usable();
    requireRecovery(
      this.child && this.stdin && !this.request && !this.closedChild,
      'Original host transport unavailable'
    );
    if (performance.now() >= deadline) throw this.fail();
    requireRecovery(this.sequence < REQUEST_LIMIT, 'Finite original host request bound exceeded');
    const message = {
      version: 1,
      sequence: ++this.sequence,
      operation,
      selectionSha256: this.binding.selectionSha256,
      topologySha256: this.binding.topologySha256,
      payload
    };
    const bytes = Buffer.from(JSON.stringify(message));
    requireRecovery(bytes.length < LINE_LIMIT, 'Original fixed host request exceeds its wire bound');
    const requestSha256 = createHash('sha256').update(bytes).digest('hex');

    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), Math.max(1, deadline - performance.now()));
      const pending = {
        sequence: message.sequence,
        operation,
        requestSha256,
        resolve,
        reject,
        timer,
        deadline,
        written: false
      };
      this.request = pending;
      try {
        this.stdin!.write(Buffer.concat([bytes, Buffer.from('\n')]), (error) => {
          if (error) {
            this.fail();
            return;
          }
          pending.written = true;
          this.completeRequest(pending);
        });
      } catch {
        this.fail();
      }
    });
  }

  private observeClosure(): void {
    if (!this.sealed && (this.closedChild || this.ended.size > 0)) this.fail();
    if (!this.closedChild || this.ended.size !== 2) return;
    const closingWrite = this.request?.operation === 'close' && this.request.reply !== undefined;
    if (!this.sealed || (this.request && !closingWrite) || this.line.length > 0) this.fail();
    for (const settle of this.settled) settle();
  }

  private naturalClosure(deadline: number): Promise<void> {
    if (performance.now() >= deadline) return Promise.reject(this.fail());
    if (this.closedChild && this.ended.size === 2) return Promise.resolve();
    if (this.refusal) return Promise.reject(this.refusal);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(this.fail()), Math.max(1, deadline - performance.now()));
      const settle = () => {
        if (!this.refusal && !(this.closedChild && this.ended.size === 2)) return;
        clearTimeout(timer);
        this.settled.delete(settle);
        if (performance.now() >= deadline) this.fail();
        if (this.refusal) reject(this.refusal);
        else resolve();
      };
      this.settled.add(settle);
      settle();
    });
  }
}

function originalReference(input: RecoveryRecordReference): Readonly<RecoveryRecordReference> {
  const value = deploymentRecord(input, ['path', 'sha256']),
    path = deploymentText(value.path);
  requireRecovery(
    /^\/[A-Za-z0-9_./-]+$/.test(path) && resolve(path) === path,
    'Closed original Linux claim path required'
  );
  return Object.freeze({ path, sha256: deploymentDigest(value.sha256) });
}

function sameIdentity(before: BigIntStats, after: BigIntStats): void {
  requireRecovery(before.isFile() && after.isFile() && after.nlink === 1n, 'Original transport/receipt file required');
  for (const key of ['dev', 'ino', 'mode', 'uid', 'gid', 'size', 'mtimeNs', 'ctimeNs'] as const) {
    requireRecovery(before[key] === after[key], 'Original file identity changed');
  }
}

function requireSystemFile(stat: BigIntStats): void {
  requireRecovery(
    stat.isFile() &&
      stat.uid === 0n &&
      stat.nlink === 1n &&
      (stat.mode & 0o022n) === 0n &&
      stat.size > 0n &&
      stat.size <= 16n * 1024n ** 2n,
    'Installed immutable system SSH executable required'
  );
}

function sshArguments(binding: Readonly<HostBinding>): string[] {
  return [
    '-F',
    '/dev/null',
    '-T',
    '-p',
    String(binding.port),
    '-i',
    binding.credentialPath,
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
    'UserKnownHostsFile=' + binding.knownHostsPath,
    '-o',
    'GlobalKnownHostsFile=/dev/null',
    '-o',
    'HostKeyAlias=' + binding.hostKeyAlias,
    '--',
    binding.user + '@' + binding.host,
    COMMAND
  ];
}

function deploymentRecordOperation(input: unknown): Operation {
  requireRecovery(input !== null && typeof input === 'object' && !Array.isArray(input), 'Host reply object required');
  return operation(Reflect.get(input, 'operation'));
}

function captureOperation(value: Operation): boolean {
  return value === 'begin-export' || value === 'observe-export' || value === 'export-inventory';
}

function parseCaptureStatus(input: unknown): HyperVRecoveryExportStatus {
  const row = deploymentRecord(input, [
    'exportReference',
    'bindingSha256',
    'exportEffectSha256',
    'readerScriptSha256',
    'state',
    'capturedAt',
    'inventorySha256',
    'entryCount',
    'totalBytes'
  ]);
  const state = row.state;
  requireRecovery(state === 'running' || state === 'completed', 'Unknown original export state');
  requireRecovery(
    typeof row.entryCount === 'number' &&
      Number.isSafeInteger(row.entryCount) &&
      row.entryCount >= 0 &&
      row.entryCount <= 256,
    'Bounded export membership required'
  );
  const totalBytes = deploymentText(row.totalBytes),
    capturedAt = deploymentText(row.capturedAt);
  requireRecovery(
    /^(0|[1-9]\d{0,12})$/.test(totalBytes) && Number(totalBytes) <= 2 ** 40,
    'Bounded export length required'
  );
  if (state === 'running')
    requireRecovery(
      row.entryCount === 0 && totalBytes === '0' && capturedAt === 'none' && row.inventorySha256 === '0'.repeat(64),
      'Running export cannot report completed inventory'
    );
  else
    requireRecovery(
      row.entryCount > 0 &&
        Number(totalBytes) > 0 &&
        !Number.isNaN(Date.parse(capturedAt)) &&
        new Date(capturedAt).toISOString() === capturedAt,
      'Completed export inventory/time required'
    );

  return {
    exportReference: deploymentText(row.exportReference),
    bindingSha256: deploymentDigest(row.bindingSha256),
    exportEffectSha256: deploymentDigest(row.exportEffectSha256),
    readerScriptSha256: deploymentDigest(row.readerScriptSha256),
    state,
    capturedAt,
    inventorySha256: deploymentDigest(row.inventorySha256),
    entryCount: row.entryCount,
    totalBytes
  };
}

function boundedCount(value: unknown): void {
  requireRecovery(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 256,
    'Bounded actual observation required'
  );
}

function operation(value: unknown): Operation {
  requireRecovery(
    value === 'hello' ||
      value === 'observe' ||
      value === 'exclude' ||
      value === 'assert' ||
      value === 'close' ||
      value === 'begin-export' ||
      value === 'observe-export' ||
      value === 'export-inventory',
    'Closed current execution source operation'
  );
  return value;
}

function phase(value: unknown): Reply['phase'] {
  requireRecovery(
    value === 'observed' || value === 'excluded' || value === 'closed',
    'Current capture cannot attest retirement'
  );
  return value;
}

function requireExcluded(reply: Reply, expected: 'excluded' = 'excluded'): void {
  requireRecovery(
    reply.phase === expected &&
      reply.offCount === reply.sourceCount &&
      reply.automaticStartDeniedCount === reply.sourceCount &&
      reply.disconnectedCount === reply.nicCount,
    'Complete actual old-source power/network/restart exclusion required'
  );
}

/** Construction input only. Native H observations plus FULL final SHA/selection are still mandatory.
 * Hash exact UTF8 bytes, replacing ONLY the one ordinary root64-ASCII selection value.
 */
function parseReply(
  input: unknown,
  binding: Readonly<HostBinding>,
  selection: RecoveryCurrentColdCaptureSelection,
  wireBytes: number
): Reply {
  const operationValue = deploymentRecordOperation(input);
  const fields = [
    'version',
    'sequence',
    'operation',
    'requestSha256',
    'hostUuid',
    'principalSid',
    'scriptSha256',
    'topologySha256',
    'originalSha256',
    'selectionSha256',
    'phase',
    'sourceCount',
    'diskCount',
    'nicCount',
    'offCount',
    'disconnectedCount',
    'automaticStartDeniedCount'
  ];
  if (binding.physicalCapture) {
    fields.push('physicalTopologyTemplateSha256');
  }
  fields.push('executionSource');

  if (captureOperation(operationValue)) fields.push('capture');
  if (operationValue === 'export-inventory') fields.push('page', 'rows');
  const row = deploymentRecord(input, fields);
  requireRecovery(row.version === 1 && Number.isSafeInteger(row.sequence), 'Closed host response required');
  for (const key of [
    'hostUuid',
    'principalSid',
    'scriptSha256',
    'topologySha256',
    'originalSha256',
    'selectionSha256'
  ] as const) {
    requireRecovery(row[key] === binding[key], 'Original independently bound host differs');
  }
  operation(row.operation);
  requireRecovery(
    ['observed', 'excluded', 'source-retired', 'closed'].includes(deploymentText(row.phase)),
    'Unknown source phase'
  );
  deploymentDigest(row.requestSha256);
  for (const key of [
    'sourceCount',
    'diskCount',
    'nicCount',
    'offCount',
    'disconnectedCount',
    'automaticStartDeniedCount'
  ] as const)
    boundedCount(row[key]);
  requireRecovery(
    Number(row.sourceCount) > 0 && Number(row.sourceCount) <= 8 && Number(row.diskCount) > 0,
    'Complete source scope required'
  );
  // All fields were checked above; construct the closed shape explicitly, without casting DATA to a capability.
  const reply: Reply = {
    version: 1,
    sequence: Number(row.sequence),
    operation: operation(row.operation),
    requestSha256: deploymentDigest(row.requestSha256),
    hostUuid: binding.hostUuid,
    principalSid: binding.principalSid,
    scriptSha256: binding.scriptSha256,
    topologySha256: binding.topologySha256,
    originalSha256: binding.originalSha256,
    selectionSha256: binding.selectionSha256,
    physicalTopologyTemplateSha256: binding.physicalCapture.topologyTemplateSha256,
    executionSource: row.executionSource,
    phase: phase(row.phase),
    sourceCount: Number(row.sourceCount),
    diskCount: Number(row.diskCount),
    nicCount: Number(row.nicCount),
    offCount: Number(row.offCount),
    disconnectedCount: Number(row.disconnectedCount),
    automaticStartDeniedCount: Number(row.automaticStartDeniedCount)
  };
  if (binding.physicalCapture) {
    requireRecovery(
      row.physicalTopologyTemplateSha256 === binding.physicalCapture.topologyTemplateSha256,
      'Original raw topology template differs'
    );
    reply.physicalTopologyTemplateSha256 = deploymentDigest(row.physicalTopologyTemplateSha256);
  }
  if (captureOperation(reply.operation)) {
    requireRecovery(binding.physicalCapture, 'Physical export reply unavailable on original restore binding');
    reply.capture = parseCaptureStatus(row.capture);
  }
  if (reply.operation === 'export-inventory') {
    requireRecovery(
      typeof row.page === 'number' &&
        Number.isSafeInteger(row.page) &&
        row.page >= 0 &&
        row.page < 32 &&
        Array.isArray(row.rows) &&
        row.rows.length > 0 &&
        row.rows.length <= 8,
      'Bounded original export page required'
    );
    reply.page = row.page;
    reply.rows = row.rows.map((value) => {
      requireRecovery(
        typeof value === 'string' &&
          /^[A-Za-z0-9+/]*={0,2}$/.test(value) &&
          Buffer.byteLength(JSON.stringify(value)) + 1 <= 1792,
        'Original row wire bound exceeded'
      );
      return value;
    });
    // Every row reservation includes one separator; the envelope counts ACTUAL raw bytes,
    // including LF/any whitespace, rather than reserializing decoded input as authority.
    requireRecovery(
      wireBytes - reply.rows.reduce((sum, value) => sum + Buffer.byteLength(JSON.stringify(value)) + 1, 0) <= 2048,
      'Inventory page envelope budget exceeded'
    );
  }
  const source = deploymentRecord(row.executionSource, [
      'operationId',
      'sourceIdentitySha256',
      'id',
      'configurationId',
      'creationTime'
    ]),
    i = selection.instruction;
  requireRecovery(
    source.operationId === i.operationId &&
      source.sourceIdentitySha256 === recoveryDeploymentDigest(i.execution.source) &&
      source.id === i.execution.vm.id &&
      source.configurationId === i.execution.vm.configurationId &&
      source.creationTime === i.execution.vm.creationTime,
    'Actual dedicated execution participant differs'
  );
  requireRecovery(reply.sourceCount === 1, 'Dedicated current execution source must be exactly one original VM');
  return reply;
}

export function executionCaptureBinding(selection: RecoveryCurrentColdCaptureSelection): string {
  return recoveryDeploymentDigest({
    domain: 'GAIA-CURRENT-EXECUTION-PHYSICAL-CAPTURE-V1',
    instructionSha256: selection.instructionSha256,
    enrollmentSha256: selection.enrollmentSha256,
    execution: selection.instruction.execution
  });
}

export function assertOriginalCurrentExecutionFence(owner: HyperVRecoveryDeploymentFence): void {
  requireRecovery(originalFences.has(owner), 'Actual original execution fence required');
}
