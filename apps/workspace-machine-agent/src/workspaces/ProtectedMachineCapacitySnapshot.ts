import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { constants, type BigIntStats, type Dir } from 'node:fs';
import { lstat, readdir, open, opendir, mkdir, unlink, rmdir, statfs, type FileHandle } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { ProtectedFileCustody } from '../state/ProtectedFileCustody.js';
import { MachineQuarantineStorage } from '../maintenance/quarantine/MachineQuarantineStorage.js';

type FileRole = 'record' | 'machine-signing-identity';
interface FileSnapshot { path: string; file: FileHandle; identity: string; bytes: string; role: FileRole }
interface DirectorySnapshot { path: string; file?: FileHandle; identity: string | undefined; names: readonly string[] }
const MAX_FILES = 1024, MAX_FILE_BYTES = 65_536, MAX_TOTAL_BYTES = 8_388_608;
const MACHINE_IDENTITY_BYTES = 1_048_576;
type OriginalSnapshotIO = { open: typeof open; opendir: typeof opendir };
const originalSnapshotIO = new WeakMap<ProtectedMachineCapacitySnapshot, OriginalSnapshotIO>();
const originalSnapshotJoins = new WeakMap<ProtectedMachineCapacitySnapshot, Set<ProtectedCapacityHistoryJoin>>();

/** Bounded retained descriptors for this closed reconciliation owner; no state creation or repair. */
export class ProtectedMachineCapacitySnapshot {
  private readonly files: FileSnapshot[] = [];
  private readonly directories: DirectorySnapshot[] = [];
  private totalBytes = 0;
  private readonly custody = new ProtectedFileCustody();
  private closing?: Promise<void>;
  private readonly protection = new MachineQuarantineStorage();
  private readonly historyParents = new Map<string, OriginalHistoryParent>();
  private readonly historyCuts = new Map<string, ProtectedCapacityHistoryCut>();
  private readonly absentHistoryParents = new Set<string>();
  private readonly historyOwners = new Set<OriginalHistoryOwner>();
  private readonly historyWork = new Set<Promise<unknown>>();
  private readonly joins = new Set<ProtectedCapacityHistoryJoin>();

  /** Owning I/O seam only; every production factory uses these exact original native functions. */
  constructor(io?: OriginalSnapshotIO) {
    originalSnapshotIO.set(this, io ?? { open, opendir });
    originalSnapshotJoins.set(this, this.joins);
  }

  async identityNamespace(path: string): Promise<ReadonlyMap<string, string>> {
    return this.originalHistoryWork(async () => {
    const names = await this.entriesOriginal(path, false);
    if (JSON.stringify(names) !== JSON.stringify(['assignment.json', 'machine.json'])) throw unavailable();
    const rows = new Map<string, string>();
    rows.set('assignment.json', await this.fileForRole(join(path, 'assignment.json'), 'record'));
    rows.set('machine.json', await this.fileForRole(join(path, 'machine.json'), 'machine-signing-identity'));
    return rows;
    });
  }

  async namespace(path: string, optional = false): Promise<ReadonlyMap<string, string>> {
    return this.originalHistoryWork(async () => {
    const names = await this.entriesOriginal(path, optional), rows = new Map<string, string>();
    for (const name of names) rows.set(name, await this.fileForRole(join(path, name), 'record'));
    return rows;
    });
  }

  entries(path: string, optional = false): Promise<readonly string[]> {
    return this.originalHistoryWork(() => this.entriesOriginal(path, optional));
  }

  private async entriesOriginal(path: string, optional: boolean): Promise<readonly string[]> {
    const info = await this.directory(path, optional);
    if (!info) {
      this.directories.push({ path, identity: undefined, names: [] });
      return [];
    }
    const file = await this.custody.file(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    if (identity(await file.stat({ bigint: true })) !== identity(info)) throw unavailable();
    const names = (await readdir(path)).sort();
    if (names.length + this.files.length > MAX_FILES) throw unavailable();
    this.directories.push({ path, file, identity: identity(info), names });
    for (const name of names) {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(name) || name.includes('..')) throw unavailable();
    }

    return names;
  }

  /** Presence from this SAME retained/negative observation; never a capability or a new path read. */
  originalDirectoryPresent(path: string): boolean {
    if (this.closing) throw unavailable();
    const observed = this.directories.filter(value => value.path === path);
    if (observed.length !== 1) throw unavailable();
    return observed[0].identity !== undefined;
  }

  async file(path: string): Promise<string> {
    return this.originalHistoryWork(() => this.fileForRole(path, 'record'));
  }

