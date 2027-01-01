import { validGithubDestination } from '@gaia-framework/action-executor-core/checkout';
import { randomUUID } from 'node:crypto';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { Checkout } from './Checkout.js';
import { commandTempEnv, git, guard, packReviewToFile } from './Grant.js';

export type GithubTip = { repository: string; branch: string; source: string };
type Request = { transfer: string; index: number };
type Chunk = GithubTip & Request & { count: number; data: string };
type Pending = {
  scope: string;
  source: string;
  count: number;
  next: number;
  file?: FileHandle;
  timer?: NodeJS.Timeout;
};
// Leave room for base64 expansion, the signed request and the 16 KiB event envelope.
const chunkBytes = 9 * 1024;

// An anonymous file keeps memory bounded and lets the OS reclaim the storage
// on close, including when the agent process exits during a transfer.
async function scratchPack() {
  const path = join(commandTempEnv().TMPDIR, randomUUID() + '.pack');
  const file = await open(path, 'wx+', 0o600);
  try {
    await unlink(path);
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export function requireGithubTip(checkout: Checkout, tip: GithubTip) {
  const { grant, task } = checkout;
  guard(tip && grant.githubRepository && grant.githubRepository === tip.repository &&
    validGithubDestination(tip.repository) && grant.branch === tip.branch);
  guard(typeof tip.source === 'string' && /^[a-f0-9]{40}$/.test(tip.source));
  guard(task.base && /^[a-f0-9]{40}$/.test(task.base));
}

// A raw SHA alone can resolve even when the object is missing. Require the
// exact commit and reject rewritten history before using any received objects.
export async function hasGithubTip(checkout: Checkout, source: string) {
  const { root, task } = checkout;
  const commit = await git(root, ['--no-replace-objects', 'rev-parse', '--verify', '--quiet', source + '^{commit}'])
    .catch(error => {
      if (error.code !== 1) throw error;
      return '';
    });
  if (!commit) return false;
  guard(commit.trim() === source);
  await git(root, ['--no-replace-objects', 'merge-base', '--is-ancestor', task.base!, source]);
  return true;
}

function chunkBytesFor(entry: Pending, chunk: Chunk) {
  const { index, count, data, source } = chunk;
  guard(Number.isSafeInteger(count) && count > 0 && count === entry.count);
  guard(Number.isSafeInteger(index) && index === entry.next && index < count && source === entry.source);
  guard(typeof data === 'string' && data.length > 0 && data.length <= chunkBytes * 4 / 3);
  const part = Buffer.from(data, 'base64');
  guard(part.length <= chunkBytes && part.toString('base64') === data);
  return part;
}

/** Up to four transfers per connection. Pulls and publications never share a file. */
export class GithubPacks {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly idleMs = 90000) {}

  private acquire(checkout: Checkout, request: Request, direction: 'pull' | 'push', count = 0, source = '') {
    const { transfer, index } = request;
    guard(typeof transfer === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(transfer));
    const { task, grant } = checkout;
    const scope = JSON.stringify([direction, grant.revision, grant.keyFile, grant.repository, grant.githubRepository,
      grant.branch, checkout.root, checkout.branch, task.id, task.owner, task.accessMode, task.branch,
      task.base, task.commitSha, task.review]);
    const entry = this.pending.get(transfer);
    if (entry) {
      // An entry without an idle timer is already processing a packet.
      guard(entry.scope === scope && entry.timer);
      clearTimeout(entry.timer);
      entry.timer = undefined;
      return entry;
    }
    guard(index === 0 && this.pending.size < 4);
    const created: Pending = { scope, source, count, next: 0 };
    this.pending.set(transfer, created);
    return created;
  }

  private async release(transfer: string, entry: Pending) {
    this.pending.delete(transfer);
    await entry.file?.close();
  }

  private advance(transfer: string, entry: Pending) {
    entry.next++;
    if (entry.next === entry.count) return true;
    entry.timer = setTimeout(() => {
      void this.release(transfer, entry).catch(() => {});
    }, this.idleMs).unref();
    return false;
  }

  /** The first and last requests verify the live checkout. Only immutable reviewed bytes are read in between. */
  async send(checkout: Checkout, request: Request, verify: () => Promise<void>, signal?: AbortSignal) {
    const { base, commitSha } = checkout.task;
    guard(request && base && commitSha && validGithubDestination(checkout.grant.githubRepository));
    const entry = this.acquire(checkout, request, 'push');
    const { transfer, index } = request;
    try {
      guard(Number.isSafeInteger(index) && index === entry.next);
      await checkout.ensure();
      if (!entry.file) {
        await verify();
        entry.file = await scratchPack();
        await packReviewToFile(checkout.root, base, commitSha, entry.file, signal);
      }
      const { size } = await entry.file.stat();
      guard(Number.isSafeInteger(size) && size > 0);
      if (index === 0) entry.count = Math.ceil(size / chunkBytes);
      const offset = index * chunkBytes;
      const data = Buffer.alloc(Math.min(chunkBytes, size - offset));
      const { bytesRead } = await entry.file.read(data, 0, data.length, offset);
      guard(bytesRead === data.length);
      if (index + 1 === entry.count) await verify();
      signal?.throwIfAborted();
      await checkout.ensure();
      this.advance(transfer, entry);
      return { index, count: entry.count, data: data.toString('base64') };
    } finally {
      if (!entry.timer) await this.release(transfer, entry);
    }
  }

  async receive(checkout: Checkout, chunk: Chunk, verify: () => Promise<void>) {
    const entry = this.acquire(checkout, chunk, 'pull', chunk.count, chunk.source);
    const { transfer, source } = chunk;
    try {
      requireGithubTip(checkout, chunk);
      const data = chunkBytesFor(entry, chunk);
      await checkout.ensure();
      // Revalidate at both boundaries. Intermediate packets only append to
      // the scoped file, avoiding hundreds of full-tree scans.
      if (!entry.file) {
        await verify();
        entry.file = await scratchPack();
      }
      await entry.file.writeFile(data);
      if (!this.advance(transfer, entry)) return { received: entry.next, complete: false };
      if (chunk.index !== 0) await verify();
      guard(!await hasGithubTip(checkout, source));
      await checkout.ensure();
      const input = entry.file.createReadStream({ start: 0 });
      await git(checkout.root, ['--no-replace-objects', 'index-pack', '--stdin', '--strict'], undefined, input);
      guard(await hasGithubTip(checkout, source));
      return { received: entry.next, complete: true };
    } finally {
      if (!entry.timer) await this.release(transfer, entry);
    }
  }
}
