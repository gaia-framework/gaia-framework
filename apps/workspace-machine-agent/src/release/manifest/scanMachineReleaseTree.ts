import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { assertReleaseRelativePath, MAX_RELEASE_ENTRIES, MAX_RELEASE_FILE_BYTES, RELEASE_MANIFEST_NAME,
  type MachineReleaseEntry } from './MachineAgentReleaseManifest.js';
import { assertProtectedReleaseFile, digest, protectedMode } from './MachineReleaseInventory.js';

class ReleaseTreeScan {
  constructor(private readonly root: string) {}

  read(): MachineReleaseEntry[] {
    if (process.platform !== 'linux' || process.getuid?.() !== 0 || !isAbsolute(this.root) || resolve(this.root) !== this.root) unsafe();
    this.verifyParents();
    const entries: MachineReleaseEntry[] = [];
    this.visit('', entries);
    return entries.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  }

  private verifyParents(): void {
    let current = this.root;
    while (true) {
      const info = lstatSync(current);
      if (!info.isDirectory()) unsafe();
      protectedMode(info);
      if (realpathSync(current) !== current) unsafe();
      const parent = dirname(current);
      if (parent === current) { return; }
      current = parent;
    }
  }

  private visit(directory: string, entries: MachineReleaseEntry[]): void {
    for (const name of readdirSync(join(this.root, directory)).sort()) {
      const path = directory ? `${directory}/${name}` : name;
      if (path === RELEASE_MANIFEST_NAME) continue;
      assertReleaseRelativePath(path);
      if (entries.length >= MAX_RELEASE_ENTRIES) unsafe();
      this.entry(path, entries);
    }
  }

  private entry(path: string, entries: MachineReleaseEntry[]): void {
    const full = join(this.root, path), info = lstatSync(full);
    if (info.isSymbolicLink()) {
      this.link(path, info, entries);
      return;
    }
    const mode = protectedMode(info);
    if (info.isDirectory()) {
      entries.push({ kind: 'directory', path, mode });
      this.visit(path, entries);
      return;
    }
    if (!info.isFile()) unsafe();
    const fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      assertProtectedReleaseFile(opened, MAX_RELEASE_FILE_BYTES);
      const bytes = readFileSync(fd);
      if (bytes.length !== opened.size) unsafe();
      entries.push({ kind: 'file', path, mode, bytes: bytes.length, sha256: digest(bytes) });
    } finally { closeSync(fd); }
  }

  private link(path: string, info: Stats, entries: MachineReleaseEntry[]): void {
    if (info.uid !== 0) unsafe();
    const target = readlinkSync(join(this.root, path));
    if (!target || isAbsolute(target) || /[\\\0]/.test(target)) unsafe();
    const destination = resolve(dirname(join(this.root, path)), target);
    assertContained(this.root, destination);
    // A lexically internal link can itself lead through another escaping link.
    assertContained(this.root, realpathSync(destination));
    entries.push({ kind: 'symlink', path, target });
  }
}

function assertContained(root: string, destination: string): void {
  const path = relative(root, destination);
  if (!path || path === '..' || path.startsWith('../') || isAbsolute(path)) unsafe();
}

function unsafe(): never { throw new Error('Machine release tree is unsafe'); }

if (!parentPort || typeof workerData !== 'string') unsafe();
parentPort.postMessage(new ReleaseTreeScan(workerData).read());