  private async fileForRole(path: string, role: FileRole): Promise<string> {
    if (this.files.length >= MAX_FILES) throw unavailable();
    await this.protection.directory(join(path, '..'));
    const file = await this.custody.file(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = await file.stat({ bigint: true });
    assertFile(before, role);
    const bytes = await boundedRead(file, role);
    this.totalBytes += Buffer.byteLength(bytes);
    if (this.totalBytes > MAX_TOTAL_BYTES || identity(before) !== identity(await lstat(path, { bigint: true }))) throw unavailable();
    const retained = { path, file, identity: identity(before), bytes, role };
    await this.verifyFile(retained);
    this.files.push(retained);
    return bytes;
  }

  verify(): Promise<void> { return this.originalHistoryWork(() => this.verifyOriginal()); }

  private async verifyOriginal(): Promise<void> {
    for (const directory of this.directories) {
      const observed = await this.directory(directory.path, directory.identity === undefined);
      if ((observed ? identity(observed) : undefined) !== directory.identity) throw unavailable();
      if (directory.file && identity(await directory.file.stat({ bigint: true })) !== directory.identity) throw unavailable();
      if (observed && JSON.stringify((await readdir(directory.path)).sort()) !== JSON.stringify(directory.names)) throw unavailable();
    }
    for (const file of this.files) await this.verifyFile(file);
    for (const path of this.absentHistoryParents) {
      try {
        await lstat(path);
        throw unavailable();
      }
      catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error; }
    }
    for (const parent of this.historyParents.values()) await verifyHistoryParent(parent);
    for (const [path, expected] of this.historyCuts) {
      const observed = expected.kind === 'storage' ? await this.historyStoragePass(path, undefined, expected.present === false)
        : await this.historyPass(path, undefined, expected.present === false);
      if (observed.sha256 !== expected.sha256 || observed.entries !== expected.entries || observed.bytes !== expected.bytes) throw unavailable();
    }
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      // Already admitted work owns its original reads/visits/closes. Never close underneath it.
      await Promise.allSettled(this.historyWork);
      await Promise.all([...this.joins].map(joiner => joiner.settle()));
      const originalCloses = [...this.historyOwners].map(owner => this.closeHistoryOwner(owner));
      const ordinary = this.custody.finish();
      await Promise.allSettled([...originalCloses, ordinary]);
      // A remembered known no-resource acquisition error is logical failure, not an unknown close.
      // The original read still rejects; this method settles resources only and grants no result.
      if (!this.custody.settled || [...this.historyOwners].some(owner => !owner.custody.settled)) {
        await new Promise<never>(() => {});
      }
    });
    return this.closing;
  }

  private originalHistoryWork<T>(run: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(unavailable());
    const original = Promise.resolve().then(run);
    this.historyWork.add(original);
    void original.then(() => this.historyWork.delete(original), () => this.historyWork.delete(original));
    return original;
  }

  private historyCustody(): ProtectedFileCustody {
    const io = originalSnapshotIO.get(this);
    if (!io) throw unavailable();
    return new ProtectedFileCustody(io);
  }

  private retainHistoryOwner<T extends OriginalHistoryOwner>(owner: T): T {
    this.historyOwners.add(owner);
    retainedHistoryIO.add(owner);
    return owner;
  }

  private closeHistoryOwner(owner: OriginalHistoryOwner): Promise<void> {
    owner.close ??= owner.custody.finish().then(() => {
      owner.closed = true;
      this.historyOwners.delete(owner);
      retainedHistoryIO.delete(owner);
    }, actual => {
      if (owner.custody.settled) {
        owner.closed = true;
        this.historyOwners.delete(owner);
        retainedHistoryIO.delete(owner);
      }
      throw actual;
    });
    return owner.close;
  }

  retainOriginalHistoryJoin(joiner: ProtectedCapacityHistoryJoin): void {
    if (this.closing || originalJoinSnapshots.get(joiner) !== this) {
      throw unavailable();
    }
    this.joins.add(joiner);
  }

  /** Complete native enumeration, not a canonical cross-cut filesystem hash. */
  async history(path: string, visit: (entry: ProtectedCapacityHistoryEntry) => Promise<void>, optional = false): Promise<ProtectedCapacityHistoryCut> {
    return this.originalHistoryWork(async () => {
    if (this.historyCuts.has(path)) throw unavailable();
    const first = await this.historyPass(path, visit, optional);
    const second = await this.historyPass(path, undefined, optional);
    if (first.sha256 !== second.sha256 || first.entries !== second.entries || first.bytes !== second.bytes) throw unavailable();
    this.historyCuts.set(path, first);
    return first;
    });
  }

  /** Complete managed-workspace ROOT membership and exact original owner.json, not user file traversal. */
  async historyStorageOwners(path: string, visit: (name: string, owner: ProtectedCapacityHistoryEntry) => Promise<void>,
    optional = false): Promise<ProtectedCapacityHistoryCut> {
    return this.originalHistoryWork(async () => {
    if (this.historyCuts.has(path)) throw unavailable();
    const first = await this.historyStoragePass(path, visit, optional), second = await this.historyStoragePass(path, undefined, optional);
    if (first.sha256 !== second.sha256 || first.entries !== second.entries || first.bytes !== second.bytes) throw unavailable();
    this.historyCuts.set(path, first);
    return first;
    });
  }

  private async historyStoragePass(path: string, visit: ((name: string, owner: ProtectedCapacityHistoryEntry) => Promise<void>) | undefined,
    optional: boolean): Promise<ProtectedCapacityHistoryCut> {
    const parent = await this.historyParent(path, optional), hash = createHash('sha256');
    historyFrame(hash, 'GAIA-CAPACITY-STORAGE-OWNER-CUT-1');
    historyFrame(hash, path);
    if (!parent) {
      historyFrame(hash, 'absent');
      return { kind: 'storage', present: false, entries: 0n, bytes: 0n, sha256: hash.digest('hex') };
    }
    const owner = this.retainHistoryOwner<OriginalHistoryEnumeration>({ snapshot: this, custody: this.historyCustody(), closed: false, eof: false });
    owner.acquisition = owner.custody.cursor(path);
    let count = 0n, bytes = 0n;
    const errors: unknown[] = [];
    try {
      owner.directory = await owner.acquisition;
      while (true) {
        const node = await owner.directory.read();
        if (node === null) {
          owner.eof = true;
          break;
        }
        if (!/^[a-f0-9-]{36}$/i.test(node.name) || !node.isDirectory()) throw unavailable();
        const childPath = join(path, node.name), child = await this.historyParent(childPath, false);
        if (!child) throw unavailable();
        try {
          const entry = await this.historyFile(child, 'owner.json');
          if (visit) await visit(node.name, entry);
          await verifyHistoryParent(child);
          historyFrame(hash, String(count));
          historyFrame(hash, node.name);
          historyFrame(hash, child.identity);
          historyFrame(hash, entry.identity);
          historyFrame(hash, entry.text);
          count++;
          bytes += BigInt(entry.bytes);
        } finally {
          await this.closeHistoryOwner(child);
          this.historyParents.delete(childPath);
        }
      }
      await verifyHistoryParent(parent);
    } catch (error) { errors.push(error); }
    try { await this.closeHistoryOwner(owner); } catch (error) { if (!errors.includes(error)) errors.push(error); }
    if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Original storage owner cut failed');
    if (!owner.eof) throw unavailable();
    historyFrame(hash, String(count));
    historyFrame(hash, String(bytes));

    return { kind: 'storage', present: true, entries: count, bytes, sha256: hash.digest('hex') };
  }

  /** Exact point join under a retained directory cut. No decoded entry mints native authority. */
  async historyPoint(path: string, name: string): Promise<ProtectedCapacityHistoryEntry> {
    return this.originalHistoryWork(async () => {
    historyName(name);
    const parent = await this.historyParent(path, false);
    if (!parent) throw unavailable();
    return this.historyFile(parent, name);
    });
  }

  async historyOptionalPoint(path: string, name: string, optionalParent = false): Promise<ProtectedCapacityHistoryEntry | undefined> {
    return this.originalHistoryWork(async () => {
    historyName(name);
    const parent = await this.historyParent(path, optionalParent);
    if (!parent) {
      await this.historyParent(dirname(path), false);
      this.absentHistoryParents.add(path);
      return undefined;
    }
    try { return await this.historyFile(parent, name); }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      await verifyHistoryParent(parent);
      try { await lstat(join(path, name)); } catch (error_) {
        if (error_ instanceof Error && 'code' in error_ && error_.code === 'ENOENT') return undefined;
        throw error_;
      }
      throw unavailable();
    }
    });
  }

  assertOriginalHistoryEntry(entry: ProtectedCapacityHistoryEntry): void {
    if (originalHistoryEntries.get(entry) !== this || this.closing) throw unavailable();
  }

  private async historyParent(path: string, optional: boolean): Promise<OriginalHistoryParent | undefined> {
    if ([...retainedHistoryIO].some(owner => owner.snapshot !== this)) throw unavailable();
    const prior = this.historyParents.get(path);
    if (prior) {
      await verifyHistoryParent(prior);
      return prior;
    }
    const before = await this.directory(path, optional);
    if (!before) return undefined;
    const owner = this.retainHistoryOwner<OriginalHistoryParent>({ snapshot: this, custody: this.historyCustody(),
      path, identity: identity(before), closed: false });
    const pending = owner.custody.file(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    owner.acquisition = pending;
    try { owner.file = await pending; }
    catch (error_) {
      try { await this.closeHistoryOwner(owner); } catch { /* original failure remains first */ }
      throw error_;
    }
    // Own the actual returned directory before its first descriptor validation await.
    this.historyParents.set(path, owner);
    await verifyHistoryParent(owner);
    return owner;
  }

  private async historyPass(path: string, visit: ((entry: ProtectedCapacityHistoryEntry) => Promise<void>) | undefined,
    optional: boolean): Promise<ProtectedCapacityHistoryCut> {
    const parent = await this.historyParent(path, optional), hash = createHash('sha256');
    historyFrame(hash, 'GAIA-CAPACITY-NATIVE-CUT-1');
    historyFrame(hash, path);
    if (!parent) {
      historyFrame(hash, 'absent');
      return { kind: 'records', present: false, entries: 0n, bytes: 0n, sha256: hash.digest('hex') };
    }
    await verifyHistoryParent(parent);
    historyFrame(hash, parent.identity);
    const owner = this.retainHistoryOwner<OriginalHistoryEnumeration>({ snapshot: this, custody: this.historyCustody(), closed: false, eof: false });
    let entries = 0n, bytes = 0n;
    const errors: unknown[] = [];
    owner.acquisition = owner.custody.cursor(path);
    try {
      owner.directory = await owner.acquisition;
      while (true) {
        const node = await owner.directory.read();
        if (node === null) {
          owner.eof = true;
          break;
        }
        historyName(node.name);
        const entry = await this.historyFile(parent, node.name, visit);
        historyFrame(hash, String(entries));
        historyFrame(hash, entry.name);
        historyFrame(hash, entry.identity);
        historyFrame(hash, String(entry.bytes));
        historyFrame(hash, entry.text);
        entries++;
        bytes += BigInt(entry.bytes);
      }
      await verifyHistoryParent(parent);
    } catch (error) { errors.push(error); }
    try { await this.closeHistoryOwner(owner); } catch (error) { if (!errors.includes(error)) errors.push(error); }
    if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Original history enumeration failed');
    if (!owner.eof) throw unavailable();
    historyFrame(hash, String(entries));
    historyFrame(hash, String(bytes));

    return { kind: 'records', present: true, entries, bytes, sha256: hash.digest('hex') };
  }

  private async historyFile(parent: OriginalHistoryParent, name: string,
    visit?: (entry: ProtectedCapacityHistoryEntry) => Promise<void>): Promise<ProtectedCapacityHistoryEntry> {
    await verifyHistoryParent(parent);
    historyName(name);
    const path = join(parent.path, name), owner = this.retainHistoryOwner<OriginalHistoryFile>({
      snapshot: this, custody: this.historyCustody(), closed: false });
    owner.acquisition = owner.custody.file(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const errors: unknown[] = [];
    let entry: ProtectedCapacityHistoryEntry | undefined;
    try {
      owner.file = await owner.acquisition;
      const before = await owner.file.stat({ bigint: true });
      assertFile(before);
      const raw = await boundedRead(owner.file), nativeIdentity = identity(before);
      entry = Object.freeze({ namespace: parent.path, name, text: raw, bytes: Buffer.byteLength(raw),
        sha256: createHash('sha256').update(raw, 'utf8').digest('hex'), identity: nativeIdentity });
      originalHistoryEntries.set(entry, this);
      if (identity(await lstat(path, { bigint: true })) !== nativeIdentity) throw unavailable();
      if (visit) await visit(entry);
      if (identity(await owner.file.stat({ bigint: true })) !== nativeIdentity || identity(await lstat(path, { bigint: true })) !== nativeIdentity
        || await boundedRead(owner.file) !== raw) throw unavailable();
      await verifyHistoryParent(parent);
    } catch (error) { errors.push(error); }
    try { await this.closeHistoryOwner(owner); } catch (error) { if (!errors.includes(error)) errors.push(error); }
    if (errors.length) throw errors.length === 1 ? errors[0] : new AggregateError(errors, 'Original history file failed');
    if (!entry) {
      throw unavailable();
    }

    return entry;
  }

  private async directory(path: string, optional: boolean): Promise<BigIntStats | undefined> {
    if (optional) await this.protection.directory(dirname(path), false);
    try {
      await this.protection.directory(path);
      return await lstat(path, { bigint: true });
    }
    catch (error) {
      if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
    }
  }

  private async verifyFile(value: FileSnapshot): Promise<void> {
    const descriptor = await value.file.stat({ bigint: true }), pathname = await lstat(value.path, { bigint: true });
    assertFile(descriptor, value.role);
    assertFile(pathname, value.role);
    if (identity(descriptor) !== value.identity || identity(pathname) !== value.identity
      || await boundedRead(value.file, value.role) !== value.bytes) throw unavailable();
  }
}

function roleMaximum(role: FileRole): number { return role === 'machine-signing-identity' ? MACHINE_IDENTITY_BYTES : MAX_FILE_BYTES; }

function assertFile(info: BigIntStats, role: FileRole = 'record'): void {
  if (!info.isFile() || info.uid !== 0n || info.nlink !== 1n || (info.mode & 0o7777n) !== 0o600n
    || info.size > BigInt(roleMaximum(role))) throw unavailable();
}

function identity(info: BigIntStats): string {
  return [info.dev, info.ino, info.mode, info.uid, info.gid, info.nlink, info.size, info.mtimeNs, info.ctimeNs].map(String).join(':');
}

async function boundedRead(file: FileHandle, role: FileRole = 'record'): Promise<string> {
  const buffer = Buffer.alloc(roleMaximum(role) + 1);
  let length = 0;
  while (length < buffer.length) {
    const read = await file.read(buffer, length, buffer.length - length, length);
    if (!read.bytesRead) return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, length));
    length += read.bytesRead;
  }
  throw unavailable();
}

