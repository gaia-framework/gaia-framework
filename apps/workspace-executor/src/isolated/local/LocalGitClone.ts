import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ActionHandler } from '@gaia-framework/action-executor-core';
import { normalizeGitHubRepository } from '../../actions/index.js';
import { resolveWorkspaceDirectory } from '../../actions/WorkspaceDirectory.js';
import { managedGitArguments, managedGitEnvironment } from '../../utils/ManagedGitCommand.js';
import { cloneIntent, ISOLATED_CLONE, type CloneIntent } from '../protocol/ManagedGitClone.js';
import { receiveBundle, type LocalGitDelivery } from './LocalGitFiles.js';

const run = promisify(execFile);
const options = ['-c', 'protocol.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0'];

/** --short can add "heads/" when a tag has the same name as the checked-out branch. */
export function localBranchName(ref: string): string {
  const prefix = 'refs/heads/';
  if (!ref.startsWith(prefix) || ref.length === prefix.length) throw new Error('Local branch required');
  return ref.slice(prefix.length);
}

/** Acquire all advertised branches and tags privately. Only a Git bundle leaves this directory. */
export async function acquireLocalClone(intent: CloneIntent, permit: { repoUrl: string; token?: string }, signal: AbortSignal, delivery: LocalGitDelivery) {
  const scratch = await mkdtemp(join(tmpdir(), 'gaia-source-'));
  try {
    const templates = join(scratch, 'templates'), repository = join(scratch, 'source.git'), bundle = join(scratch, 'source.bundle');
    await mkdir(templates, { mode: 0o700 });
    const command = async (args: string[], remote = false) => (await run('/usr/bin/git', [...options, ...args],
      { cwd: scratch, env: managedGitEnvironment(remote ? permit.token : undefined), signal, maxBuffer: 1024 * 1024 })).stdout.trim();
    if (intent.branch) await command(['check-ref-format', '--branch', intent.branch]);
    await command([...managedGitArguments(permit.repoUrl), 'clone', '--bare', '--no-local', '--template=' + templates,
      ...(intent.branch ? ['--branch', intent.branch] : []), '--', permit.repoUrl, repository], true);
    const git = ['--git-dir=' + repository];
    const checkout = intent.branch ?? localBranchName(await command([...git, 'symbolic-ref', 'HEAD']));
    if (!await command([...git, 'for-each-ref', '--count=1', '--format=%(objectname)'])) {
      return { intent, oid: 'empty', checkout, contents: null };
    }
    const oid = await command([...git, 'rev-parse', '--verify', 'HEAD^{commit}']);
    if (!/^[a-f0-9]{40}$/.test(oid)) throw new Error('Unexpected clone commit');
    await command([...git, 'bundle', 'create', bundle, '--all']);
    return { intent, oid, checkout, contents: await delivery.stage(bundle) };
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

/** Checkout runs only in the workload, never with runner or Git credentials. */
export const localGitCloneAction: ActionHandler = async (payload, context) => {
  const { intent: rawIntent, oid, checkout, contents } = payload as Awaited<ReturnType<typeof acquireLocalClone>>;
  const intent = cloneIntent(rawIntent, true);
  const root = context.env.rootDir;
  const destination = await resolveWorkspaceDirectory(root, intent.directory ?? 'repo', { allowMissing: true });
  await mkdir(destination, { mode: 0o700, recursive: true });
  await resolveWorkspaceDirectory(root, destination);
  if ((await readdir(destination)).length) throw new Error('Clone destination is not empty');
  const scratch = await mkdtemp(join(tmpdir(), 'gaia-local-clone-'));
  try {
    const template = join(scratch, 'templates'), bundle = join(scratch, 'source.bundle');
    await mkdir(template, { mode: 0o700 });
    const command = async (args: string[]) => (await run('/usr/bin/git', [...options, ...args],
      { cwd: scratch, env: managedGitEnvironment(undefined), signal: context.env.abortSignal })).stdout.trim();
    const url = normalizeGitHubRepository(intent.repoUrl);
    if (!checkout || (intent.branch && intent.branch !== checkout)) throw new Error('Invalid clone checkout');
    if (contents === null && oid === 'empty') {
      await command(['init', '--initial-branch=' + checkout, '--template=' + template, destination]);
      await command(['-C', destination, 'remote', 'add', 'origin', url]);
      await command(['-C', destination, 'config', '--local', '--', `branch.${checkout}.remote`, 'origin']);
      await command(['-C', destination, 'config', '--local', '--', `branch.${checkout}.merge`, `refs/heads/${checkout}`]);
    } else {
      await receiveBundle(contents, bundle, 'supervisor');
      await command(['-c', 'protocol.file.allow=always', 'clone', '--template=' + template,
        '--branch', checkout, '--', bundle, destination]);
      await command(['-C', destination, 'remote', 'set-url', 'origin', url]);
      if (await command(['-C', destination, 'rev-parse', '--verify', 'HEAD^{commit}']) !== oid) throw new Error('Original clone commit differs');
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
  context.sendResp({ id: context.messageId, action: ISOLATED_CLONE, success: true });
};
