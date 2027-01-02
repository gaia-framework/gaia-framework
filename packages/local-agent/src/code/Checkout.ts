import { validTaskBranch, stagePatch, fileWindow, type FileWindow } from '@gaia-framework/action-executor-core/checkout';
import { createHash, randomUUID } from 'node:crypto';
import { join, relative, dirname } from 'node:path';
import { readFile, lstat, realpath, writeFile, rename, unlink, mkdir, rm } from 'node:fs/promises';
import { guard, git, verify, canonical, sourceLineEndings, type LocalGrant } from './Grant.js';
import { debugLease } from './DebugLease.js';
import { requireClean, syncCheckout, syncGithub } from './CheckoutSync.js';
import type { GitEndpoint } from './GitStream.js';
import { GithubPacks } from './GithubPacks.js';
import { runCheck, runtimeEnv } from './Sandbox.js';

export function allowedPath(path: string) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length < 512 &&
    !/[\\:\x00-\x1f]/.test(path) &&
    path
      .split('/')
      .every(
        (part) =>
          !!part &&
          !/[. ]$/.test(part) &&
          !/^(con|prn|aux|nul|com\d|lpt\d|git~\d)(\.|$)/i.test(part) &&
          !/^(?:\.{1,2}|\.git|\.env(?:\..*)?|\.ssh|\.npmrc|\.netrc|id_rsa|.*\.(?:key|pem|pfx|p12))$/i.test(
            part,
          ),
      )
  );
}

type Check = { name: string; output: string; status: 'passed' | 'failed' };

export type Scope = {
  id: string;
  owner: string;
  accessMode?: 'read' | 'workspace' | 'full';
  branch: string;
  expectedBase?: string;
  branchName?: string;
  baseBranch?: string;
  base?: string;
  commitSha?: string;
  review?: string;
  start?: string;
  end?: string;
  checkpoint?: string;
};

const valid = (hash?: string) => !!hash && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(hash);

/** Only visible checkout reads may report a recoverable miss to the Code host. */
export class CheckoutFileUnavailable extends Error {}
export class CheckoutFileNotText extends Error {}

export class Checkout {
  checkStarted = false;
  readonly root: string;
  readonly index: string;
  readonly branch: string;

  constructor(
    readonly grant: LocalGrant,
    readonly task: Scope,
    readonly ensure: () => Promise<void>,
    private readonly allowBranches = false,
    private readonly packs = new GithubPacks(),
    private readonly endpoint?: GitEndpoint,
  ) {
    if (task.baseBranch !== undefined && task.baseBranch !== grant.branch) {
      guard(allowBranches && validTaskBranch(task.baseBranch, grant.branch));
      this.grant = { ...grant, branch: task.baseBranch };
    }
    this.root = join(grant.worktrees, task.id);
    this.index = join(grant.worktrees, randomUUID() + '.index');
    this.branch = task.branchName ?? 'gaia/' + task.id;
    guard(validTaskBranch(this.branch, this.grant.branch));
  }

  private git(args: string[]) {
    return git(this.root, args);
  }

  private idx(args: string[]) {
    return git(this.root, args, this.index);
  }

  async attach(create: boolean) {
    const g = this.grant;
    await canonical(g.worktrees);
    const source = await verify(g.repository);
    if (create) {
      guard(!this.task.base && this.task.branch === (this.task.branchName ?? g.branch));
      if (this.task.branchName) guard(this.task.baseBranch === g.branch);
      const base = (
        await git(g.repository, ['rev-parse', '--verify', 'refs/heads/' + g.branch + '^{commit}'])
      ).trim();
      guard(valid(base) && (!this.task.expectedBase || this.task.expectedBase === base));
      const list = await git(g.repository, ['ls-tree', '-rz', base]);
      guard(!list.split('\0').some((line) => line && !/^100(644|755) blob /.test(line)));
      await this.ensure();
      await git(g.repository, ['worktree', 'add', '--no-track', '-b', this.branch, '--', this.root, base]);
      this.task.base = base;
    }
    const current = await verify(this.root, true);
    guard(current.common === source.common && current.branch === 'refs/heads/' + this.branch);
    guard(valid(this.task.base) && current.head === (this.task.commitSha ?? this.task.base));
    return { base: this.task.base, branch: this.branch };
  }

