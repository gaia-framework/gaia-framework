import { constants } from 'node:fs';
import { parseGuiRuntimePolicy, type GuiRuntimePolicy } from '../config/GuiRuntimePolicy.js';
import { chown, chmod, lstat, mkdir, open, realpath, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WorkspaceConnectionAuthoritySchema, type WorkspaceBinding, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import type { RetainedDataDisk } from './RetainedDataDisk.js';

export interface ManagedWorkspacePaths { root: string; files: string; home: string; state: string; socket: string; ca: string; egress?: string }

/** Fixed operator-selected ext4 root. No control-plane request can supply a host path or mount specification. */
export class ManagedWorkspaceStorage {
  constructor(private readonly disk: Pick<RetainedDataDisk, 'verify'>) {}

  async verify(): Promise<void> { await this.verifyRoot(); }

  async prepare(binding: WorkspaceBinding, input: WorkspaceConnectionAuthority, guiInput?: GuiRuntimePolicy): Promise<ManagedWorkspacePaths> {
    const guiDelivery = guiInput === undefined ? undefined : parseGuiRuntimePolicy(guiInput);
    assertHost();
    const authority = WorkspaceConnectionAuthoritySchema.parse(input);
    if (authority.workspaceId !== binding.workspaceId || authority.generation !== binding.workspaceGeneration
      || Date.parse(authority.expiresAt) <= Date.now()) throw new Error('Supervisor authority does not match its workspace');
    const disk = await this.verifyRoot(), parent = join(disk.mountpoint, 'managed-workspaces');
    await directory(parent, 0);
    const paths = workspacePaths(parent, binding);
    const created = await directory(paths.root, 0);
    await this.owner(paths, binding, created);
    for (const path of [paths.files, paths.home, paths.state, paths.socket]) await directory(path, 1000);
    await directory(join(paths.files, 'artifacts'), 1000);
    const { caPem, ...connection } = authority;
    const contents = JSON.stringify(guiDelivery ? { ...connection, guiDelivery } : connection);
    if (Buffer.byteLength(contents) > 16384) throw new Error('Supervisor configuration exceeds its bound');
    if (guiDelivery) {
      if (!paths.egress) throw new Error('GUI egress path is absent');
      await directory(paths.egress, 1000);
      // Never unlink/adopt an endpoint whose original listener may still own it.
      try { await lstat(join(paths.egress, 'egress.sock')); throw new Error('GUI endpoint requires original-owner recovery'); }
      catch (error) { if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error; }
    }
    await atomicFile(join(paths.state, 'connection.json'), contents, 0o600, 1000);
    if (caPem) await atomicFile(paths.ca, caPem, 0o644, 0);
    else await unlink(paths.ca).catch(error => { if (error.code !== 'ENOENT') throw error; });
    // Previous socket bytes must not be mistaken for a healthy replacement service.
    for (const name of ['action.sock', 'desktop-video.sock', 'desktop-video-30.sock', 'desktop-video-60.sock']) {
      await unlink(join(paths.socket, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }

    return paths;
  }

  async paths(binding: WorkspaceBinding): Promise<ManagedWorkspacePaths> {
    const disk = await this.verifyRoot();
    const paths = workspacePaths(join(disk.mountpoint, 'managed-workspaces'), binding);
    await assertDirectory(paths.root, 0);
    await this.owner(paths, binding, false);
    return paths;
  }

  async delete(binding: WorkspaceBinding): Promise<void> {
    assertHost();
    const disk = await this.verifyRoot();
    const paths = workspacePaths(join(disk.mountpoint, 'managed-workspaces'), binding);
    try { await assertDirectory(paths.root, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return;
    }
    throw error; }
    await this.owner(paths, binding, false);
    await rm(paths.root, { recursive: true });
    await syncDirectory(join(disk.mountpoint, 'managed-workspaces'));
  }

  private async verifyRoot() {
    const disk = await this.disk.verify();
    const info = await lstat(disk.mountpoint);
    if (info.uid !== 0 || (info.mode & 0o022)) throw new Error('Retained storage root must prevent non-root directory replacement');
    return disk;
  }

  private async owner(paths: ManagedWorkspacePaths, binding: WorkspaceBinding, create: boolean): Promise<void> {
    const { machineId, computerId, userId, assignmentGeneration, workspaceId } = binding;
    const identity = { machineId, computerId, userId, assignmentGeneration, workspaceId };
    const path = join(paths.root, 'owner.json');
    if (create) {
      try {
        await writeFile(path, JSON.stringify(identity), { flag: 'wx', mode: 0o600 });
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); try { await file.sync(); } finally { await file.close(); }
        await syncDirectory(paths.root);
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.uid !== 0 || (info.mode & 0o077) || info.size > 4096) throw new Error('Workspace ownership is unavailable');
      const saved = JSON.parse(await file.readFile('utf8')) as Record<string, unknown>;
      if (Object.keys(saved).length !== Object.keys(identity).length
        || !Object.entries(identity).every(([key, value]) => saved[key] === value)) throw new Error('Workspace storage owner conflict');
    } finally { await file.close(); }
  }
}

function workspacePaths(parent: string, binding: WorkspaceBinding): ManagedWorkspacePaths {
  if (!/^[a-f0-9-]{36}$/i.test(binding.workspaceId) || !Number.isSafeInteger(binding.workspaceGeneration)
    || binding.workspaceGeneration < 1) throw new Error('Invalid workspace storage identity');
  const root = join(parent, binding.workspaceId);
  return { root, files: join(root, 'files'), home: join(root, 'home'), state: join(root, 'supervisor'),
    socket: join(root, `socket-${binding.workspaceGeneration}`), ca: join(root, 'ca.pem'), egress: join(root, `egress-${binding.workspaceGeneration}`) };
}

function assertHost(): void { if (process.platform !== 'linux' || process.getuid?.() !== 0) throw new Error('Installed Docker management requires root-owned Linux storage'); }

async function directory(path: string, uid: number): Promise<boolean> {
  let created = false;
  try { await mkdir(path, { mode: 0o700 }); created = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  if (created) { await chown(path, uid, uid); await chmod(path, 0o700); await syncDirectory(join(path, '..')); }
  await assertDirectory(path, uid);
  return created;
}

async function assertDirectory(path: string, uid: number): Promise<void> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== uid || (info.mode & 0o077)
    || await realpath(path) !== path) throw new Error('Workspace directory is unsafe');
}

async function atomicFile(path: string, contents: string, mode: number, uid: number): Promise<void> {
  const temporary = `${path}.${randomUUID()}.pending`;
  const file = await open(temporary, 'wx', mode);
  try { await file.writeFile(contents); await file.chown(uid, uid); await file.chmod(mode); await file.sync(); } finally { await file.close(); }
  await rename(temporary, path);
  await syncDirectory(join(path, '..'));
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
}