function unavailable(): Error { return new Error('Protected capacity source snapshot differs or exceeds bounds'); }

export interface ProtectedCapacityHistoryEntry {
  readonly namespace: string; readonly name: string; readonly text: string; readonly bytes: number;
  readonly sha256: string; readonly identity: string;
}
export interface ProtectedCapacityHistoryCut { readonly kind: 'records' | 'storage'; readonly present: boolean; readonly entries: bigint; readonly bytes: bigint; readonly sha256: string }
interface OriginalHistoryParent { snapshot: ProtectedMachineCapacitySnapshot; custody: ProtectedFileCustody; path: string; file?: FileHandle; identity: string;
  acquisition?: Promise<FileHandle>; close?: Promise<void>; closed: boolean }
interface OriginalHistoryFile { snapshot: ProtectedMachineCapacitySnapshot; custody: ProtectedFileCustody; file?: FileHandle;
  acquisition?: Promise<FileHandle>; close?: Promise<void>; closed: boolean }
interface OriginalHistoryEnumeration { snapshot: ProtectedMachineCapacitySnapshot; custody: ProtectedFileCustody; directory?: Dir;
  acquisition?: Promise<Dir>; close?: Promise<void>; closed: boolean; eof: boolean }
type OriginalHistoryOwner = OriginalHistoryParent | OriginalHistoryFile | OriginalHistoryEnumeration;
const originalHistoryEntries = new WeakMap<ProtectedCapacityHistoryEntry, ProtectedMachineCapacitySnapshot>();
const retainedHistoryIO = new Set<OriginalHistoryParent | OriginalHistoryFile | OriginalHistoryEnumeration>();
function historyName(name: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(name) || name.includes('..')) throw unavailable();
}