  // Re-hash actual content in bounded, read-only Git processes. Comparing
  // timestamps would miss edits by tools preserving file size and mtime.
  private async changedPaths(files: string[], tracked: Map<string, string>) {
    const changed = new Set<string>();
    const candidates: string[] = [];
    let bytes = 0;
    const checked = new Set<string>();
    for (let i = 0; i < files.length; i += 96) {
      const batch = files.slice(i, i + 96);
      const groups = new Set(batch.map((file) => dirname(file)));
      await Promise.all([...groups].map(async parent => {
        if (parent === '.' || checked.has(parent)) return;
        try {
          await canonical(join(this.root, parent));
          checked.add(parent);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
      }));
      await Promise.all(
        batch.map(async (name) => {
          const dest = join(this.root, name);
          try {
            const info = await lstat(dest);
            guard(info.isFile() && info.nlink === 1 && relative(dest, await realpath(dest)) === '');
            if (!tracked.has(name) || info.mode & 0o100) changed.add(name);
            else {
              candidates.push(name);
              bytes += info.size;
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            changed.add(name);
          }
        }),
      );
    }
    // A few large blobs can dominate a full scan. Reuse the stat data to
    // increase parallelism without starting extra Git processes on small trees.
    const bySize = Math.min(4, Math.ceil(bytes / (128 * 1024 * 1024)));
    const workers = Math.min(6, candidates.length, Math.max(bySize, Math.ceil(candidates.length / 512)));
    const batches = Array.from({ length: workers }, (_, i) =>
      candidates.slice(
        Math.floor((candidates.length * i) / workers),
        Math.floor((candidates.length * (i + 1)) / workers),
      ),
    );
    await Promise.all(
      batches.map(async (batch) => {
        // --stdin-paths accepts Git C-quoted names. Path policy rejects control
        // characters and backslashes. Match each returned OID to the same slot.
        const input = batch.map((name) => JSON.stringify(name)).join('\n') + '\n';
        const output = await git(this.root, ['hash-object', '--stdin-paths'], this.index, input);
        const ids = output.trimEnd().split('\n');
        guard(ids.length === batch.length && ids.every(valid));
        batch.forEach((name, i) => {
          if (tracked.get(name) !== ids[i]) changed.add(name);
        });
      }),
    );
    return files.filter((name) => changed.has(name));
  }

  // Track the visible working files in a throwaway index. Do not stage IDE changes.
  async tree() {
    await this.idx(['read-tree', 'HEAD']);
    // The tag distinguishes untracked names from index metadata, even if
    // an untracked name looks like an index record. Use a single listing.
    const listing = await this.idx(['ls-files', '-t', '-s', '-co', '--exclude-standard', '-z']);
    const files: string[] = [];
    const tracked = new Map<string, string>();
    for (const line of listing.split('\0')) {
      if (!line) continue;
      const untracked = line.startsWith('? ');
      guard(untracked || /^H 100(644|755) (?:[a-f0-9]{40}|[a-f0-9]{64}) 0\t/.test(line));
      const name = untracked ? line.slice(2) : line.slice(line.indexOf('\t') + 1);
      if (!allowedPath(name)) continue;
      guard(!name.includes('\uFFFD'));
      files.push(name);
      // Let Git resolve executable modes through update-index.
      if (line.startsWith('H 100644 ')) tracked.set(name, line.split(' ', 3)[2]);
    }
    const paths = await this.changedPaths(files, tracked);
    if (paths.length) {
      await git(
        this.root,
        ['update-index', '--add', '--remove', '-z', '--stdin'],
        this.index,
        paths.join('\0') + '\0',
      );
      const list = await this.idx(['ls-files', '-s', '-z']);
      guard(!list.split('\0').some((line) => line && !/^100(644|755) /.test(line)));
    }
    const revision = (await this.idx(['write-tree'])).trim();
    guard(valid(revision));
    return revision;
  }

  // Browsing returns path names only. Bind cursors to the exact visible names,
  // and keep content verification on reads, edits, checks and publication.
  private async browse(page: FileWindow) {
    await this.idx(['read-tree', 'HEAD']);
    const deleted = new Set((await this.idx(['ls-files', '--deleted', '-z'])).split('\0'));
    const names = (await this.idx(['ls-files', '-co', '--exclude-standard', '-z']))
      .split('\0')
      .filter((name) => !deleted.has(name) && allowedPath(name))
      .sort();
    const result = fileWindow(
      names.map((path) => ({ path, hash: '' })),
      page,
    );
    await Promise.all(result.files.map(async (name) => guard((await this.path(name)).info)));
    return result;
  }

  async entries() {
    const lines = await this.idx(['ls-files', '-s', '-z']);
    return lines
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const [mode, hash] = line.split(' ', 2);
        return { path: line.slice(line.indexOf('\t') + 1), mode, hash };
      })
      .filter((e) => allowedPath(e.path));
  }

