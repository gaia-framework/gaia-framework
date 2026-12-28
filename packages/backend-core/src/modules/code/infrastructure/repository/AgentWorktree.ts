import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { allowedPath, requireCode } from '../../domain/Session.js';
import { command, type Repository } from './Repository.js';

type Revision = {
  mode: string;
  hash: string;
};

export type AgentFile = {
  path: string;
  base: string;
  revision: string;
  additions: number;
  deletions: number;
};

// A managed Code checkout stores its files in a Git index, never on the host
// filesystem. A linked worktree provides the same semantics with its own index.
// No repository scripts, filters, hooks or symlinks are checked out.
export class AgentWorktree {
  private readonly files = new Map<string, AgentFile>();
  private removed = false;

  private constructor(
    private readonly source: string,
    private readonly directory: string,
    private readonly base: string,
  ) {}

  static async open(repo: Pick<Repository, 'root'>, base: string) {
    requireCode(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base));
    const directory = join(repo.root, 'worker-' + randomUUID());
    const tree = new AgentWorktree(repo.root, directory, base);
    await tree.git(['worktree', 'add', '--no-checkout', '--detach', directory, 'HEAD'], repo.root);
    try {
      await tree.git(['read-tree', base]);
      return tree;
    } catch (error) {
      await tree.close();
      throw error;
    }
  }

  private async git(args: string[], cwd = this.directory, input = '') {
    requireCode(!this.removed, 'Worker checkout closed', 409);
    const result = await command('git', ['-c', 'core.hooksPath=/dev/null', '--literal-pathspecs', ...args], cwd, input);
    return result.toString();
  }

  private async entry(path: string): Promise<Revision> {
    requireCode(allowedPath(path));
    const raw = await this.git(['ls-files', '-s', '-z', '--', path]);
    if (!raw) return { mode: '100644', hash: 'new' };
    const match = /^(100644|100755) ([a-f0-9]+) 0\t([^\0]+)\0$/.exec(raw);
    requireCode(match && match[3] === path, 'Choose an ordinary text file', 422);
    return { mode: match[1], hash: match[2] };
  }

  // A worker may consult only text the lead has obtained through an approved
  // read in this turn, or a new revision saved by this same worker.
  async read(path: string, approved?: string) {
    const { hash } = await this.entry(path);
    const known = this.files.get(path)?.revision ?? approved;
    requireCode(hash !== 'new' && hash === known, 'Ask the lead to read this file first.', 403);
    return { path, content: await this.git(['cat-file', 'blob', hash]), revision: hash };
  }

  async write(path: string, content: string, revision: string, approved?: string) {
    requireCode(typeof content === 'string' && !content.includes('\0') &&
      Buffer.byteLength(content) <= 256 * 1024 && Buffer.from(content).toString() === content);
    requireCode(this.files.has(path) || this.files.size < 100, 'Worker review is full.', 422);
    const current = await this.entry(path);
    const previous = this.files.get(path);
    requireCode(current.hash === revision && (revision === 'new' || revision === (previous?.revision ?? approved)),
      'Read the approved revision before editing.', 409);
    const hash = (await this.git(['hash-object', '-w', '--stdin'], this.directory, content)).trim();
    await this.git(['update-index', '--add', '--cacheinfo', current.mode, hash, path]);
    const base = previous?.base ?? current.hash;
    if (hash === base) {
      this.files.delete(path);
      return;
    }

    const stats = await this.git([
      'diff', '--cached', '--no-ext-diff', '--no-textconv', '--text', '--numstat', '-z', this.base, '--', path,
    ]);
    const [added, removed] = stats.split('\t');
    requireCode(/^\d+$/.test(added) && /^\d+$/.test(removed), 'Could not measure worker changes', 409);
    const file = { path, base, revision: hash, additions: Number(added), deletions: Number(removed) };
    this.files.set(path, file);
    return file;
  }

  async patch(file: AgentFile) {
    return this.git([
      'diff', '--cached', '--no-ext-diff', '--no-textconv', '--text', this.base, '--', file.path,
    ]);
  }

  async close() {
    if (this.removed) return;
    await this.git(['worktree', 'remove', '--force', this.directory], this.source);
    this.removed = true;
  }
}
