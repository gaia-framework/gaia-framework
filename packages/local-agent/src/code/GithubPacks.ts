import { gitManifest, validGithubDestination, validGitManifest, type GitManifest } from '@gaia-framework/action-executor-core/checkout';
import { GitStream, InterruptedRange, type GitEndpoint } from './GitStream.js';
import { randomUUID } from 'node:crypto';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { Checkout } from './Checkout.js';
import { commandTempEnv, git, guard, indexGithubPack, packReviewToFile } from './Grant.js';

export type GithubTip = { repository: string; branch: string; source: string };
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

type PartialPack = { file: FileHandle; offset: number; expiry?: NodeJS.Timeout };
type Download = GithubTip & GitManifest & { id: string };

/** Retain a verified prefix only for a short reconnection to the same approved task. */
export class GithubPacks {
  private readonly paused = new Map<string, PartialPack>();

  constructor(private readonly idleMs = 5 * 60_000) {}

  private async resume(scope: string): Promise<PartialPack> {
    const part = this.paused.get(scope);
    if (!part) return { file: await scratchPack(), offset: 0 };
    this.paused.delete(scope);
    clearTimeout(part.expiry);
    return part;
  }

  private pause(scope: string, part: PartialPack) {
    if (part.offset === 0 || this.paused.has(scope) || this.paused.size >= 4) return false;
    this.paused.set(scope, part);
    part.expiry = setTimeout(() => {
      this.paused.delete(scope);
      void part.file.close().catch(() => {});
    }, this.idleMs).unref();
    return true;
  }

  async send(checkout: Checkout, id: string, endpoint: GitEndpoint, verify: () => Promise<void>, signal?: AbortSignal) {
    const { base, commitSha } = checkout.task;
    guard(base && commitSha && validGithubDestination(checkout.grant.githubRepository));
    const stream = new GitStream(endpoint, id, signal);
    await verify();
    const file = await scratchPack();
    try {
      await packReviewToFile(checkout.root, base, commitSha, file, signal);
      const pack = await gitManifest(file, signal);
      await stream.copy(file, pack, checkout.ensure);
      await verify();
      return pack;
    } finally {
      await file.close();
    }
  }

  async receive(checkout: Checkout, request: Download, endpoint: GitEndpoint,
    verify: (stage: 'before-download' | 'before-import') => Promise<void>, signal?: AbortSignal) {
    requireGithubTip(checkout, request);
    guard(validGitManifest(request));
    const { task, grant } = checkout;
    const { size, digest, source, id } = request;
    const scope = JSON.stringify([endpoint.api, endpoint.scope, grant.revision, grant.repository, grant.githubRepository, grant.branch,
      checkout.root, checkout.branch, task.id, task.owner, task.accessMode, task.base, task.review,
      task.commitSha, source, size, digest]);
    const stream = new GitStream(endpoint, id, signal);
    await verify('before-download');
    const part = await this.resume(scope);
    let retained = false;
    try {
      await stream.copy(part.file, { size, digest }, checkout.ensure, part);
      const result = await gitManifest(part.file, signal);
      guard(result.digest === digest && result.size === size);
      await verify('before-import');
      guard(!await hasGithubTip(checkout, source));
      await checkout.ensure();
      const input = part.file.createReadStream({ start: 0, autoClose: false });
      await indexGithubPack(checkout.root, input, signal);
      guard(await hasGithubTip(checkout, source));
      return result;
    } catch (error) {
      // A dropped control socket aborts active HTTP requests as well. A user
      // stop, revocation or validation error discards the partial file.
      const interrupted = signal?.aborted ? signal.reason instanceof InterruptedRange : error instanceof InterruptedRange;
      if (interrupted && part.offset < size) retained = this.pause(scope, part);
      throw error;
    } finally {
      if (!retained) await part.file.close();
    }
  }
}