  private async path(name: string, create = false) {
    guard(allowedPath(name));
    let dir = this.root;
    const parts = name.split('/'),
      last = parts.pop()!;
    for (const part of parts) {
      dir = join(dir, part);
      if (create)
        await mkdir(dir).catch((e) => {
          if (e.code !== 'EEXIST') throw e;
        });
      await canonical(dir).catch(error => {
        if (!create && error.code === 'ENOENT') throw new CheckoutFileUnavailable();
        throw error;
      });
    }
    const dest = join(dir, last);
    const info = await lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
    if (info) guard(info.isFile() && info.nlink === 1 && relative(dest, await realpath(dest)) === '');
    return { dest, info };
  }

  // Resolve one literal path in the same HEAD + visible files view as tree().
  // A read or compare-and-swap edit must not hash unrelated working files.
  private async visible(path: string) {
    guard(allowedPath(path));
    const { info } = await this.path(path);
    if (!info) return false;
    const list = await this.idx(['ls-files', '-co', '--exclude-standard', '-z', '--', path]);
    return list.split('\0').includes(path);
  }

  async file(path: string) {
    if (!await this.visible(path)) throw new CheckoutFileUnavailable();
    const { dest, info } = await this.path(path);
    guard(info);
    if (info.size > 256 * 1024) throw new CheckoutFileNotText();
    const bytes = await readFile(dest);
    if (bytes.length > 256 * 1024 || bytes.includes(0) || !Buffer.from(bytes.toString()).equals(bytes)) {
      throw new CheckoutFileNotText();
    }
    const revision = createHash('sha256').update(bytes).digest('hex');
    return { path, content: bytes.toString(), revision };
  }

  async edit(path: string, content: string, revision: string, remove: boolean) {
    guard(typeof content === 'string' && !content.includes('\0') && Buffer.byteLength(content) <= 256 * 1024);
    const file = await this.visible(path);
    guard((file ? (await this.file(path)).revision : 'new') === revision);
    await this.ensure();
    const { dest, info } = await this.path(path, !file);
    guard(!!info === !!file);
    if (!file) {
      guard(!remove);
      // git check-ignore exits 1 for a visible path and fails closed for other errors.
      const ignored = await this.git(['check-ignore', '--no-index', '--', path]).catch((error) => {
        if (error.code !== 1) throw error;
        return '';
      });
      guard(!ignored);
      await this.ensure();
      await writeFile(dest, content, { flag: 'wx', mode: 0o600 });
      return;
    }
    const temp = join(dirname(dest), '.gaia-' + randomUUID());
    if (!remove) await writeFile(temp, content, { flag: 'wx', mode: info!.mode });
    try {
      await this.ensure();
      const current = await this.path(path);
      guard(current.info?.ino === info!.ino && (await this.file(path)).revision === revision);
      if (remove) await unlink(dest);
      else await rename(temp, dest);
    } finally {
      if (!remove) await rm(temp, { force: true });
    }
  }

  private async compare(base: string, revision: string, checks: Check[]) {
    guard(valid(base) && valid(revision));
    const raw = (
      await this.git([
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--find-renames',
        '--name-status',
        '-z',
        base,
        revision,
      ])
    ).split('\0');
    const files = [];
    let diff = '',
      truncated = false;
    for (let i = 0; i + 1 < raw.length;) {
      const status = raw[i++];
      const previous = status.startsWith('R') ? raw[i++] : undefined;
      const path = raw[i++];
      if (!allowedPath(path) || (previous && !allowedPath(previous)) || files.length >= 100) {
        truncated = true;
        continue;
      }
      files.push({ status, path, previous });
      if (diff.length < 60000) {
        const patch = await this.filePatch(base, revision, path, previous);
        if (!patch || patch.includes('Binary files ')) truncated = true;
        diff += patch;
      } else truncated = true;
    }
    return {
      base,
      revision,
      files,
      diff: diff.slice(0, 60000),
      truncated: truncated || diff.length > 60000,
      checks,
    };
  }

  private filePatch(base: string, revision: string, path: string, previous?: string) {
    const paths = previous ? [previous, path] : [path];
    return this.git([
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--find-renames',
      base,
      revision,
      '--',
      ...paths,
    ]);
  }

