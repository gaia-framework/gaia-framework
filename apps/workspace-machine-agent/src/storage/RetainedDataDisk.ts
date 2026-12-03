import { execFile } from 'node:child_process';
import { lstat, realpath, statfs } from 'node:fs/promises';
import { posix } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const EXT4_MAGIC = 0xef53n;

export interface RetainedDataDiskConfig {
  mountpoint: string;
  filesystemUuid: string;
  minimumAvailableBytes: number;
}

export interface VerifiedDataDisk {
  mountpoint: string;
  filesystemUuid: string;
  mountId: number;
  device: string;
  availableBytes: bigint;
  observedAt: string;
}

/** Operator configuration only. This verifier never creates or mounts a directory. */
export class RetainedDataDisk {
  constructor(private readonly config: RetainedDataDiskConfig) {
    if (process.platform !== 'linux') throw new Error('Retained execution disks require Linux');
    assertDiskConfig(config);
  }

  async verify(): Promise<VerifiedDataDisk> {
    return this.observe(false);
  }

  /** Diagnostics only: requires a read-only namespace and never qualifies writable execution storage. */
  async inspectReadOnly(): Promise<VerifiedDataDisk> {
    return this.observe(true);
  }

  private async observe(readOnly: boolean): Promise<VerifiedDataDisk> {
    const path = this.config.mountpoint;
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path) !== path) throw new Error('storage_path_unsafe');
    const { stdout } = await execute('/usr/bin/findmnt', ['--json', '--mountpoint', path,
      '--output', 'TARGET,FSTYPE,UUID,FSROOT,OPTIONS,ID,MAJ:MIN'], { timeout: 5_000, maxBuffer: 65_536 });
    const mount = readOnly ? parseReadOnlyDiskMount(stdout, this.config) : parseDiskMount(stdout, this.config);
    const filesystem = await statfs(path, { bigint: true });
    if (filesystem.type !== EXT4_MAGIC) throw new Error('storage_filesystem_mismatch');
    const availableBytes = filesystem.bavail * filesystem.bsize;
    if (availableBytes < BigInt(this.config.minimumAvailableBytes)) throw new Error('storage_capacity_unavailable');

    return { ...mount, availableBytes, observedAt: new Date().toISOString() };
  }
}

export function assertDiskConfig(config: RetainedDataDiskConfig): void {
  if (!posix.isAbsolute(config.mountpoint) || posix.normalize(config.mountpoint) !== config.mountpoint
    || config.mountpoint === '/' || config.mountpoint.endsWith('/') || /[\x00-\x1f\x7f]/.test(config.mountpoint)) throw new Error('Invalid retained data mountpoint');
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(config.filesystemUuid)) throw new Error('Invalid retained filesystem UUID');
  if (!Number.isSafeInteger(config.minimumAvailableBytes) || config.minimumAvailableBytes < 1) throw new Error('Invalid retained storage reserve');
}

/** Explicit findmnt columns avoid depending on its human-readable default output. */
export function parseDiskMount(contents: string, config: RetainedDataDiskConfig): Omit<VerifiedDataDisk, 'availableBytes' | 'observedAt'> {
  const { mount, options } = parseMountIdentity(contents, config);
  if (!options.has('rw') || options.has('ro')) throw new Error('storage_read_only');
  return mount;
}

export function parseReadOnlyDiskMount(contents: string, config: RetainedDataDiskConfig): Omit<VerifiedDataDisk, 'availableBytes' | 'observedAt'> {
  const { mount, options } = parseMountIdentity(contents, config);
  if (!options.has('ro') || options.has('rw')) throw new Error('storage_inspection_not_read_only');
  return mount;
}

function parseMountIdentity(contents: string, config: RetainedDataDiskConfig): {
  mount: Omit<VerifiedDataDisk, 'availableBytes' | 'observedAt'>; options: Set<string>;
} {
  assertDiskConfig(config);
  const mount = mountRecord(contents);
  assertMountIdentity(mount, config);
  assertMountMetadata(mount);
  const options = new Set(String(mount.options).split(','));
  return { options, mount: { mountpoint: config.mountpoint, filesystemUuid: config.filesystemUuid.toLowerCase(),
    mountId: Number(mount.id), device: String(mount['maj:min']) } };
}

function mountRecord(contents: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(contents);
  if (!parsed || typeof parsed !== 'object' || !('filesystems' in parsed) || !Array.isArray(parsed.filesystems)
    || parsed.filesystems.length !== 1) throw new Error('storage_mount_unavailable');
  const mount: unknown = parsed.filesystems[0];
  if (!mount || typeof mount !== 'object' || Array.isArray(mount)) throw new Error('storage_identity_mismatch');
  return mount as Record<string, unknown>;
}

function assertMountIdentity(mount: Record<string, unknown>, config: RetainedDataDiskConfig): void {
  if (mount.target !== config.mountpoint || mount.fstype !== 'ext4' || mount.fsroot !== '/'
    || typeof mount.uuid !== 'string' || mount.uuid.toLowerCase() !== config.filesystemUuid.toLowerCase()) throw new Error('storage_identity_mismatch');
}

function assertMountMetadata(mount: Record<string, unknown>): void {
  if (!Number.isSafeInteger(mount.id) || Number(mount.id) < 1 || typeof mount['maj:min'] !== 'string'
    || !/^\d+:\d+$/.test(mount['maj:min']) || typeof mount.options !== 'string') throw new Error('storage_identity_mismatch');
}
