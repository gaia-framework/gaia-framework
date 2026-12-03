import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ActionHandler } from '@gaia-framework/action-executor-core';
import { normalizeGitHubRepository } from '../../../actions/index.js';
import { managedGitEnvironment } from '../../../utils/ManagedGitCommand.js';
import { cloneBytes, ISOLATED_CLONE } from '../../protocol/ManagedGitClone.js';

const git = promisify(execFile);

/** Receives only the authorized bundle for a fresh top-level /workspace destination. */
export const isolatedGitCloneAction: ActionHandler = async (input, context) => {
  const { contents, data } = cloneBytes(input);
  const root = await realpath(context.env.rootDir);
  if (root !== context.env.rootDir) throw new Error('Original workspace root required');
  const scratch = await mkdtemp(join(tmpdir(), 'gaia-clone-contents-'));
  try {
    const bundle = join(scratch, 'source.bundle'), template = join(scratch, 'templates');
    await writeFile(bundle, data, { mode: 0o600, flag: 'wx' });
    await mkdir(template, { mode: 0o700 });
    const dest = join(root, contents.intent.directory ?? 'repo');
    context.env.abortSignal?.throwIfAborted();
    await mkdir(dest, { mode: 0o700 });
    const owner = await open(dest, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
    try {
      const opened = await owner.stat({ bigint: true }), cwd = '/proc/' + process.pid + '/fd/' + owner.fd;
      const verify = async () => {
        context.env.abortSignal?.throwIfAborted();
        const named = await lstat(dest, { bigint: true });
        if (!named.isDirectory() || named.dev !== opened.dev || named.ino !== opened.ino) throw new Error('Clone destination changed');
      };
      const local = async (args: string[]) => {
        await verify();
        const r = await git('/usr/bin/git', ['-c', 'protocol.allow=never', '-c', 'core.hooksPath=/dev/null',
          '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', ...args], { cwd, env: managedGitEnvironment(undefined), timeout: 20000, signal: context.env.abortSignal, maxBuffer: 1024 * 1024, encoding: 'utf8' });
        await verify();
        return r.stdout;
      };
      await local(['init', '--template=' + template, '--initial-branch=' + contents.branch, '.']);
      const ref = 'refs/heads/' + contents.branch;
      const heads = (await local(['bundle', 'list-heads', bundle])).trim();
      if (heads !== contents.oid + ' ' + ref) throw new Error('Clone bundle branch differs');
      await local(['bundle', 'verify', bundle]);
      await local(['bundle', 'unbundle', bundle]);
      await local(['fsck', '--strict', '--no-reflogs', contents.oid]);
      await local(['update-ref', ref, contents.oid, '0'.repeat(40)]);
      await local(['update-ref', 'refs/remotes/origin/' + contents.branch, contents.oid, '0'.repeat(40)]);
      await local(['remote', 'add', 'origin', normalizeGitHubRepository(contents.intent.repoUrl)]);
      await local(['config', '--local', 'branch.' + contents.branch + '.remote', 'origin']);
      await local(['config', '--local', 'branch.' + contents.branch + '.merge', ref]);
      await local(['reset', '--hard', contents.oid]);
    } finally { await owner.close(); }
  } finally { await rm(scratch, { recursive: true, force: true }); }
  context.sendResp({ id: context.messageId, action: ISOLATED_CLONE, success: true });
};