  async dispatch(op: string, args: any[], signal?: AbortSignal) {
    try {
      if (op === 'branches') return await this.listBranches();
      if (op === 'inspect') return await this.inspectRepository();
      if (op === 'syncGithubStream') return await this.receivePack(args, signal);
      if (op === 'publicationStream') return await this.publishPack(args, signal);
      const bound = await this.attach(op === 'clone');
      if (op === 'clone') {
        const destination = this.grant.githubRepository;
        return destination && args[0] === destination ? { ...bound, exportAllowed: true } : bound;
      }
      return await this.dispatchAttached(op, args, signal);
    } finally {
      await rm(this.index, { force: true });
    }
  }

  private async dispatchAttached(op: string, args: any[], signal?: AbortSignal) {
    const t = this.task;
    if (op === 'nameBranch') {
      const [branch] = args;
      guard(!t.branchName && !t.commitSha && this.branch === 'gaia/' + t.id &&
        typeof branch === 'string' && validTaskBranch(branch, this.grant.branch));
      await this.ensure();
      await this.git(['branch', '-m', '--', this.branch, branch]);
      return branch;
    }
    if (op === 'location') return { directory: this.root };
    if (op === 'last') return await this.compare(t.start!, t.end!, []);
    if (op === 'entries' && args[0]) return await this.browse(args[0]);
    if (op === 'file' || op === 'edit') {
      await this.idx(['read-tree', 'HEAD']);
      if (op === 'file') return await this.file(args[0]);
      return await this.edit(args[0], args[1], args[2], args[3]);
    }
    return await this.dispatchSnapshot(op, args, signal);
  }

  private async listBranches() {
    const t = this.task;
    guard(this.allowBranches && t.branch === this.grant.branch && !t.base);
    await verify(this.grant.repository);
    const output = await git(this.grant.repository,
      ['for-each-ref', '--sort=refname', '--count=501', '--format=%(refname:strip=2)', '--', 'refs/heads/']);
    const refs = output.split(/\r?\n/).filter(Boolean);
    const names = refs.filter(name => validTaskBranch(name, this.grant.branch));
    await this.ensure();
    return { branches: names.slice(0, 499), truncated: refs.length > 500 || names.length > 499 };
  }

  private async dispatchSnapshot(op: string, args: any[], signal?: AbortSignal) {
    const t = this.task;
    const revision = await this.tree();
    const head = t.commitSha ?? t.base!;
    if (op === 'tree') return revision;
    if (op === 'entries') return await this.entries();
    if (op === 'review') {
      await this.git(['update-ref', 'refs/gaia/checkpoints/' + t.id + '/' + revision, revision]);
      return await this.compare(t.base!, revision, []);
    }
    if (op === 'check') {
      guard(revision === args[0]);
      const files = await this.entries();
      this.checkStarted = true;
      const result = await runCheck(this.grant, this.root, files, signal);
      guard(revision === (await this.tree()));
      return result;
    }
    // A signed GitHub lookup can establish the first revision itself.
    // prepare() still verifies the live contents, index and HEAD. Transfers
    // and requests with a task commit must already pin that revision.
    guard(t.review === revision || (op === 'syncGithub' && t.review === undefined && !t.commitSha));
    if (op === 'sync' || op === 'syncGithub') {
      this.requireSyncAccess(args);
      const sync = op === 'sync' ? syncCheckout : syncGithub;
      return await sync(this, args[0], head, revision, allowedPath);
    }
    if (op === 'debug') {
      guard(this.grant.debug === true);
      return await debugLease(
        t.id,
        args[0],
        args[1],
        {
          root: this.root,
          revision,
          tree: () => this.tree(),
          files: () => this.entries(),
          gitEnv: runtimeEnv('git'),
          dockerEnv: runtimeEnv('docker'),
        },
        this.ensure,
      );
    }
    return await this.dispatchReview(op, args, head, revision);
  }

  private requireSyncAccess(args: unknown[]) {
    const { accessMode } = this.task;
    guard(args.length === 1 && (accessMode === undefined || accessMode === 'workspace' || accessMode === 'full'));
  }

  private async verifyTransfer(stage?: 'before-download' | 'before-import') {
    await this.attach(false);
    const revision = this.task.review;
    guard(revision && valid(revision));
    // Downloads enter an anonymous scratch file. A full rehash is mandatory
    // before installing objects, and on both sides of an outbound transfer.
    if (stage !== 'before-download') guard(await this.tree() === revision);
    await requireClean(this, this.task.commitSha ?? this.task.base!, revision);
    await this.ensure();
  }