async function verifyHistoryParent(owner: OriginalHistoryParent): Promise<void> {
  if (!owner.file || owner.closed || owner.close || identity(await owner.file.stat({ bigint: true })) !== owner.identity
    || identity(await lstat(owner.path, { bigint: true })) !== owner.identity) throw unavailable();
}

function historyFrame(hash: ReturnType<typeof createHash>, value: string): void {
  const bytes = Buffer.from(value, 'utf8');
  hash.update(String(bytes.length) + ':');
  hash.update(bytes);
}

export interface ProtectedCapacityJoinRow {
  readonly key: string; readonly role: 'required' | 'coverage';
  readonly source: Pick<ProtectedCapacityHistoryEntry, 'namespace' | 'name' | 'bytes' | 'sha256' | 'identity'>;
}
interface OriginalJoinRun {
  readonly name: string; readonly bytes: number; readonly rows: bigint; readonly sha256: string; readonly identity: string;
}
interface OriginalJoinFile {
  file?: FileHandle; acquisition?: Promise<FileHandle>; close?: Promise<void>; closed: boolean;
  work?: Promise<unknown>; returned: boolean;
}
const pendingHistoryJoins = new Set<ProtectedCapacityHistoryJoin>();
const originalJoinSnapshots = new WeakMap<ProtectedCapacityHistoryJoin, ProtectedMachineCapacitySnapshot>();
function releaseOriginalHistoryJoin(snapshot: ProtectedMachineCapacitySnapshot, joiner: ProtectedCapacityHistoryJoin): void {
  if (originalJoinSnapshots.get(joiner) !== snapshot) throw unavailable();
  const originals = originalSnapshotJoins.get(snapshot);
  if (!originals) {
    throw unavailable();
  }
  originals.delete(joiner);
}
const JOIN_RUN_BUFFER = 1_048_576, JOIN_ROW_MAX = 1024, JOIN_READ_BLOCK = 65_536, JOIN_FILE_CHARGE = 4096n;
/** Temporary key/ref sorting only. The SAME protected cut, never this derived output, owns native authority. */
export class ProtectedCapacityHistoryJoin {
  private readonly path: string;
  private parent?: FileHandle; private directory?: FileHandle;
  private parentClose?: Promise<void>; private directoryClose?: Promise<void>;
  private parentIdentity = ''; private directoryIdentity = '';
  private readonly tasks = new Set<OriginalJoinFile>();
  private readonly runs = new Map<string, OriginalJoinRun>();
  private readonly reservations = new Map<string, bigint>();
  private maximum = 0n; private charged = 0n;
  private buffered: string[] = []; private bufferedBytes = 0; private inputRun = 0n;
  private entered = false; private done = false; private failed?: { actual: unknown };
  private readonly custody: ProtectedFileCustody;
  private initialization?: Promise<void>; private finishing?: Promise<void>; private settlement?: Promise<void>;
  private readonly additions = new Set<Promise<void>>();

