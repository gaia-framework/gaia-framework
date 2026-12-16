import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { LockName } from './IsolatedResolver.js';
import { PreparationBlocked } from './ManifestPatch.js';
import {
  responseError,
  SourceError,
} from '../../../proactive-intelligence/infrastructure/connected/SourceChecks.js';

const unsupported = () => new SourceError('incomplete');
const maxFileBytes = 1024 * 1024;
const maxResponseBytes = 2 * maxFileBytes;
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const head = z.tuple([z.object({ sha, commit: z.object({ tree: z.object({ sha }) }) })]);
const entry = z.object({
  path: z.string(),
  mode: z.string(),
  type: z.string(),
  size: z.int().optional(),
  sha,
});
const tree = z.object({ truncated: z.literal(false), sha, tree: z.array(entry) });
const blob = z.object({ encoding: z.literal('base64'), sha, content: z.string() });
const managers = new Set<string>(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);
const conflicts = new Set(['npm-shrinkwrap.json', 'bun.lockb', 'bun.lock', '.pnpmfile.cjs']);

function member(path: string, patterns: string[]) {
  const parts = path.split('/');
  return patterns.some((pattern) => {
    const segments = pattern.split('/');
    return (
      parts.length === segments.length &&
      parts.every((part, index) => {
        if (segments[index] !== '*') return part === segments[index];
        return (
          /^[\w-][\w.-]{0,99}$/.test(part) &&
          !part.includes('..') &&
          !part.endsWith('.') &&
          part !== 'node_modules'
        );
      })
    );
  });
}

async function boundedJson(response: Response, signal: AbortSignal, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) throw unsupported();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      if (size + chunk.value.length > limit) throw unsupported();
      parts.push(chunk.value);
      size += chunk.value.length;
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8')) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** Read only pinned regular file blobs belonging to this repository. No checkout, links or hooks. */
export class PinnedSnapshot {
  constructor(
    private readonly repo: string,
    private readonly token: string,
    private readonly signal: AbortSignal,
  ) {}

  private async read<T>(path: string, schema: z.ZodType<T>, limit = maxResponseBytes): Promise<T> {
    this.signal.throwIfAborted();
    const response = await fetch('https://api.github.com/repos/' + this.repo + path, {
      redirect: 'error',
      signal: this.signal,
      cache: 'no-store',
      headers: {
        Authorization: 'Bearer ' + this.token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'GAIA-Activity',
      },
    });
    if (response.status !== 200 || response.redirected) {
      await response.body?.cancel().catch(() => undefined);
      throw responseError(response);
    }
    const parsed = schema.safeParse(await boundedJson(response, this.signal, limit));
    if (!parsed.success) throw unsupported();
    return parsed.data;
  }

  async rootTree(commit: string) {
    const [current] = await this.read('/commits?per_page=1', head);
    return current.sha === commit ? current.commit.tree.sha : undefined;
  }

  private async file(files: z.infer<typeof entry>[], path: string) {
    const matches = files.filter((file) => file.path === path);
    if (matches.length !== 1) throw unsupported();
    const [item] = matches;
    if (
      item.mode !== '100644' ||
      item.type !== 'blob' ||
      !item.size ||
      item.size < 0 ||
      item.size > maxFileBytes
    )
      throw unsupported();
    const data = await this.read('/git/blobs/' + item.sha, blob);
    const bytes = Buffer.from(data.content, 'base64');
    // SHA-1 is the object identifier required by this Git protocol. Artifact integrity uses SHA-2.
    const object = createHash('sha1')
      .update('blob ' + bytes.length + '\0')
      .update(bytes)
      .digest('hex');
    if (data.sha !== item.sha || item.size !== bytes.length || object !== item.sha) throw unsupported();
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  }

  async files(treeId: string) {
    const root = await this.read('/git/trees/' + treeId, tree);
    if (root.sha !== treeId || root.tree.some((file) => conflicts.has(file.path))) throw unsupported();
    const locks = root.tree.filter(({ path }) => managers.has(path));
    if (locks.length !== 1) throw unsupported();
    const lockName = locks[0].path as LockName;
    const manifest = await this.file(root.tree, 'package.json');
    const lock = await this.file(root.tree, lockName);
    const config =
      lockName === 'pnpm-lock.yaml' && root.tree.some((row) => row.path === 'pnpm-workspace.yaml')
        ? await this.file(root.tree, 'pnpm-workspace.yaml')
        : undefined;
    return { manifest, lock, lockName, config };
  }

  async members(treeId: string, patterns: string[]) {
    const members = new Map<string, string>();
    if (!patterns.length) return members;
    const root = await this.read('/git/trees/' + treeId + '?recursive=1', tree, 16 * maxFileBytes);
    if (root.sha !== treeId) throw unsupported();
    const manifests = root.tree.filter(
      ({ path }) => path.endsWith('/package.json') && member(path.slice(0, -13), patterns),
    );
    if (
      manifests.length > 64 ||
      manifests.reduce((total, row) => total + (row.size || 0), 0) > 2 * maxFileBytes
    )
      throw new PreparationBlocked(
        'Choose a repository with at most 64 workspaces and 2 MiB of workspace manifests.',
      );
    const paths = new Set(root.tree.map((row) => row.path));
    for (const { path } of manifests) {
      const directory = path.slice(0, -13);
      if ([...managers, ...conflicts].some((name) => paths.has(directory + '/' + name)))
        throw new PreparationBlocked('A nested lockfile or package manager hook requires review.');
      members.set(directory, await this.file(root.tree, path));
    }
    return members;
  }
}