  private receivePack(args: any[], signal?: AbortSignal) {
    this.requireSyncAccess(args);
    guard(this.endpoint);
    return this.packs.receive(this, args[0], this.endpoint, stage => this.verifyTransfer(stage), signal);
  }

  private async publishPack(args: any[], signal?: AbortSignal) {
    const { base, commitSha, accessMode } = this.task;
    guard(this.endpoint && args.length === 2 && args[1]);
    guard(accessMode === undefined || accessMode === 'workspace' || accessMode === 'full');
    guard(this.grant.githubRepository && args[0] === this.grant.githubRepository);
    guard(base && valid(base) && commitSha && valid(commitSha));
    const verify = async () => {
      await this.verifyTransfer();
      guard((await this.git(['--no-replace-objects', 'rev-parse', commitSha + '^{tree}'])).trim() === this.task.review);
    };
    return this.packs.send(this, args[1].id, this.endpoint, verify, signal);
  }

  private async inspectRepository() {
    const t = this.task;
    guard(t.branch === this.grant.branch);
    const source = this.grant.repository;
    await verify(source);
    const base = (
      await git(source, ['rev-parse', '--verify', 'refs/heads/' + this.grant.branch + '^{commit}'])
    ).trim();
    const changes = (
      await git(source, [
        '-c',
        `core.autocrlf=${await sourceLineEndings(source)}`,
        '--no-optional-locks',
        'status',
        '--porcelain=v1',
        '--no-renames',
        '-z',
        '--untracked-files=normal',
      ])
    )
      .split('\0')
      .filter(Boolean);
    guard(valid(base));
    return {
      base,
      changed: changes.length,
      paths: changes
        .map((line) => line.slice(3))
        .filter(allowedPath)
        .slice(0, 12),
      check: !!this.grant.check,
    };
  }

  private async dispatchReview(op: string, args: unknown[], head: string, revision: string) {
    const t = this.task;
    const staged = (await this.git(['write-tree'])).trim();
    switch (op) {
      case 'verify':
        return true;
      case 'committed':
        return await this.compare(t.base!, head, []);
      case 'uncommitted':
        return await this.compare(head, revision, []);
      case 'unstaged':
        return await this.compare(staged, revision, []);
      case 'staged':
        return await this.compare(head, staged, []);
      case 'stageHunk':
        return this.stageHunk(args, head, revision, staged);
      case 'stage':
        return this.stageFile(args, head, revision, staged);
      case 'preview':
        return await this.compare(revision, t.checkpoint!, []);
      case 'commit': {
        const message = args[0];
        guard(typeof message === 'string' && message.length <= 500);
        const old = (await this.git(['rev-parse', 'HEAD^{tree}'])).trim();
        guard(old !== revision && (old === staged || staged === revision));
        const sha = (await this.git(['commit-tree', revision, '-p', head, '-m', message])).trim();
        await this.ensure();
        guard(valid(sha) && revision === (await this.tree()));
        await this.git(['update-ref', 'refs/heads/' + this.branch, sha, head]);
        if (staged !== revision) await this.git(['read-tree', revision]);
        return sha;
      }
      default:
        guard(false);
    }
  }

  private async stageHunk(args: unknown[], head: string, revision: string, staged: string) {
    const [name, undo, selection] = args;
    guard(typeof name === 'string' && allowedPath(name) && typeof undo === 'boolean' && typeof selection === 'string');
    const changes = await this.compare(undo ? head : staged, undo ? staged : revision, []);
    const patch = stagePatch(changes, name, selection);
    await this.ensure();
    guard((await this.git(['write-tree'])).trim() === staged);
    await git(
      this.root,
      ['apply', '--cached', '--whitespace=nowarn', ...(undo ? ['--reverse'] : []), '-'],
      undefined,
      patch,
    );
    return (await this.git(['write-tree'])).trim();
  }

  private async stageFile(args: unknown[], head: string, revision: string, staged: string) {
    const [name, undo] = args;
    guard(typeof name === 'string' && allowedPath(name));
    const change = (await this.compare(undo ? head : staged, undo ? staged : revision, [])).files.find(
      (e) => e.path === name,
    );
    guard(change);
    await this.ensure();
    guard((await this.git(['write-tree'])).trim() === staged);
    await this.git([
      'restore',
      '--staged',
      '--source=' + (undo ? head : revision),
      '--',
      ...(change.previous ? [change.previous] : []),
      name,
    ]);
    return (await this.git(['write-tree'])).trim();
  }
}
