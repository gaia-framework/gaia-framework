import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const marker = '.gaia-temporary-git';
const owner = createHash('sha256').update(JSON.stringify([
  hostname(), process.getuid?.() ?? process.env.USERNAME,
])).digest('hex').slice(0, 24);

function exited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    // An inaccessible or reused PID is not proof that a transfer ended.
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

async function privateDirectory(path: string) {
  const info = await lstat(path);
  return info.isDirectory() && !info.isSymbolicLink() && await realpath(path) === path &&
    (!process.getuid || (info.uid === process.getuid() && (info.mode & 0o077) === 0));
}

async function reclaim(root: string, name: string) {
  const match = /^transfer-([1-9]\d{0,9})-[A-Za-z0-9]{6}$/.exec(name);
  if (!match || !exited(Number(match[1]))) return;
  const directory = join(root, name);
  if (!await privateDirectory(directory)) return;
  const tag = join(directory, marker);
  const info = await lstat(tag);
  if (!info.isFile() || info.size !== name.length || await readFile(tag, 'utf8') !== name) return;
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
}

/** Reclaim only marked Git transfers belonging to a dead process on this host.
 * The first allocation after restart also covers a hard kill that bypassed finally. */
export class GitScratch {
  private startup?: Promise<void>;

  constructor(private readonly parent: string = tmpdir()) {}

  private async recover(root: string) {
    for (const name of await readdir(root)) {
      await reclaim(root, name).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') console.warn('Unable to reclaim a temporary Git transfer');
      });
    }
  }

  async create() {
    const root = join(await realpath(this.parent), 'gaia-code-git-v1-' + owner);
    await mkdir(root, { mode: 0o700, recursive: true });
    if (!await privateDirectory(root)) throw new Error('Private Git storage unavailable');
    this.startup ??= this.recover(root);
    await this.startup;
    const directory = await mkdtemp(join(root, 'transfer-' + process.pid + '-'));
    try {
      await writeFile(join(directory, marker), basename(directory), { flag: 'wx', mode: 0o600 });
      return directory;
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
}

export const gitScratch = new GitScratch();