  private constructor(private readonly snapshot: ProtectedMachineCapacitySnapshot) {
    this.path='/run/gaia-workspace-machine-agent'+'/capacity-scan-'+randomUUID();
    const io = originalSnapshotIO.get(snapshot);
    if (!io) throw unavailable();
    this.custody = new ProtectedFileCustody(io);
    originalJoinSnapshots.set(this, snapshot);
  }

  static async create(snapshot: ProtectedMachineCapacitySnapshot): Promise<ProtectedCapacityHistoryJoin> {
    if (pendingHistoryJoins.size) throw unavailable();
    const owner = new ProtectedCapacityHistoryJoin(snapshot);
    pendingHistoryJoins.add(owner);
    try {
      snapshot.retainOriginalHistoryJoin(owner);
      owner.initialization = Promise.resolve().then(() => owner.initialize());
      void owner.initialization.catch(() => undefined);
      await owner.initialization;
      return owner;
    } catch (error_) {
      owner.failed ??= { actual: error_ };
      const first = owner.failed;
      await owner.settle();
      throw first.actual;
    }
  }

  private async initialize(): Promise<void> {
    const root = dirname(this.path);
    await new MachineQuarantineStorage().directory(root);
    const pending = this.custody.file(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const original: OriginalJoinFile = { acquisition: pending, closed: false, returned: false };
    this.tasks.add(original);
    this.parent = await pending;
    original.file = this.parent;
    original.returned = true;
    this.parentIdentity = identity(await this.parent.stat({ bigint: true }));
    if (identity(await lstat(root, { bigint: true })) !== this.parentIdentity) throw unavailable();
    const space = await statfs(root, { bigint: true }), budget = space.bavail * space.bsize / 8n;
    this.maximum = budget < 134217728n ? budget : 134217728n;
    if (this.maximum < 2097152n) throw unavailable();
    await mkdir(this.path, { mode: 0o700 });
    this.entered = true;
    const current = await lstat(root, { bigint: true });
    if (!current.isDirectory() || current.uid !== 0n || (current.mode & 0o7777n) !== 0o700n
      || [current.dev, current.ino].join(':') !== this.parentIdentity.split(':').slice(0, 2).join(':')) throw unavailable();
    this.parentIdentity = identity(current);
    const acquisition = this.custody.file(this.path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const task: OriginalJoinFile = { acquisition, closed: false, returned: false };
    this.tasks.add(task);
    this.directory = await acquisition;
    task.file = this.directory;
    task.returned = true;
    const own = await this.directory.stat({ bigint: true });
    if (!own.isDirectory() || own.uid !== 0n || (own.mode & 0o7777n) !== 0o700n) throw unavailable();
    this.directoryIdentity = identity(own);
    await this.verifyDirectory();
  }

  async add(entry: ProtectedCapacityHistoryEntry, key: string, role: 'required' | 'coverage'): Promise<void> {
    if (this.done || this.failed) {
      throw unavailable();
    }
    this.snapshot.assertOriginalHistoryEntry(entry);
    const original = Promise.resolve().then(async () => {
    if (!/^[a-zA-Z0-9:_.-]{1,600}$/.test(key)) throw unavailable();
    const row: ProtectedCapacityJoinRow = { key, role, source: { namespace: entry.namespace, name: entry.name,
      bytes: entry.bytes, sha256: entry.sha256, identity: entry.identity } };
    const raw = JSON.stringify(row) + '\n', length = Buffer.byteLength(raw);
    if (length > JOIN_ROW_MAX) throw unavailable();
    if (this.bufferedBytes + length > JOIN_RUN_BUFFER) await this.flush();
    this.buffered.push(raw);
    this.bufferedBytes += length;
    });
    this.additions.add(original);
    void original.then(() => this.additions.delete(original), actual => {
      this.failed ??= { actual };
      this.additions.delete(original);
    });

    return original;
  }

  private async flush(): Promise<void> {
    if (!this.buffered.length) return;
    this.buffered.sort(compareJoinLines);
    const name = joinName(0, this.inputRun++), lines = this.buffered;
    this.buffered = [];
    this.bufferedBytes = 0;
    // Input generation uses at most half the task space, leaving merge output overlap precharged.
    const bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
    if (this.charged + BigInt(bytes) + JOIN_FILE_CHARGE > this.maximum / 2n) throw unavailable();
    await this.writeRun(name, bytes, async write => { for (const line of lines) await write(line); });
  }

  finish(validate: (row: ProtectedCapacityJoinRow, actual: ProtectedCapacityHistoryEntry) => Promise<void>,
    group: (key: string, required: bigint, coverage: bigint) => Promise<void>): Promise<void> {
    if (this.done || this.failed || this.finishing) {
      return Promise.reject(unavailable());
    }
    this.done = true;
    const original = Promise.resolve().then(async () => {
    try {
      await Promise.all(this.additions);
      if (this.failed) throw this.failed.actual;
      await this.flush();
      let pass = 0, count = this.inputRun;
      while (count > 1n) {
        let output = 0n;
        for (let start = 0n; start < count; start += 16n) {
          const batch: OriginalJoinRun[] = [];
          for (let i = start; i < start + 16n && i < count; i++) {
            const run = this.runs.get(joinName(pass, i));
            if (!run) {
              throw unavailable();
            }
            batch.push(run);
          }
          const maximum = batch.reduce((sum, run) => sum + run.bytes, 0), readers: OriginalHistoryJoinReader[] = [];
          await this.writeRun(joinName(pass + 1, output++), maximum, async write => {
            for (const run of batch) readers.push(await this.reader(run));
            const heads = await Promise.all(readers.map(reader => reader.next()));
            while (heads.some(value => value !== undefined)) {
              let selected = -1;
              for (let i = 0; i < heads.length; i++) if (heads[i] !== undefined
                && (selected < 0 || compareJoinLines(heads[i]!, heads[selected]!) < 0)) selected = i;
              if (selected < 0) throw unavailable();
              await write(heads[selected]!);
              heads[selected] = await readers[selected].next();
            }
            for (const reader of readers) await reader.close();
          });
          for (const run of batch) await this.discard(run);
        }
        pass++;
        count = output;
      }
      if (count === 1n) {
        const run = this.runs.get(joinName(pass, 0n));
        if (!run) throw unavailable();
        const reader = await this.reader(run);
        let key: string | undefined, required = 0n, coverage = 0n;
        while (true) {
          const line = await reader.next();
          if (line === undefined) break;
          const row = decodeJoinLine(line);
          if (key !== undefined && key !== row.key) {
            await group(key, required, coverage);
            required = coverage = 0n;
          }
          key = row.key;
          const actual = await this.snapshot.historyPoint(row.source.namespace, row.source.name);
          if (actual.bytes !== row.source.bytes || actual.sha256 !== row.source.sha256 || actual.identity !== row.source.identity) throw unavailable();
          await validate(row, actual);
          if (row.role === 'required') required++; else coverage++;
        }
        if (key !== undefined) await group(key, required, coverage);
        await reader.close();
      }
      await this.snapshot.verify();
      await this.verifyDirectory();
      for (const run of this.runs.values()) await this.discard(run);
      await this.closeTaskDirectory();
    } catch (error_) {
      this.failed ??= { actual: error_ };
      throw this.failed.actual;
    }
    });
    this.finishing = original;
    void original.catch(() => undefined);
    return original;
  }

  /** Resource settlement only. Never runs validation or turns a partial scan into a projection. */
  settle(): Promise<void> {
    this.settlement ??= Promise.resolve().then(async () => {
      this.done = true;
      await Promise.allSettled([...(this.initialization ? [this.initialization] : []),
        ...this.additions, ...(this.finishing ? [this.finishing] : [])]);
      for (const task of this.tasks) {
        if (task.acquisition) await task.acquisition.catch(() => undefined);
        if (task.work) await task.work.catch(() => undefined);
      }
      // Actual original close failure stays pending inside the unchanged production custody.
      try { await this.custody.finish(); }
      catch (error_) { this.failed ??= { actual: error_ }; }
      if (!this.custody.settled) await new Promise<never>(() => {});
      this.tasks.clear();
      pendingHistoryJoins.delete(this);
      releaseOriginalHistoryJoin(this.snapshot, this);
      // Failed derived files stay on disk; they are not authoritative history or live ownership.
    });
    return this.settlement;
  }

  private async reserve(name: string, maximum: number): Promise<void> {
    await this.verifyDirectory();
    const space = await statfs(this.path, { bigint: true }), amount = BigInt(maximum) + JOIN_FILE_CHARGE;
    if (this.reservations.has(name) || this.runs.size >= 128 || this.charged + amount > this.maximum
      || amount > space.bavail * space.bsize / 8n) throw unavailable();
    this.reservations.set(name, amount);
    this.charged += amount;
  }

  private async writeRun(name: string, maximum: number, produce: (write: (line: string) => Promise<void>) => Promise<void>): Promise<void> {
    await this.reserve(name, maximum);
    const task: OriginalJoinFile = { closed: false, returned: false };
    this.tasks.add(task);
    task.acquisition = this.custody.file(join(this.path, name), constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    task.file = await task.acquisition;
    task.returned = true;
    const file = task.file, before = await file.stat({ bigint: true });
    assertScratchFile(before);
    await this.refreshDirectory(); // exact owned O_EXCL entry birth before any merge reader validates the cut
    let length = 0, rows = 0n;
    const hash = createHash('sha256');
    await produce(async line => {
      decodeJoinLine(line);
      const raw = Buffer.from(line);
      if (raw.length > JOIN_ROW_MAX || length + raw.length > maximum) throw unavailable();
      task.work = Promise.resolve().then(() => file.writeFile(raw));
      await task.work;
      length += raw.length;
      rows++;
      hash.update(raw);
    });
    task.work = Promise.resolve().then(() => file.sync());
    await task.work;
    const expectedHash = hash.digest('hex'), actual = await file.stat({ bigint: true });
    assertScratchFile(actual);
    if (actual.dev !== before.dev || actual.ino !== before.ino || actual.size !== BigInt(length)
      || await hashOriginalScratch(file, length) !== expectedHash || identity(await lstat(join(this.path, name), { bigint: true })) !== identity(actual)) throw unavailable();
    await this.closeFile(task);
    this.runs.set(name, { name, bytes: length, rows, sha256: expectedHash, identity: identity(actual) });
    await this.refreshDirectory();
  }

  private async reader(run: OriginalJoinRun): Promise<OriginalHistoryJoinReader> {
    await this.verifyDirectory();
    const task: OriginalJoinFile = { closed: false, returned: false };
    this.tasks.add(task);
    task.acquisition = this.custody.file(join(this.path, run.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    task.file = await task.acquisition;
    task.returned = true;
    if (identity(await task.file.stat({ bigint: true })) !== run.identity) throw unavailable();

    return new OriginalHistoryJoinReader(task.file, run, async () => {
      if (identity(await task.file!.stat({ bigint: true })) !== run.identity
        || identity(await lstat(join(this.path, run.name), { bigint: true })) !== run.identity) throw unavailable();
      await this.closeFile(task);
    }, original => {
      task.work = original;
      void original.catch(() => undefined);
    });
  }

  private async closeFile(task: OriginalJoinFile): Promise<void> {
    if (!task.file) throw unavailable();
    task.close ??= this.custody.closeOriginal(task.file);
    await task.close;
    task.closed = true;
    this.tasks.delete(task);
  }

  private async discard(run: OriginalJoinRun): Promise<void> {
    await this.verifyDirectory();
    if (identity(await lstat(join(this.path, run.name), { bigint: true })) !== run.identity) throw unavailable();
    await unlink(join(this.path, run.name));
    this.runs.delete(run.name);
    const reserved = this.reservations.get(run.name);
    if (reserved === undefined) throw unavailable();
    this.charged -= reserved;
    this.reservations.delete(run.name);
    await this.refreshDirectory();
  }

  private async refreshDirectory(): Promise<void> {
    if (!this.directory) throw unavailable();
    const current = await this.directory.stat({ bigint: true }), named = await lstat(this.path, { bigint: true });
    if (current.dev !== named.dev || current.ino !== named.ino || !current.isDirectory() || current.uid !== 0n || (current.mode & 0o7777n) !== 0o700n) throw unavailable();
    this.directoryIdentity = identity(current);
    await this.directory.sync();
    await this.verifyDirectory();
  }

  private async verifyDirectory(): Promise<void> {
    if (!this.parent || !this.directory || this.failed || this.parentClose || this.directoryClose) throw unavailable();
    if (identity(await this.parent.stat({ bigint: true })) !== this.parentIdentity
      || identity(await lstat(dirname(this.path), { bigint: true })) !== this.parentIdentity
      || identity(await this.directory.stat({ bigint: true })) !== this.directoryIdentity
      || identity(await lstat(this.path, { bigint: true })) !== this.directoryIdentity) throw unavailable();
    const names = await readdir(this.path); // at most128 live derived runs, bounded by the actual charged space
    if (names.length !== this.reservations.size || names.some(name => !this.reservations.has(name))) throw unavailable();
  }

  private async closeTaskDirectory(): Promise<void> {
    if (!this.parent || !this.directory || !this.entered || this.runs.size || this.reservations.size) throw unavailable();
    // Parent/directory are the only remaining tasks; all run readers/writers positively closed first.
    if ([...this.tasks].some(task => task.file !== this.parent && task.file !== this.directory)) throw unavailable();
    await this.verifyDirectory();
    const directoryTask = [...this.tasks].find(task => task.file === this.directory), parentTask = [...this.tasks].find(task => task.file === this.parent);
    if (!directoryTask || !parentTask) throw unavailable();
    // The same tasks own normal and failure closure; rmdir/sync refusal cannot trigger a second FH.close.
    this.directoryClose ??= this.closeFile(directoryTask);
    await this.directoryClose;
    await rmdir(this.path);
    await this.parent.sync();
    this.parentClose ??= this.closeFile(parentTask);
    await this.parentClose;
    this.tasks.clear();
  }
}

function joinName(pass: number, run: bigint): string { return 'p' + String(pass) + '-r' + String(run) + '.rows'; }

function compareJoinLines(a: string, b: string): number {
  const x = decodeJoinLine(a), y = decodeJoinLine(b);
  return compareOrdinalStrings(x.key, y.key) || compareOrdinalStrings(a, b);
}

function decodeJoinLine(line: string): ProtectedCapacityJoinRow {
  if (!line.endsWith('\n') || Buffer.byteLength(line) > JOIN_ROW_MAX) throw unavailable();
  const value: unknown = JSON.parse(line);
  if (typeof value !== 'object' || value === null || Array.isArray(value) || Object.keys(value).join(',') !== 'key,role,source'
    || !('key' in value) || typeof value.key !== 'string' || !/^[a-zA-Z0-9:_.-]{1,600}$/.test(value.key)
    || !('role' in value) || value.role !== 'required' && value.role !== 'coverage' || !('source' in value)
    || typeof value.source !== 'object' || value.source === null || Array.isArray(value.source)) throw unavailable();
  const source = value.source;
  if (Object.keys(source).join(',') !== 'namespace,name,bytes,sha256,identity' || !('namespace' in source) || typeof source.namespace !== 'string'
    || !('name' in source) || typeof source.name !== 'string' || !('bytes' in source) || typeof source.bytes !== 'number'
    || !Number.isSafeInteger(source.bytes) || source.bytes < 0 || source.bytes > MAX_FILE_BYTES
    || !('sha256' in source) || typeof source.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(source.sha256)
    || !('identity' in source) || typeof source.identity !== 'string') throw unavailable();
  historyName(source.name);
  const result: ProtectedCapacityJoinRow = { key: value.key, role: value.role, source: {
    namespace: source.namespace, name: source.name, bytes: source.bytes, sha256: source.sha256, identity: source.identity } };
  if (JSON.stringify(result) + '\n' !== line) {
    throw unavailable();
  }

  return result;
}

function assertScratchFile(info: BigIntStats): void {
  if (!info.isFile() || info.uid !== 0n || info.nlink !== 1n || (info.mode & 0o7777n) !== 0o600n) throw unavailable();
}

async function hashOriginalScratch(file: FileHandle, length: number): Promise<string> {
  const hash = createHash('sha256'), buffer = Buffer.alloc(JOIN_READ_BLOCK);
  let offset = 0;
  while (true) {
    const read = await file.read(buffer, 0, buffer.length, offset);
    if (!read.bytesRead) break;
    offset += read.bytesRead;
    if (offset > length) {
      throw unavailable();
    }
    hash.update(buffer.subarray(0, read.bytesRead));
  }
  if (offset !== length) {
    throw unavailable();
  }

  return hash.digest('hex');
}

class OriginalHistoryJoinReader {
  private position = 0; private tail = ''; private count = 0n; private eof = false;
  private readonly hash = createHash('sha256'); private readonly decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true });
  private closing?: Promise<void>; private prior?: string; private reading?: Promise<string | undefined>;

  constructor(private readonly file: FileHandle, private readonly run: OriginalJoinRun, private readonly finish: () => Promise<void>,
    private readonly retainRead: (original: Promise<string | undefined>) => void) {}

  next(): Promise<string | undefined> {
    if (this.closing || this.reading) return Promise.reject(unavailable());
    const original = Promise.resolve().then(() => this.readOriginal());
    this.reading = original;
    this.retainRead(original);
    void original.then(() => { this.reading = undefined; }, () => { this.reading = undefined; });
    return original;
  }

  private async readOriginal(): Promise<string | undefined> {
    while (true) {
      const end = this.tail.indexOf('\n');
      if (end >= 0) {
        const line = this.tail.slice(0, end + 1);
        this.tail = this.tail.slice(end + 1);
        decodeJoinLine(line);
        if (this.prior !== undefined && compareJoinLines(this.prior, line) > 0) throw unavailable();
        this.prior = line;
        this.count++;
        return line;
      }
      if (this.eof) {
        if (this.tail.length) {
        throw unavailable();
      }
      return undefined;
      }
      if (Buffer.byteLength(this.tail) > JOIN_ROW_MAX) throw unavailable();
      const buffer = Buffer.alloc(JOIN_READ_BLOCK), read = await this.file.read(buffer, 0, buffer.length, this.position);
      if (!read.bytesRead) {
        this.eof = true;
        this.tail += this.decoder.decode();
        if (this.position !== this.run.bytes || this.count !== this.run.rows || this.hash.digest('hex') !== this.run.sha256) throw unavailable();
        continue;
      }
      this.position += read.bytesRead;
      if (this.position > this.run.bytes) throw unavailable();
      const bytes = buffer.subarray(0, read.bytesRead);
      this.hash.update(bytes);
      this.tail += this.decoder.decode(bytes, { stream: true });
    }
  }

  close(): Promise<void> {
    this.closing ??= Promise.resolve().then(async () => {
      if (!this.eof || this.tail.length) {
      throw unavailable();
    }
    await this.finish();
    });
    return this.closing;
  }
}
