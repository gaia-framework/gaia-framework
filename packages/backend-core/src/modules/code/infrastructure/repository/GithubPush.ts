import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { requireCode, type Task } from '../../domain/Session.js';
import type { GithubPublication } from './GithubPublication.js';
import { command } from './RepositoryCommand.js';

function remote(root: string, auth: string, args: string[]) {
  const options = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'http.followRedirects=false', '-c', 'credential.helper='];
  return command('git', [...options, ...args], root, '', undefined, undefined, { githubAuth: auth });
}

type LocalExport = { baseBranch: string; pack: AsyncIterable<Buffer> };

async function installPack(root: string) {
  // Never expose a partially received pack to Git. Verify the complete file
  // against the downloaded base before installing it in this disposable repo.
  const hash = (await command('git', ['index-pack', '--strict', 'incoming.pack'], root, '', undefined,
    undefined, { githubSync: 'pack' })).toString().trim();
  requireCode(/^[0-9a-f]{40}$/.test(hash), 'Invalid local export.', 409);
  const prefix = join(root, 'objects', 'pack', 'pack-' + hash);
  await rename(join(root, 'incoming.pack'), prefix + '.pack');
  await rename(join(root, 'incoming.idx'), prefix + '.idx');
}

async function importReview(root: string, task: Task, local: LocalExport, url: string, auth: string) {
  const git = async (args: string[]) => (await command('git', args, root)).toString().trim();
  const head = task.commitSha!;
  const base = task.base!;
  await git(['init', '--bare', '--template=', '-q']);
  // Only this new bare repository sees the server's GitHub credential.
  await remote(root, auth, ['fetch', '--depth=1', '--no-tags', '--no-recurse-submodules', '--', url,
    'refs/heads/' + local.baseBranch]);
  requireCode(await git(['rev-parse', 'FETCH_HEAD']) === base, 'The GitHub base changed', 409);
  await installPack(root);
  requireCode(await git(['rev-parse', head + '^{tree}']) === task.commitRevision, 'Unexpected commit tree', 409);
  await requireLinearHistory(root, head, base);
}

/** Validate only the task range. Its approved base may itself be a merge commit. */
async function requireLinearHistory(root: string, head: string, base: string) {
  const output = await command('git',
    ['--no-replace-objects', 'rev-list', '--parents', '--max-count=257', head, '^' + base], root);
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
                                 confirm?: () => Promise<void>) {
  requireCode(task.commitSha && task.commitSha !== task.pushed && !task.mergedSha, 'No new commit to push', 409);
  requireCode(task.base && /^[a-f0-9]{40}$/.test(task.base) && /^[a-f0-9]{40}$/.test(task.commitSha),
    'Unsupported Git object format', 409);
  if (typeof source === 'string') await requireLinearHistory(source, task.commitSha, task.base);
  const ref = 'refs/heads/' + task.branch;
  const lease = '--force-with-lease=' + ref + ':' + (task.pushed ?? '');
  const root = typeof source === 'string' ? source : await mkdtemp(join(tmpdir(), 'gaia-code-publication-'));
  try {
    if (typeof source !== 'string') {
      await writeFile(join(root, 'incoming.pack'), source.pack, { flag: 'wx', mode: 0o600 });
    }
    await publisher.push(
      (url, auth) => remote(root, auth, ['push', '--porcelain', lease, '--', url, task.commitSha + ':' + ref]),
      confirm,
      async (url, auth) => {
        if (typeof source !== 'string') await importReview(root, task, source, url, auth);
        if (task.pushed) await command('git', ['merge-base', '--is-ancestor', task.pushed, task.commitSha!], root);
        const output = await remote(root, auth, ['ls-remote', '--refs', '--', url, ref]);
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
