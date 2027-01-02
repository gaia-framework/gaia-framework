import { CheckNotStarted } from '../../domain/Session.js';
import { browserPolicy, browserResources } from '@gaia-framework/action-executor-core/debug';
import { pushGithub } from './GithubPush.js';
import { taskBranch } from './TaskBranch.js';
import { replayBranch, type ReplayTask } from './BranchRebase.js';
import { GithubSyncError } from './GithubSync.js';
import { previewMerge, sourceTip, unresolved } from './FileMerge.js';
import type { GitHubInteractiveCredentialProvider } from '../../../../shared/integrations/github/GitHubInteractiveCredentialProvider.js';
import type { GitHubInstallationTokenProvider } from '../../../../shared/integrations/github/GitHubInstallationTokenProvider.js';
import {
  stagePatch,
  checkoutCapacity,
  transferCheckout,
  fileWindow,
  type FileWindow,
} from '@gaia-framework/action-executor-core/checkout';
import { GithubPublication, githubRepository, type GithubRepositoryReader } from './GithubPublication.js';
import { command, runtimeEnv } from './RepositoryCommand.js';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { link, realpath, rm, unlink } from 'node:fs/promises';
import {
  allowedPath,
  requireCode,
  type Config,
  type Grant,
  type Task,
  type Check,
  type Review,
} from '../../domain/Session.js';

export { command, runtimeEnv } from './RepositoryCommand.js';

const limit = 256 * 1024;

// Git stages a new pack in its source object store, then links or renames
// it into place. A bind mount can block both even with matching device IDs.
// Probe with the disposable bare source's HEAD, never any task file.
async function canInstallPack(directory: string, packs: string) {
  const probe = join(packs, '.gaia-' + randomUUID());
  try {
    await link(join(directory, 'HEAD'), probe);
  } catch {
    return false;
  }
  await unlink(probe);
  return true;
}

/** Resolved by the Code host. Never populate this from tool arguments. */
export type GithubSyncTarget = {
  head: string;
  reader: GithubRepositoryReader;
  signal: AbortSignal;
};

export class Repository {
  readonly root: string;

  constructor(
    private readonly config: Config,
    private readonly grant: Grant,
    private readonly task: Task,
    private readonly tokens?: GitHubInstallationTokenProvider | GitHubInteractiveCredentialProvider,
  ) {
    this.root = join(config.directory, task.id + '.git');
  }

  private git(args: string[], input?: string, signal?: AbortSignal) {
    signal?.throwIfAborted();
    return command(
      'git',
      ['-c', 'core.hooksPath=/dev/null', '-c', 'core.quotePath=false', ...args],
      this.root,
      input,
      signal,
    ).then((b) => b.toString());
  }

  async nameBranch(branch: string) {
    const original = this.task.branch;
    requireCode(original === 'gaia/' + this.task.id && !this.task.commitSha);
    taskBranch({ id: this.task.id, branchName: branch }, this.grant.branch);
    requireCode((await this.git(['rev-parse', 'refs/heads/' + original])).trim() === this.task.base);
    await this.git(['branch', '-m', '--', original, branch]);
  }

  async clone(signal?: AbortSignal) {
    const g = this.grant;
    requireCode(g.source && !g.local && isAbsolute(g.source) && /^[a-zA-Z0-9][\w./-]*$/.test(g.branch));
    const location = await realpath(g.source);
    signal?.throwIfAborted();
    await command(
      'git',
      [
        'clone',
        '--bare',
        '--single-branch',
        '--no-tags',
        '--no-local',
        '--branch',
        g.branch,
        '--',
        location,
        this.root,
      ],
      this.config.directory,
      undefined,
      signal,
    );
    // A tag with the same name must never replace a branch removed during checkout.
    requireCode((await this.git(['symbolic-ref', '-q', 'HEAD'])).trim() === 'refs/heads/' + g.branch);
    const head = (await this.git(['rev-parse', 'HEAD'])).trim();
    await this.git(['read-tree', head]);
    this.task.base = head;
    this.task.branch = taskBranch(this.task, g.branch);
    if (g.github) {
      this.task.github = true;
      this.task.destination =
        'github.com/' + githubRepository(g) + ' / ' + this.task.branch + ' → ' + g.branch;
    }
    if (g.publish) this.task.destination = g.name + ' / ' + this.task.branch;
    await this.git(['update-ref', 'refs/heads/' + this.task.branch, head]);
  }

