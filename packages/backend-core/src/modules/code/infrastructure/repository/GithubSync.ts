import { validGithubDestination, validTaskBranch } from '@gaia-framework/action-executor-core/checkout';
import { lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CodeError, requireCode } from '../../domain/Session.js';
import { command } from './RepositoryCommand.js';
import { GithubSyncCache } from './GithubSyncCache.js';

/** The pack path is valid only for the duration of the source callback. */
export type GithubSyncSource = Readonly<{ directory: string; pack: (base: string) => Promise<string> }>;
type Download = Readonly<{
  repository: string; branch: string; expectedHead: string; authorization: string;
  managed?: { directory: string; base: string };
  local?: { owner: string; grant: string; revision: string; repositoryId?: string };
}>;
const sources = new GithubSyncCache();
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
  // A reconnect can reuse a prefix only when fresh and cached history
  // produce the same bytes. Ignore prior compression, delta and bitmap layout.
  const id = await command('git', [...options, 'pack-objects', '--revs', '--threads=1', '--window-memory=16m',
    '--no-reuse-object', '--no-reuse-delta', '--no-use-bitmap-index', '--compression=1', 'outgoing/update'], directory,
    head + '\n^' + base + '\n', signal, undefined, { githubSync: 'pack' }).catch(() => {
      signal?.throwIfAborted();
      throw new GithubSyncError('download-failed');
    });
  const hash = id.toString().trim();
  if (!commit.test(hash)) throw new GithubSyncError('download-failed');
  return join(directory, 'outgoing', 'update-' + hash + '.pack');
}

async function negotiateManaged(directory: string, task: NonNullable<Download['managed']>) {
  // The private task bare repo supplies objects only. Its config, refs and
  // hooks never control the authenticated fetch. Advertise just the task base.
  const objects = join(task.directory, 'objects');
  requireCode(commit.test(task.base) && isAbsolute(objects) && !/[\r\n]/.test(objects) &&
    (await lstat(objects)).isDirectory(), 'Invalid task source.', 409);
  await writeFile(join(directory, 'objects', 'info', 'alternates'),
    objects.replaceAll('\\', '/') + '\n', { flag: 'wx', mode: 0o600 });
  return ['--negotiation-tip=' + task.base];
}

async function download(directory: string, source: Download, reused: boolean, run: typeof command, signal?: AbortSignal) {
  const { repository, branch, expectedHead, authorization, managed } = source;
  const ref = 'refs/heads/' + branch;
  if (!reused) await command('git', ['init', '--bare', '--template=', '-q'], directory, '', signal);
  const negotiation = managed ? await negotiateManaged(directory, managed) : [];
  // A rewritten branch may still descend from the task base. Replace only
  // the cache's private ref, then verify the fetched tip and task ancestry.
  const refspec = (reused ? '+' : '') + ref + ':' + ref;
  const githubAuth = 'Basic ' + Buffer.from('x-access-token:' + authorization).toString('base64');
  await run('git', [...options, '-c', 'credential.helper=', '-c', 'http.followRedirects=false',
    '-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true',
    'fetch', ...negotiation, '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance', '--',
    'https://github.com/' + repository + '.git', refspec],
    directory, '', signal, undefined, { githubAuth, githubSync: 'download' }).catch(() => {
      signal?.throwIfAborted();
      throw new GithubSyncError('download-failed');
    });
  const tip = await command('git', [...options, 'rev-parse', '--verify', ref + '^{commit}'], directory, '', signal);
  if (tip.toString().trim() !== expectedHead) throw new GithubSyncError('source-changed');
}

/** Only this temporary bare source sees the credential. Never persist a remote or accept a caller-supplied refspec. */
export async function withGithubSyncSource<T>(
  source: Download,
  callback: (source: GithubSyncSource) => Promise<T>,
  signal?: AbortSignal,
  run: typeof command = command,
  cache = sources,
) {
  const { repository, branch, expectedHead, local } = source;
  requireCode(validGithubDestination(repository) && validTaskBranch(branch, '') && commit.test(expectedHead),
    'Invalid GitHub source.', 409);
  signal?.throwIfAborted();
  const key = local && !source.managed ? JSON.stringify([local, repository, branch]) : undefined;
  const outcome = await cache.use<{ result: T } | { interrupted: CodeError }>(key, async (directory, reused) => {
    await download(directory, source, reused, run, signal);
    signal?.throwIfAborted();
    const output = join(directory, 'outgoing');
    await mkdir(output);
    let packed = false;
    const pack = async (base: string) => {
      packed = false;
      const path = await packRange(directory, expectedHead, base, signal);
      packed = true;
      return path;
    };
    try {
      return { result: await callback({ directory, pack }) };
    } catch (error) {
      // A lost connection (503) or exhausted agent retries (409) do not
      // invalidate verified Git history. Preserve the error for the caller
      // while allowing only the cleaned bare source back into the cache.
      if (key && packed && !signal?.aborted && error instanceof CodeError &&
          (error.status === 503 || error.status === 409)) return { interrupted: error };
      throw error;
    } finally {
      await rm(output, { recursive: true, force: true, maxRetries: 3 });
    }
  });
  if ('interrupted' in outcome) throw outcome.interrupted;
  return outcome.result;
}
