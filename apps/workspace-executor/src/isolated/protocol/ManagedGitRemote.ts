import { localGitBundle, type LocalGitBundle } from './LocalGitBundle.js';
import { createHash } from 'node:crypto';
import { normalizeGitHubRepository } from '../../actions/index.js';
import { assertBranch } from '../../utils/ManagedGitPush.js';
import { trackingRefLimit, type ManagedFetchObservation } from '../../utils/ManagedGitFetch.js';

export const GIT_REMOTE_PREPARE = 'managed_git_remote_prepare';
export const GIT_FETCH_APPLY = 'managed_git_fetch_apply';
export const GIT_REMOTE_UNKNOWN = 'workspace_git_remote_outcome_unknown';
export const MAX_GIT_BUNDLE_BYTES = 8 * 1024 * 1024;
export type RemoteGitAction = 'git_fetch' | 'git_push';
export interface RemoteGitIntent { repoUrl: string; branch?: string; cwd?: string }
export type GitBundle = LocalGitBundle | { bytes: number; sha256: string; bundle: string };
export interface RemoteGitPreparation extends ManagedFetchObservation {
  action: RemoteGitAction; intent: RemoteGitIntent; remote: string;
  branch?: string; oid?: string; contents?: GitBundle;
}
export interface FetchDelivery { preparation: RemoteGitPreparation; branch: string; oid: string; contents: GitBundle; fetchedHeads?: number }

export function remoteGitIntent(input: unknown): RemoteGitIntent {
  const value = fields(input, ['repoUrl', 'branch', 'cwd']);
  if (typeof value.repoUrl !== 'string' || value.repoUrl.length > 2048 || /[\x00-\x20\x7f]/.test(value.repoUrl)) invalid();
  normalizeGitHubRepository(value.repoUrl);
  if (value.branch !== undefined) {
    if (typeof value.branch !== 'string') {
      invalid();
    }
    assertBranch(value.branch);
  }
  if (value.cwd !== undefined && (typeof value.cwd !== 'string' || !value.cwd || value.cwd.length > 4096 || /[\x00-\x1f\x7f]/.test(value.cwd))) invalid();

  // Preserve original caller bytes for the journal hash. Normalization is authority comparison only.
  return {
    repoUrl: value.repoUrl, ...(value.branch === undefined ? {} : { branch: value.branch as string }),
    ...(value.cwd === undefined ? {} : { cwd: value.cwd as string })
  };
}

export function remoteGitAction(input: unknown): RemoteGitAction {
  if (input !== 'git_fetch' && input !== 'git_push') {
    invalid();
  }
  return input;
}

export function gitBundle(data: Buffer): GitBundle {
  if (!data.length || data.length > MAX_GIT_BUNDLE_BYTES) invalid();
  return { bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), bundle: data.toString('base64') };
}

export function bundleBytes(input: unknown): Buffer {
  const value = fields(input, ['bytes', 'sha256', 'bundle']);
  if (!Number.isSafeInteger(value.bytes) || Number(value.bytes) <= 0 || Number(value.bytes) > MAX_GIT_BUNDLE_BYTES
    || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256) || typeof value.bundle !== 'string'
    || value.bundle.length !== 4 * Math.ceil(Number(value.bytes) / 3)) invalid();
  const data = Buffer.from(value.bundle, 'base64');
  if (data.length !== value.bytes || data.toString('base64') !== value.bundle || createHash('sha256').update(data).digest('hex') !== value.sha256) invalid();

  return data;
}

function trackingSnapshot(input: unknown, remote: string, localDocker: boolean): Record<string, string> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const refs = Object.keys(input), prefix = `refs/remotes/${remote}/`;
  if (refs.length > trackingRefLimit(localDocker)) invalid();
  const tracking = input as Record<string, unknown>;
  for (const ref of refs) {
    const oid = tracking[ref];
    if (!ref.startsWith(prefix) || typeof oid !== 'string' || !/^[a-f0-9]{40}$/.test(oid)) invalid();
    // Retained names are compared as data. Only separately validated branch names can select a ref to update.
    if (localDocker) {
      if (ref.length === prefix.length || ref.length > 4096 || /[\x00-\x20\x7f]/.test(ref)) invalid();
    } else assertBranch(ref.slice(prefix.length));
  }
  return tracking as Record<string, string>;
}

export function remotePreparation(input: unknown, localDocker = false): RemoteGitPreparation {
  const value = fields(input, ['action', 'intent', 'remote', 'repositorySha256', 'tracking', 'branch', 'oid', 'contents']);
  const action = remoteGitAction(value.action), intent = remoteGitIntent(value.intent);
  if (typeof value.remote !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value.remote)
    || typeof value.repositorySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.repositorySha256)) invalid();
  const tracking = trackingSnapshot(value.tracking, value.remote, localDocker);
  if (action === 'git_push') {
    if (typeof value.branch !== 'string' || typeof value.oid !== 'string' || !/^[a-f0-9]{40}$/.test(value.oid)) invalid();
    assertBranch(value.branch);
    if (intent.branch !== undefined && intent.branch !== value.branch) invalid();
    if (localDocker) localGitBundle(value.contents);
    else bundleBytes(value.contents);
  } else if (value.branch !== undefined || value.oid !== undefined || value.contents !== undefined) invalid();

  return {
    action, intent, remote: value.remote, repositorySha256: value.repositorySha256, tracking,
    ...(action === 'git_push' ? { branch: value.branch as string, oid: value.oid as string, contents: value.contents as GitBundle } : {})
  };
}

export function fetchDelivery(input: unknown, localDocker = false): FetchDelivery {
  const value = fields(input, ['preparation', 'branch', 'oid', 'contents', ...(localDocker ? ['fetchedHeads'] : [])]);
  const preparation = remotePreparation(value.preparation, localDocker);
  if (preparation.action !== 'git_fetch' || typeof value.branch !== 'string' || typeof value.oid !== 'string' || !/^[a-f0-9]{40}$/.test(value.oid)) invalid();
  assertBranch(value.branch);
  if (preparation.intent.branch !== undefined && preparation.intent.branch !== value.branch) invalid();
  if (localDocker) localGitBundle(value.contents);
  else bundleBytes(value.contents);
  const fetchedHeads = value.fetchedHeads;
  if (fetchedHeads !== undefined && (typeof fetchedHeads !== 'number' || !Number.isInteger(fetchedHeads)
    || fetchedHeads < 1 || fetchedHeads > 256)) invalid();
  return { preparation, branch: value.branch, oid: value.oid, contents: value.contents as GitBundle,
    ...(fetchedHeads !== undefined ? { fetchedHeads } : {}) };
}

export function pushBaselines(input: unknown): readonly string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 256
    || input.some(oid => typeof oid !== 'string' || !/^[a-f0-9]{40}$/.test(oid))) invalid();
  return input;
}

export function fields(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) invalid();
  return input as Record<string, unknown>;
}

function invalid(): never { throw new Error('Invalid isolated remote Git data'); }
