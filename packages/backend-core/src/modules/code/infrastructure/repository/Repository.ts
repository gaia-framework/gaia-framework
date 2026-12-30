import { browserPolicy, browserResources } from '@gaia-framework/action-executor-core/debug';
import { replayBranch } from './BranchRebase.js';
import { previewMerge, sourceTip, unresolved } from './FileMerge.js';
import type { GitHubInstallationTokenProvider } from '../../../../shared/integrations/github/GitHubInstallationTokenProvider.js';
import {
  hostExecutable,
  stagePatch,
  checkoutCapacity,
  transferCheckout,
  fileWindow,
  type FileWindow,
} from '@gaia-framework/action-executor-core/checkout';
import { GithubPublication, githubRepository } from './GithubPublication.js';
import { execFile } from 'node:child_process';
import { setImmediate as yieldToIO } from 'node:timers/promises';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { realpath, rm } from 'node:fs/promises';
import {
  allowedPath,
  requireCode,
  type Config,
  type Grant,
  type Task,
  type Check,
  type Review,
} from '../../domain/Session.js';

const limit = 256 * 1024;

export function runtimeEnv(program: string) {
  const temp = tmpdir();
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    ...(isAbsolute(temp) && { TEMP: temp, TMP: temp }),
    LANG: 'C.UTF-8',
  };
  if (program === 'git')
    Object.assign(env, {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: 'file',
      GIT_AUTHOR_NAME: 'GAIA Code',
      GIT_AUTHOR_EMAIL: 'code@localhost',
      GIT_COMMITTER_NAME: 'GAIA Code',
      GIT_COMMITTER_EMAIL: 'code@localhost',
    });
  else
    Object.assign(env, {
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE,
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA,
    });
  return env;
}

// Windows starts the child synchronously even with execFile. Spread bursts
// over event-loop turns so Stop and status requests can run between launches.
// Only the starts are paced. Already launched commands still run in parallel.
let nextLaunch = Promise.resolve();

export async function command(
  program: 'git' | 'docker',
  args: string[],
  cwd: string,
  input: string | Buffer = '',
  signal?: AbortSignal,
  indexFile?: string,
  { githubAuth, allowConflict = false }: { githubAuth?: string; allowConflict?: boolean } = {},
) {
  signal?.throwIfAborted();
  if (process.platform === 'win32') {
    const ready = nextLaunch;
    nextLaunch = ready.then(() => yieldToIO());
    await ready;
    signal?.throwIfAborted();
  }
  const env = runtimeEnv(program);
  if (indexFile) env.GIT_INDEX_FILE = indexFile;
  if (githubAuth && program === 'git') {
    env.GIT_ALLOW_PROTOCOL = 'https';
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraHeader';
    env.GIT_CONFIG_VALUE_0 = 'Authorization: ' + githubAuth;
  }
  const gitTimeout = args.includes('clone') ? 180000 : 30000;
  return new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      hostExecutable(program, cwd),
      args,
      {
        cwd,
        env,
        signal,
        windowsHide: true,
        timeout: program === 'git' ? gitTimeout : 42000,
        maxBuffer: 24 * 1024 * 1024,
        encoding: 'buffer',
      },
      (err, out) =>
        err && !(allowConflict && err.code === 1 && args.includes('merge-tree'))
          ? reject(new Error(program + ' operation failed'))
          : resolve(out),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

export class Repository {
  readonly root: string;

  constructor(
    private readonly config: Config,
    private readonly grant: Grant,
    private readonly task: Task,
    private readonly tokens?: GitHubInstallationTokenProvider,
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
    const head = (await this.git(['rev-parse', 'HEAD'])).trim();
    await this.git(['read-tree', head]);
    this.task.base = head;
    this.task.branch = 'gaia/' + this.task.id;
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

  async tree() {
    return (await this.git(['write-tree'])).trim();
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
    requireCode(t.base && t.review && t.branch === 'gaia/' + t.id, 'Missing retained checkout', 409);
    requireCode(
      !t.github || t.pendingPublication,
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

  async push(confirm?: () => Promise<void>) {
    const dest = this.grant.publish;
    const t = this.task;
    requireCode(t.commitSha && t.pushed !== t.commitSha && t.branch === 'gaia/' + t.id);
    requireCode(
      (await this.git(['rev-parse', t.commitSha + '^{tree}'])).trim() === (await this.tree()),
      'Commit this revision first',
      409,
    );
    // Only a fast-forward of our previous publication (or creation of an absent branch).
    if (t.pushed) await this.git(['merge-base', '--is-ancestor', t.pushed, t.commitSha]);
    const ref = 'refs/heads/' + t.branch;
    const lease = '--force-with-lease=' + ref + ':' + (t.pushed ?? '');
    if (this.grant.github) {
      const publisher = new GithubPublication(this.grant, t, fetch, this.tokens);
      await publisher.push(
        (url, auth) =>
          command(
            'git',
            [
              '-c',
              'core.hooksPath=/dev/null',
              '-c',
              'http.followRedirects=false',
              '-c',
              'credential.helper=',
              'push',
              '--porcelain',
              lease,
              '--',
              url,
              t.commitSha + ':refs/heads/' + t.branch,
            ],
            this.root,
            '',
            undefined,
            undefined,
            { githubAuth: auth },
          ),
        confirm,
      );
      t.pushed = t.commitSha;
      return;
    }
    requireCode(dest && isAbsolute(dest));
    const remote = await realpath(dest);
    requireCode(
      (await command('git', ['rev-parse', '--is-bare-repository'], remote)).toString().trim() === 'true',
    );
    await confirm?.();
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
    const files = await this.entries();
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

  async check(signal: AbortSignal): Promise<Check> {
    const r = await this.runCommand(this.grant.test, signal, this.config.image, 'check');
    return { name: this.grant.test, output: r.output, status: r.exitCode === 0 ? 'passed' : 'failed' };
  }
}
