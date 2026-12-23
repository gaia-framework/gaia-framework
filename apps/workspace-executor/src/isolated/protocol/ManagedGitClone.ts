import { createHash } from 'node:crypto';
import { normalizeGitHubRepository } from '../../actions/index.js';
import { assertBranch } from '../../utils/ManagedGitPush.js';

export const ISOLATED_CLONE = 'managed_git_clone';
export const MAX_CLONE_BYTES = 8 * 1024 * 1024;
export interface CloneIntent { repoUrl: string; branch?: string; directory?: string }
export interface CloneContents { intent: CloneIntent; branch: string; oid: string; bytes: number; sha256: string; bundle: string }

function validDirectory(directory: unknown, localDocker: boolean): boolean {
  if (typeof directory !== 'string') return false;
  if (!localDocker) return /^[a-z\d][a-z\d._-]{0,99}$/i.test(directory);
  return directory.length > 0 && directory.length <= 4096 && !/[\x00-\x1f\x7f\\]/.test(directory)
    && (!directory.startsWith('/') || directory.startsWith('/workspace/')) && !directory.split('/').includes('..');
}

export function cloneIntent(input: unknown, localDocker = false): CloneIntent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid clone intent');
  const row = input as Record<string, unknown>;
  if (Object.keys(row).some(key => !['repoUrl','branch','directory'].includes(key)) || typeof row.repoUrl !== 'string'
    || row.repoUrl.length > 300 || !/^https:\/\/github\.com\/[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,110}\/?$/i.test(row.repoUrl)
    || row.directory !== undefined && !validDirectory(row.directory, localDocker)
    || row.branch !== undefined && typeof row.branch !== 'string') throw new Error('Invalid isolated clone intent');
  normalizeGitHubRepository(row.repoUrl);
  if (typeof row.branch === 'string') {
    if (localDocker) {
      if (!row.branch || row.branch.length > 255 || row.branch.startsWith('-') || /[\x00-\x20\x7f]/.test(row.branch)) throw new Error('Invalid local clone branch');
    } else assertBranch(row.branch);
  }

  return { repoUrl: row.repoUrl, ...(typeof row.branch === 'string' ? {branch: row.branch} : {}),
    ...(typeof row.directory === 'string' ? {directory: row.directory} : {}) };
}

export function cloneBytes(input: unknown): { contents: CloneContents; data: Buffer } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid clone bundle');
  const value = input as CloneContents;
  if (Object.keys(value).sort((left, right) => Number(left > right) - Number(left < right)).join(',') !== 'branch,bundle,bytes,intent,oid,sha256') throw new Error('Invalid clone fields');
  const intent = cloneIntent(value.intent);
  if (typeof value.branch !== 'string' || intent.branch !== undefined && intent.branch !== value.branch) throw new Error('Clone branch differs');
  assertBranch(value.branch);
  if (typeof value.oid !== 'string' || typeof value.sha256 !== 'string' || !/^[0-9a-f]{40}$/.test(value.oid) || !/^[0-9a-f]{64}$/.test(value.sha256) || !Number.isSafeInteger(value.bytes)
    || value.bytes <= 0 || value.bytes > MAX_CLONE_BYTES || typeof value.bundle !== 'string'
    || value.bundle.length !== 4 * Math.ceil(value.bytes / 3)) throw new Error('Invalid clone representation');
  const data = Buffer.from(value.bundle, 'base64');
  if (data.length !== value.bytes || data.toString('base64') !== value.bundle || createHash('sha256').update(data).digest('hex') !== value.sha256)
    throw new Error('Clone bundle digest differs');

  return {contents: {...value,intent}, data};
}
