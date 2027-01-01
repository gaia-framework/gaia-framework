import { mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { requireCode, type Task } from '../../domain/Session.js';
import type { GithubPublication } from './GithubPublication.js';
import { command } from './RepositoryCommand.js';

function remote(root: string, auth: string, args: string[], signal?: AbortSignal) {
  const options = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'http.followRedirects=false', '-c', 'credential.helper='];
  return command('git', [...options, ...args], root, '', signal, undefined, { githubAuth: auth });
}

type LocalExport = { baseBranch: string; receive: (path: string) => Promise<void> };

async function installPack(root: string, signal?: AbortSignal) {
  // Never expose a partially received pack to Git. Verify the complete file
  // against the downloaded base before installing it in this disposable repo.
  const hash = (await command('git', ['index-pack', '--strict', 'incoming.pack'], root, '', signal,
    undefined, { githubSync: 'pack' })).toString().trim();
  requireCode(/^[0-9a-f]{40}$/.test(hash), 'Invalid local export.', 409);
  const prefix = join(root, 'objects', 'pack', 'pack-' + hash);
  await rename(join(root, 'incoming.pack'), prefix + '.pack');
  await rename(join(root, 'incoming.idx'), prefix + '.idx');
}

async function importReview(root: string, task: Task, local: LocalExport, url: string, auth: string, signal?: AbortSignal) {
  const git = async (args: string[]) => (await command('git', args, root, '', signal)).toString().trim();
  const head = task.commitSha!;
  const base = task.base!;
  await git(['init', '--bare', '--template=', '-q']);
  // Only this new bare repository sees the server's GitHub credential.
  await remote(root, auth, ['fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', '--', url,
    'refs/heads/' + local.baseBranch], signal);
  requireCode(await git(['rev-parse', 'FETCH_HEAD']) === base, 'The GitHub base changed', 409);
  await installPack(root, signal);
  requireCode(await git(['rev-parse', head + '^{tree}']) === task.commitRevision, 'Unexpected commit tree', 409);
  await requireLinearHistory(root, head, base, signal);
}

/** Validate only the task range. Its approved base may itself be a merge commit. */
async function requireLinearHistory(root: string, head: string, base: string, signal?: AbortSignal) {
  const output = await command('git',
    ['--no-replace-objects', 'rev-list', '--parents', '--max-count=257', head, '^' + base], root, '', signal);
  const commits = output.toString().trim().split(/\r?\n/);
  requireCode(commits.length <= 256, 'Review a smaller commit range', 409);
  let expected = head;
  for (const line of commits) {
    const [sha, parent, other] = line.split(' ');
    requireCode(sha === expected && parent && !other, 'Expected linear task history', 409);
    expected = parent;
  }
  requireCode(expected === base, 'Unexpected commit ancestry', 409);
}

/** Both host types publish only a reviewed SHA and never overwrite an unrelated ref. */
export async function pushGithub(task: Task, publisher: GithubPublication, source: string | LocalExport,
                                 confirm?: () => Promise<void>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  requireCode(task.commitSha && task.commitSha !== task.pushed && !task.mergedSha, 'No new commit to push', 409);
  requireCode(task.base && /^[a-f0-9]{40}$/.test(task.base) && /^[a-f0-9]{40}$/.test(task.commitSha),
    'Unsupported Git object format', 409);
  if (typeof source === 'string') await requireLinearHistory(source, task.commitSha, task.base, signal);
  const ref = 'refs/heads/' + task.branch;
  const lease = '--force-with-lease=' + ref + ':' + (task.pushed ?? '');
  const root = typeof source === 'string' ? source : await mkdtemp(join(tmpdir(), 'gaia-code-publication-'));
  try {
    if (typeof source !== 'string') {
      await source.receive(join(root, 'incoming.pack'));
    }
    signal?.throwIfAborted();
    await publisher.push(
      // Once a push starts GitHub may accept it. Finish the publisher's remote readback even if stopped.
      (url, auth) => {
        signal?.throwIfAborted();
        return remote(root, auth, ['push', '--porcelain', lease, '--', url, task.commitSha + ':' + ref]);
      },
      async () => {
        signal?.throwIfAborted();
        await confirm?.();
        signal?.throwIfAborted();
      },
      async (url, auth) => {
        if (typeof source !== 'string') await importReview(root, task, source, url, auth, signal);
        if (task.pushed) await command('git', ['merge-base', '--is-ancestor', task.pushed, task.commitSha!], root, '', signal);
        const output = await remote(root, auth, ['ls-remote', '--refs', '--', url, ref], signal);
        const actual = output.toString().trim();
        requireCode(actual === (task.pushed ? task.pushed + '\t' + ref : ''),
          'The destination branch already exists or changed. Check GitHub.', 409);
      },
    );
    task.pushed = task.commitSha;
  } finally {
    if (typeof source !== 'string') await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}