  async page(input: FileWindow) {
    return fileWindow(await this.entries(), input);
  }

  async entries(path?: string, signal?: AbortSignal) {
    // Read a single tab or linked stylesheet without serializing the entire index.
    // Git can also return descendants of a directory or a case-insensitive match.
    const scope = path === undefined ? [] : ['--', path];
    const listing = await this.git(
      ['--literal-pathspecs', 'ls-files', '-s', '-z', ...scope],
      undefined,
      signal,
    );
    const files = listing
      .split('\0')
      .filter(Boolean)
      .map((line) => {
        const i = line.indexOf('\t');
        const [mode, hash] = line.slice(0, i).split(' ');
        return { path: line.slice(i + 1), mode, hash };
      });
    return files.filter(
      (file) =>
        (path === undefined || file.path === path) &&
        allowedPath(file.path) &&
        ['100644', '100755'].includes(file.mode),
    );
  }

  async file(path: string, signal?: AbortSignal) {
    requireCode(allowedPath(path));
    const [entry] = await this.entries(path, signal);
    requireCode(entry, 'File unavailable', 404);
    const size = Number(await this.git(['cat-file', '-s', entry.hash], undefined, signal));
    requireCode(size <= limit, 'Binary or large file', 422);
    const bytes = await command('git', ['cat-file', 'blob', entry.hash], this.root, '', signal);
    requireCode(
      bytes.length === size && !bytes.includes(0) && Buffer.from(bytes.toString()).equals(bytes),
      'Binary or large file',
      422,
    );
    return { path, content: bytes.toString(), revision: entry.hash };
  }
  private readonly mergeGit = (args: string[], cwd: string) =>
    command('git', ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args], cwd);

  private async fetchGithub({ head, reader, signal }: GithubSyncTarget) {
    requireCode(this.grant.github?.paired && this.task.github && /^[0-9a-f]{40}$/.test(head),
      'GitHub synchronization unavailable.', 403);
    const base = this.task.base;
    requireCode(base && /^[0-9a-f]{40}$/.test(base), 'Invalid task base.', 409);
    signal.throwIfAborted();
    if (head === base) return;
    // Reuse verified commit objects on a follow-up preview or apply. No
    // credential, tracking ref or GitHub URL enters the task repository.
    const type = await this.git(['--no-replace-objects', 'cat-file', '-t', head], undefined, signal).catch(() => '');
    if (type.trim() === 'commit') return;
    signal.throwIfAborted();
    await reader.withSyncSource(head, async ({ directory }) => {
      const options = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null'];
      const common = await command('git', [...options, 'merge-base', base, head], directory, '', signal)
        .then(result => result.toString().trim()).catch(() => '');
      signal.throwIfAborted();
      if (common !== base) throw new GithubSyncError('history-diverged');
      // The authenticated source has already verified the incoming objects.
      // Have Git install just the reachable range as a self-contained pack
      // and index, reusing compressed objects without a second upload-pack.
      const packs = join(this.root, 'objects', 'pack');
      if (!await canInstallPack(directory, packs)) {
        // Across filesystems, let Git stream and verify the same pinned
        // commit locally. No additional GitHub request or credential.
        await this.git([...options, '-c', 'fetch.fsckObjects=true', '-c', 'fetch.unpackLimit=1',
          'fetch', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance',
          '--', directory, head], undefined, signal);
        return;
      }
      const prefix = join(packs, 'pack');
      const hash = await command('git', [...options, 'pack-objects', '--revs', '--window=0', '--threads=1', prefix],
        directory, head + '\n^' + base + '\n', signal, undefined, { githubSync: 'pack' });
      requireCode(/^[0-9a-f]{40}$/.test(hash.toString().trim()), 'Invalid GitHub pack.', 409);
    }, signal, { directory: this.root, base });
  }

  async sync(operation: 'fetch' | 'pull' | 'merge' | 'rebase', input: Record<string, unknown>, verify: () => Promise<void>,
    github?: GithubSyncTarget) {
    const task = this.task;
    const head = task.commitSha ?? task.base;
    requireCode(head && !task.pushed && !task.pullRequest && !task.pendingPublication && !task.staged, 'Use a clean unpublished task.', 409);
    requireCode(task.base && task.branch === taskBranch(task, this.grant.branch), 'Checkout changed', 409);
    const [revision, refs] = await Promise.all([this.tree(github?.signal), this.git(
      ['--no-replace-objects', 'rev-parse', 'refs/heads/' + task.branch, head + '^{tree}', task.base + '^{commit}'],
      undefined, github?.signal)]);
    const [actual, committed, base] = refs.trim().split(/\r?\n/);
    requireCode(actual === head && base === task.base, 'Checkout changed', 409);
    requireCode(committed === revision,
      'Commit workspace edits before synchronizing.', 409);
    if (github) {
      await this.fetchGithub(github);
      const state = { base: task.base, head, revision, source: github.head, conflicts: [] };
      if (github.head === task.base) return { ...state, status: 'current' };
      if (operation === 'pull' && head !== task.base) {
        return { ...state, status: 'diverged', ready: false };
      }
    }
    // Replay needs the verified tree identity, never a rendered diff. The
    // original commit remains reachable from the pre-rebase ref on apply.
    const snapshot: ReplayTask = { ...task, commitSha: head, commitRevision: revision, state: 'review',
      review: { revision }, checkpoints: [...task.checkpoints] };
    const apply = input.apply === true && operation !== 'fetch';
    // A follow-up preview needs prior decisions to reach conflicts in later commits.
    // Only the verification callback below authorizes updating the task branch.
    const continuing = apply || input.expectedBase !== undefined || input.choices !== undefined;
    const result = await replayBranch(this.root, this.grant, snapshot, continuing ? {
      target: input.expectedBase, head, base: task.base, version: task.version, revision, choices: input.choices,
    } : undefined, apply ? verify : undefined, operation, github?.head);
    return this.finishSync(snapshot, result, apply);
  }

  private finishSync(snapshot: ReplayTask, result: Awaited<ReturnType<typeof replayBranch>>, apply: boolean) {
    const task = this.task;
    const response = { ...result, source: result.target };
    if (apply) {
      task.base = snapshot.base;
      task.commitSha = snapshot.commitSha === snapshot.base ? undefined : snapshot.commitSha;
      task.commitRevision = task.commitSha ? snapshot.commitRevision : undefined;
      task.lastTurn = undefined;
      task.checkpoints = snapshot.checkpoints;
      // The replay plan describes the pre-sync checkout. Report the actual refs
      // and tree even when a fast-forward leaves no separate task commit.
      return { ...response, status: 'applied', base: snapshot.base, head: snapshot.commitSha,
        revision: snapshot.commitRevision };
    }
    if (result.conflicts.length) return { ...response, status: 'conflict' };
    return { ...response, status: result.target === task.base ? 'current' : 'preview' };
  }

  rebase(input?: Record<string, unknown>, confirm?: () => Promise<void>) {
    return replayBranch(this.root, this.grant, this.task, input, confirm);
  }

  async mergePreview(path: string) {
    return previewMerge(
      this.mergeGit,
      this.grant,
      this.root,
      this.task.base,
      await this.file(path),
      runtimeEnv('git'),
    );
  }

  async validateResolution(expected: string, content: unknown) {
    requireCode(
      typeof content === 'string' && !unresolved(content),
      'Resolve all conflict markers before saving',
      409,
    );
    requireCode(
      (await sourceTip(this.mergeGit, this.grant)) === expected,
      'The target branch changed. Compare again.',
      409,
    );
  }

  async edit(path: string, content: string, revision: string, remove = false) {
    requireCode(
      allowedPath(path) &&
        typeof content === 'string' &&
        Buffer.byteLength(content) <= limit &&
        !content.includes('\0'),
    );
    const [file] = await this.entries(path);
    requireCode((file?.hash ?? 'new') === revision, 'File changed. Refresh the review.', 409);
    if (remove) {
      requireCode(file);
      await this.git(
        ['update-index', '-z', '--index-info'],
        '0 ' + '0'.repeat(file.hash.length) + '\t' + path + '\0',
      );
      return;
    }
    const hash = (await this.git(['hash-object', '-w', '--stdin'], content)).trim();
    await this.git(['update-index', '--add', '--cacheinfo', file?.mode ?? '100644', hash, path]);
  }

  async tree(signal?: AbortSignal) {
    return (await this.git(['write-tree'], undefined, signal)).trim();
  }

  async review(checks: Check[] = []): Promise<Review> {
    const base = this.task.base!;
    const revision = await this.tree();
    await this.git(['update-ref', 'refs/gaia/checkpoints/' + revision, revision]);
    return this.compare(base, revision, checks);
  }

  async range(from: string, to: string) {
    const t = this.task;
    const choices = new Set([t.base, t.commitSha, t.staged, t.review?.revision, ...t.checkpoints]);
    requireCode(
      from !== to && choices.has(from) && choices.has(to),
      'Choose two saved revisions',
      409,
    );
    return this.compare(from, to, []);
  }

  async scoped(scope: string) {
    const t = this.task;
    requireCode(t.base && t.review, 'No review available', 409);
    const head = t.commitSha ?? t.base;
    const staged = t.staged ?? head;
    switch (scope) {
      case 'branch':
        return t.review;
      case 'last':
        requireCode(t.lastTurn, 'No saved turn comparison', 404);
        return this.compare(t.lastTurn.start, t.lastTurn.end, []);
      case 'committed':
        return this.compare(t.base, head, []);
      case 'uncommitted':
        return this.compare(head, t.review.revision, []);
      case 'unstaged':
        return this.compare(staged, t.review.revision, []);
      case 'staged':
        return this.compare(head, staged, []);
      default:
        requireCode(false, 'Unknown comparison');
    }
  }

  async stage(path: string, remove: boolean, selection?: string) {
    const t = this.task;
    requireCode(t.base && t.review);
    const head = t.commitSha ?? t.base;
    const comparison = await this.scoped(remove ? 'staged' : 'unstaged');
    const change = comparison.files.find((f) => f.path === path);
    requireCode(change, 'File is not in this comparison', 409);
    const index = join(this.root, randomUUID() + '.index');
    const git = async (args: string[], input = '') =>
      (await command('git', args, this.root, input, undefined, index)).toString();
    const stageFile = async (revision: string, hashLength: number) => {
      const previous = 'previous' in change ? change.previous : undefined;
      const paths = typeof previous === 'string' ? [previous, path] : [path];
      for (const name of paths) {
        const entry = await git([
          'ls-tree',
          '-z',
          remove ? head : revision,
          '--',
          ':(literal)' + name,
        ]);
        const line = entry
          ? entry.replace(' blob ', ' ')
          : '0 ' + '0'.repeat(hashLength) + '\t' + name + '\0';
        requireCode(!entry || /^100(644|755) blob /.test(entry));
        await git(['update-index', '-z', '--index-info'], line);
      }
    };
    try {
      await git(['read-tree', t.staged ?? head]);
      if (selection !== undefined) {
        const patch = stagePatch(comparison, path, selection);
        await git(['apply', '--cached', '--whitespace=nowarn', ...(remove ? ['--reverse'] : []), '-'], patch);
      } else {
        await stageFile(t.review.revision, t.base.length);
      }
      const tree = (await git(['write-tree'])).trim();
      await this.git(['update-ref', 'refs/gaia/stage', tree]);
      t.staged = tree;
    } finally {
      await rm(index, { force: true, maxRetries: 3 });
    }
  }

  async previewRestore(checkpoint: string) {
    requireCode(this.task.review && this.task.checkpoints.includes(checkpoint), 'Unknown checkpoint', 404);
    return this.compare(this.task.review.revision, checkpoint, []);
  }

  private async compare(base: string, revision: string, checks: Check[]): Promise<Review> {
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
        const paths = previous ? [previous, path] : [path];
        const patch = await this.git([
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--find-renames',
          base,
          revision,
          '--',
          ...paths.map((p) => ':(literal)' + p),
        ]);
        if (patch.includes('Binary files ')) truncated = true;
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

  async restore(tree: string) {
    requireCode(/^[0-9a-f]{40,64}$/.test(tree) && this.task.checkpoints.includes(tree));
    await this.git(['read-tree', tree]);
  }

  async commit(message: string, confirm?: () => Promise<void>) {
    const t = this.task,
      tree = await this.tree(),
      parent = t.commitSha ?? t.base!;
    const previous = (await this.git(['rev-parse', parent + '^{tree}'])).trim();
    requireCode(
      !t.staged || t.staged === previous || t.staged === tree,
      'Partial staging. Stage or unstage all files before committing.',
      409,
    );
    requireCode(tree === t.review?.revision && tree !== previous, 'No matching changes', 409);
    await confirm?.();
    const sha = (await this.git(['commit-tree', tree, '-p', parent, '-F', '-'], message)).trim();
    await this.git(['update-ref', 'refs/heads/' + t.branch, sha, parent]);
    t.staged = undefined;
    t.commitSha = sha;
    t.commitRevision = tree;
  }

  async verifyRetainedReview() {
    const t = this.task;
    requireCode(t.base && t.review && t.branch === taskBranch(t, this.grant.branch), 'Missing retained checkout', 409);
    requireCode(
      !t.github || t.pendingPublication || t.interruptedGithubHead,
      'Verify remote state with the repository administrator',
      409,
    );
    const ref = 'refs/heads/' + t.branch;
    const branch = (await this.git(['rev-parse', ref])).trim();
    requireCode(
      branch === (t.commitSha ?? t.base) && (await this.tree()) === t.review.revision,
      'Checkout changed. Manual review required.',
      409,
    );
    if (t.staged)
      requireCode(
        (await this.git(['rev-parse', 'refs/gaia/stage'])).trim() === t.staged,
        'Stage changed',
        409,
      );
    if (t.github) await new GithubPublication(this.grant, t, fetch, this.tokens).reconcile();
    if (this.grant.publish) {
      const dest = await realpath(this.grant.publish);
      const remote = (await command('git', ['for-each-ref', '--format=%(objectname)', ref], dest))
        .toString()
        .trim();
      requireCode(
        remote === (t.pendingPublication?.sha ?? t.pushed ?? ''),
        'Publication needs manual review',
        409,
      );
      if (t.pendingPublication) t.pushed = remote;
    }
  }

  async push(confirm?: () => Promise<void>, signal?: AbortSignal) {
    const dest = this.grant.publish;
    const t = this.task;
    requireCode(t.commitSha && t.pushed !== t.commitSha && t.branch === taskBranch(t, this.grant.branch));
    requireCode(
      (await this.git(['rev-parse', t.commitSha + '^{tree}'], undefined, signal)).trim() === (await this.tree(signal)),
      'Commit this revision first',
      409,
    );
    // Only a fast-forward of our previous publication (or creation of an absent branch).
    if (t.pushed) await this.git(['merge-base', '--is-ancestor', t.pushed, t.commitSha], undefined, signal);
    const ref = 'refs/heads/' + t.branch;
    const lease = '--force-with-lease=' + ref + ':' + (t.pushed ?? '');
    if (this.grant.github) {
      const publisher = new GithubPublication(this.grant, t, fetch, this.tokens);
      await pushGithub(t, publisher, this.root, confirm, signal);
      return;
    }
    requireCode(dest && isAbsolute(dest));
    const remote = await realpath(dest);
    requireCode(
      (await command('git', ['rev-parse', '--is-bare-repository'], remote, '', signal)).toString().trim() === 'true',
    );
    signal?.throwIfAborted();
    await confirm?.();
    signal?.throwIfAborted();
    await this.git(['push', '--porcelain', lease, '--', remote, t.commitSha + ':' + ref]);
    const published = await command('git', ['rev-parse', '--verify', ref], remote);
    if (published.toString().trim() !== t.commitSha) throw new Error('Unconfirmed branch update');
    t.pushed = t.commitSha;
  }

  transfer(
    entries: Awaited<ReturnType<Repository['entries']>>,
    docker: string[],
    command?: string,
    signal?: AbortSignal,
    checkHost?: 'managed',
  ) {
    return transferCheckout({
      entries,
      docker,
      root: this.root,
      command,
      checkHost,
      signal,
      gitEnv: runtimeEnv('git'),
      dockerEnv: runtimeEnv('docker'),
    });
  }

  sandbox(name: string, profile?: 'chromium') {
    return [
      '--name',
      name,
      '--pull=never',
      '--user',
      '1000:1000',
      '--network',
      'none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      ...(profile === 'chromium' ? browserResources : ['--pids-limit=96']),
      '--memory=' + (checkoutCapacity() + 384) + 'm',
      '--cpus=1',
      '--tmpfs',
      '/tmp:rw,size=96m',
      '--tmpfs',
      '/work:rw,uid=1000,gid=1000,size=' + checkoutCapacity() + 'm',
      '--workdir',
      '/work',
    ];
  }

  async execute(script: string, signal: AbortSignal, image = this.config.image, sandbox?: 'chromium') {
    return this.runCommand(script, signal, image, sandbox);
  }

  private async runCommand(
    script: string,
    signal: AbortSignal,
    image: string,
    mode?: 'chromium' | 'check',
  ) {
    const sandbox = mode === 'chromium' ? mode : undefined;
    const files = await this.entries().catch(error => {
      if (mode === 'check') throw new CheckNotStarted();
      throw error;
    });
    const name = 'gaia-code-' + randomUUID();
    try {
      const bytes = await this.transfer(
        files,
        [
          'run',
          '--rm',
          '-i',
          ...this.sandbox(name, sandbox),
          ...(sandbox === 'chromium' ? await browserPolicy() : []),
          '--entrypoint',
          'node',
          image,
        ],
        script,
        signal,
        mode === 'check' ? 'managed' : undefined,
      );
      const result = JSON.parse(bytes.toString());
      requireCode(typeof result.output === 'string' && Number.isInteger(result.exitCode));
      return { output: result.output.slice(-16000), exitCode: result.exitCode as number };
    } finally {
      await command('docker', ['rm', '-f', name], this.root).catch(() => {});
    }
  }

  async systemCommand(command: string, signal: AbortSignal) {
    return this.runCommand(command, signal, this.config.image, 'check');
  }

  async check(signal: AbortSignal): Promise<Check> {
    requireCode(this.grant.test?.trim(), 'No workspace check is configured for this repository.', 409);
    const r = await this.runCommand(this.grant.test, signal, this.config.image, 'check');
    return { name: this.grant.test, output: r.output, status: r.exitCode === 0 ? 'passed' : 'failed' };
  }
}
