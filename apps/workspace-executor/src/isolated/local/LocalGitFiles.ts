import { constants } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { copyFile, mkdtemp, open, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { localGitBundle, MAX_LOCAL_BUNDLE_BYTES, type LocalGitBundle } from '../protocol/LocalGitBundle.js';

const mounts = { supervisor: '/run/gaia-git', workload: '/run/gaia-action' } as const;

/** Only byte snapshots cross between containers. Never import Git metadata or execute Git on a shared mount. */
async function snapshot(source: string, target: string, fileId: string): Promise<LocalGitBundle> {
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await input.stat();
    if (!info.isFile() || info.size <= 0 || info.size > MAX_LOCAL_BUNDLE_BYTES) throw new Error('Invalid local Git transfer size or type');
    const output = await open(target, 'wx', 0o600);
    try {
      const hash = createHash('sha256');
      const buffer = Buffer.alloc(64 * 1024);
      let bytes = 0;
      while (bytes < info.size) {
        const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, info.size - bytes));
        if (!bytesRead) throw new Error('Short local Git transfer');
        const chunk = buffer.subarray(0, bytesRead);
        hash.update(chunk);
        await output.writeFile(chunk);
        bytes += bytesRead;
      }
      return { fileId, bytes, sha256: hash.digest('hex') };
    } finally { await output.close(); }
  } finally { await input.close(); }
}

export async function receiveBundle(input: unknown, target: string, from: keyof typeof mounts, root: string = mounts[from]): Promise<void> {
  const descriptor = localGitBundle(input);
  const received = await snapshot(join(root, descriptor.fileId), target, descriptor.fileId);
  if (received.bytes !== descriptor.bytes || received.sha256 !== descriptor.sha256) throw new Error('Git snapshot changed');
}

/** Output from an untrusted workload. The runner will open it once on a read-only mount. */
export async function stagePushBundle(file: string): Promise<LocalGitBundle> {
  const id = randomBytes(16).toString('hex'), target = join(mounts.workload, id);
  // The following Git command can outlive preparation. An open descriptor survives unlink.
  setTimeout(() => { void unlink(target).catch(() => undefined); }, 90_000).unref();
  return snapshot(file, target, id);
}

/** Stage local copies before connecting to the workload's short first-frame deadline.
 * The client still checks the grant synchronously immediately before writing.
 * Machine delivery keeps its original post-connect authorization order. */
export async function gitDeliveryCheck(files: LocalGitDelivery | undefined, prepare: () => Promise<() => void>) {
  if (!files) return prepare;
  const check = await prepare();
  return async () => check;
}

/** One per clone/fetch. No bytes are visible on the shared volume until the delivery grant is checked. */
export class LocalGitDelivery {
  private readonly id = randomBytes(16).toString('hex');
  private scratch?: string;

  constructor(private readonly outgoing: string = mounts.supervisor) {}

  async stage(file: string): Promise<LocalGitBundle> {
    if (this.scratch) throw new Error('Git transfer already staged');
    this.scratch = await mkdtemp(join(tmpdir(), 'gaia-git-delivery-'));
    return snapshot(file, join(this.scratch, this.id), this.id);
  }

  async publish(assertCurrent: () => void): Promise<void> {
    if (!this.scratch) return;
    assertCurrent();
    await copyFile(join(this.scratch, this.id), join(this.outgoing, this.id), constants.COPYFILE_EXCL);
    assertCurrent();
  }

  async dispose(): Promise<void> {
    if (!this.scratch) return;
    await rm(join(this.outgoing, this.id), { force: true });
    await rm(this.scratch, { recursive: true, force: true });
  }
}
