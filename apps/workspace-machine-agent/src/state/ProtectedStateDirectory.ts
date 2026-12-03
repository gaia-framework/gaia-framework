import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, type FileHandle } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Operator-owned private state. Workload containers must never receive this mount. */
export class ProtectedStateDirectory {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
    if (!isAbsolute(root) || this.root === parse(this.root).root) throw new Error('Agent state requires a dedicated absolute directory');
  }

  async initialize(): Promise<void> {
    await this.assertUnaliasedAncestors();
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await this.assertDirectory(this.root);
    await this.syncFilesystemAncestors();
  }

  async directory(name: string): Promise<string> {
    this.assertName(name);
    await this.assertDirectory(this.root);
    const path = join(this.root, name);
    let created = false;
    try { await mkdir(path, { mode: 0o700 }); created = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    await this.assertDirectory(path);
    if (created) await this.syncDirectory(this.root);

    return path;
  }

  async read(directory: string, name: string): Promise<string | undefined> {
    return this.readPath(await this.path(directory, name));
  }

  /** Read fixed optional state without creating a new directory in a legacy installation. */
  async readExisting(directory: string, name: string): Promise<string | undefined> {
    this.assertName(directory);
    this.assertName(name);
    await this.assertDirectory(this.root);
    const parent = join(this.root, directory);
    try { await this.assertDirectory(parent); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error; }
    const contents = await this.readExistingPath(join(parent, name));
    if (contents === undefined) throw new Error('Optional protected-state directory has no record');

    return contents;
  }

  /** Observe one existing namespace without creating it or rebinding its identity during the read. */
  async readExistingDirectory<T>(directory: string, readRecords: (names: readonly string[],
    readRecord: (name: string) => Promise<string>) => T | Promise<T>): Promise<T | undefined> {
    this.assertName(directory);
    const rootBefore = await this.assertDirectory(this.root);
    const verifyRoot = async () => {
      const after = await this.assertDirectory(this.root);
      if (rootBefore.dev !== after.dev || rootBefore.ino !== after.ino) throw new Error('Protected-state root changed during read');
    };
    const path = join(this.root, directory);
    let before: Stats;
    try { before = await lstat(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await verifyRoot();
      return undefined;
    }
    await this.validateDirectory(path, before);
    const verify = async () => {
      await verifyRoot();
      const after = await this.assertDirectory(path);
      if (this.existingIdentity(before) !== this.existingIdentity(after)) throw new Error('Optional protected-state directory changed during read');
    };
    await verify();
    const names = await readdir(path), expected = new Set(names);
    await verify();
    const readRecord = async (name: string): Promise<string> => {
      this.assertName(name);
      if (!expected.has(name)) throw new Error('Protected-state record was not enumerated');
      await verify();
      const contents = await this.readExistingPath(join(path, name));
      if (contents === undefined) throw new Error('Optional protected-state directory record disappeared');
      await verify();
      return contents;
    };
    const result = await readRecords(names, readRecord);
    await verify();
    const current = await readdir(path);
    await verify();
    if (current.length !== expected.size || current.some(name => !expected.has(name))) {
      throw new Error('Optional protected-state directory entries changed during read');
    }

    return result;
  }

  private async readExistingPath(path: string): Promise<string | undefined> {
    let file;
    try { file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error; }
    try {
      const before = await file.stat(); this.assertExistingFile(before);
      this.assertSameExistingFile(before, await lstat(path));
      const bytes = await this.readBoundedExisting(file);
      this.assertSameExistingFile(before, await file.stat());
      await this.assertDirectory(dirname(path));
      this.assertSameExistingFile(before, await lstat(path));
      return bytes.toString('utf8');
    } finally { await file.close(); }
  }

  private async readBoundedExisting(file: FileHandle): Promise<Buffer> {
    const bytes = Buffer.alloc(1_048_577);
    let offset = 0;
    while (offset < bytes.length) {
      const value = await file.read(bytes, offset, bytes.length - offset, offset);
      if (value.bytesRead === 0) return bytes.subarray(0, offset);
      offset += value.bytesRead;
    }
    throw new Error('Optional protected-state file exceeds limit');
  }

  private assertExistingFile(info: Stats): void {
    this.assertFile(info);
    if (info.nlink !== 1) throw new Error('Optional protected-state record has multiple links');
  }

  private assertSameExistingFile(before: Stats, after: Stats): void {
    this.assertExistingFile(after);
    if (this.existingIdentity(before) !== this.existingIdentity(after)) throw new Error('Optional protected-state record changed during read');
  }

  private existingIdentity(info: Stats): string {
    return JSON.stringify([info.dev, info.ino, info.mode, info.nlink, info.size, info.mtimeMs, info.ctimeMs, info.birthtimeMs]);
  }

  private async readPath(path: string, singleLink = false): Promise<string | undefined> {
    let file;
    try { file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error; }
    try {
      const info = await file.stat(); this.assertFile(info);
      if (singleLink && info.nlink !== 1) throw new Error('Optional protected-state record has multiple links');
      return await file.readFile('utf8');
    } finally { await file.close(); }
  }

  async create(directory: string, name: string, contents: string): Promise<boolean> {
    const path = await this.path(directory, name);
    let file;
    try { file = await open(path, 'wx', 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      return false;
    }
    throw error; }
    try { await file.writeFile(contents, 'utf8'); await file.sync(); }
    finally { await file.close(); }
    await this.syncDirectory(dirname(path));

    return true;
  }

  /** Create only an absent namespace; an EEXIST race never adopts or repairs another directory. */
  async createNewNamespaceRecord(directory: string, name: string, contents: string): Promise<void> {
    this.assertName(directory);
    this.assertName(name);
    const rootBefore = await this.assertDirectory(this.root), path = join(this.root, directory);
    await mkdir(path, { mode: 0o700 });
    const before = await this.assertDirectory(path);
    const verify = async () => {
      const rootAfter = await this.assertDirectory(this.root), after = await this.assertDirectory(path);
      if (rootBefore.dev !== rootAfter.dev || rootBefore.ino !== rootAfter.ino
        || before.dev !== after.dev || before.ino !== after.ino) throw new Error('New protected-state namespace changed');
    };
    await verify();
    await this.syncDirectory(this.root);
    if (!await this.create(directory, name, contents)) throw new Error('New protected-state record already exists');
    await verify();
  }

  /** Re-sync the exact immutable bytes under one unchanged namespace before a durable acknowledgement. */
  async syncExistingRecord(directory: string, name: string, expected: string): Promise<void> {
    const found = await this.readExistingDirectory(directory, async (names, readRecord) => {
      if (names.length !== 1 || names[0] !== name || await readRecord(name) !== expected) {
        throw new Error('Immutable protected-state record differs');
      }
      const path = join(this.root, directory, name);
      const file = await open(path, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const before = await file.stat(); this.assertExistingFile(before);
        this.assertSameExistingFile(before, await lstat(path));
        if ((await this.readBoundedExisting(file)).toString('utf8') !== expected) throw new Error('Immutable protected-state bytes differ');
        await file.sync();
        this.assertSameExistingFile(before, await file.stat()); this.assertSameExistingFile(before, await lstat(path));
        await this.syncDirectory(dirname(path));
      } finally { await file.close(); }
      return true;
    });
    if (!found) throw new Error('Immutable protected-state record is absent');
  }

  async replace(directory: string, name: string, contents: string): Promise<void> {
    const path = await this.path(directory, name);
    const temporary = `${name}.${randomUUID()}.pending`;
    if (!await this.create(directory, temporary, contents)) throw new Error('Agent state temporary identity collision');
    await rename(await this.path(directory, temporary), path);
    await this.syncDirectory(dirname(path));
  }

  private async path(directory: string, name: string): Promise<string> {
    this.assertName(name);
    return join(await this.directory(directory), name);
  }

  private assertName(name: string): void {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(name) || name.includes('..')) throw new Error('Invalid protected-state identity');
  }

  private async assertDirectory(path: string): Promise<Stats> {
    return this.validateDirectory(path, await lstat(path));
  }

  private async validateDirectory(path: string, info: Stats): Promise<Stats> {
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Agent state directory is not a private directory');
    if (process.platform !== 'win32' && await realpath(path) !== path) throw new Error('Agent state directory has an aliased ancestor');
    this.assertPermissions(info);
    return info;
  }

  private async assertUnaliasedAncestors(): Promise<void> {
    let candidate = this.root;
    while (true) {
      try {
        const info = await lstat(candidate);
        if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Agent state directory has an unsafe ancestor');
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const parent = dirname(candidate);
      if (parent === candidate) return;
      candidate = parent;
    }
  }

  private assertFile(info: Stats): void {
    if (!info.isFile()) throw new Error('Agent state is not a regular file');
    this.assertPermissions(info);
    if (info.size > 1_048_576) throw new Error('Agent state file exceeds limit');
  }

  private assertPermissions(info: Stats): void {
    if (process.platform === 'win32') return; // Linux is the only supported installed-agent platform.
    if ((info.mode & 0o077) !== 0 || (process.getuid && info.uid !== process.getuid())) throw new Error('Agent state permissions are unsafe');
  }

  private async syncDirectory(path: string): Promise<void> {
    if (process.platform === 'win32') return;
    const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
  }

  private async syncFilesystemAncestors(): Promise<void> {
    if (process.platform === 'win32') return;
    const device = (await lstat(this.root)).dev;
    let current = this.root;
    while (true) {
      await this.syncDirectory(current);
      const parent = dirname(current);
      if (parent === current || (await lstat(parent)).dev !== device) return;
      current = parent;
    }
  }
}
