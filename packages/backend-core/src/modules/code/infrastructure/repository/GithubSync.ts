import { validGithubDestination, validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodeError, requireCode } from '../../domain/Session.js';
import { command } from './RepositoryCommand.js';

/** The pack path is valid only for the duration of the source callback. */
export type GithubSyncSource = Readonly<{ directory: string; pack: (base: string) => Promise<string> }>;
type Download = Readonly<{ repository: string; branch: string; expectedHead: string; authorization: string }>;
const commit = /^[a-f0-9]{40}$/;
const options = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null'];
const failures = {
  'source-changed': [409, 'The GitHub branch changed. Preview again.'],
  'history-diverged': [409, 'The GitHub branch no longer contains the task base.'],
  'download-failed': [502, 'GitHub download failed. Check repository access and the starting branch.'],
} as const;

export class GithubSyncError extends CodeError {
  constructor(readonly kind: keyof typeof failures) {
    super(failures[kind][0], failures[kind][1]);
  }
}

async function packRange(directory: string, head: string, base: string, signal?: AbortSignal) {
  requireCode(commit.test(base), 'Invalid task base.', 409);
  const common = await command('git', [...options, 'merge-base', base, head], directory, '', signal)
    .then(result => result.toString().trim()).catch(() => '');
  signal?.throwIfAborted();
  if (common !== base) throw new GithubSyncError('history-diverged');
  // Let Git write the non-thin incremental pack to the private temporary
  // directory. Only its object ID travels through the command output buffer.
  const id = await command('git', [...options, 'pack-objects', '--revs', 'update'], directory,
    head + '\n^' + base + '\n', signal, undefined, { githubSync: 'pack' }).catch(() => {
      signal?.throwIfAborted();
      throw new GithubSyncError('download-failed');
    });
  const hash = id.toString().trim();
  if (!commit.test(hash)) throw new GithubSyncError('download-failed');
  return join(directory, 'update-' + hash + '.pack');
}

/** Only this temporary bare source sees the credential. Never persist a remote or accept a caller-supplied refspec. */
export async function withGithubSyncSource<T>(
  { repository, branch, expectedHead, authorization }: Download,
  callback: (source: GithubSyncSource) => Promise<T>,
  signal?: AbortSignal,
  run: typeof command = command,
) {
  requireCode(validGithubDestination(repository) && validTaskBranch(branch, '') && commit.test(expectedHead),
    'Invalid GitHub source.', 409);
  signal?.throwIfAborted();
  const ref = 'refs/heads/' + branch;
  const directory = await mkdtemp(join(tmpdir(), 'gaia-github-sync-'));
  try {
    await command('git', ['init', '--bare', '--template=', '-q'], directory, '', signal);
    const githubAuth = 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64');
    await run('git', [...options, '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
      '-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true',
      'fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance', '--',
      'https://github.com/' + repository + '.git', ref + ':' + ref],
      directory, '', signal, undefined, { githubAuth, githubSync: 'download' }).catch(() => {
        signal?.throwIfAborted();
        throw new GithubSyncError('download-failed');
      });
    const tip = await command('git', [...options, 'rev-parse', '--verify', ref + '^{commit}'], directory, '', signal);
    if (tip.toString().trim() !== expectedHead) throw new GithubSyncError('source-changed');
    signal?.throwIfAborted();
    return await callback({ directory, pack: base => packRange(directory, expectedHead, base, signal) });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}
