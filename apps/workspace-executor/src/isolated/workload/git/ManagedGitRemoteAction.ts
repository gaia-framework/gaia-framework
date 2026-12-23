import { receiveBundle, stagePushBundle } from '../../local/LocalGitFiles.js';
import { localBranchName } from '../../local/LocalGitClone.js';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ActionHandler } from '@gaia-framework/action-executor-core';
import { requireMatchingRemote } from '../../../actions/index.js';
import { resolveWorkspaceDirectory } from '../../../actions/WorkspaceDirectory.js';
import { executeGitFile, type GitExecFile } from '../../../utils/index.js';
import { observeManagedFetch, importManagedFetch, type ManagedFetchInput } from '../../../utils/ManagedGitFetch.js';
import { observeManagedGitRepository } from '../../../utils/ManagedGitRepository.js';
import { assertBranch } from '../../../utils/ManagedGitPush.js';
import { managedGitEnvironment } from '../../../utils/ManagedGitCommand.js';
import {
  bundleBytes, fetchDelivery, fields, gitBundle, GIT_REMOTE_UNKNOWN, MAX_GIT_BUNDLE_BYTES,
  pushBaselines, remoteGitAction, remoteGitIntent, type RemoteGitPreparation
} from '../../protocol/ManagedGitRemote.js';

/** Local Git and bundle bytes only. Backend and provider credentials never enter this process. */
export function managedGitRemoteActions(executeGit: GitExecFile = executeGitFile, localDocker = false): { prepare: ActionHandler; apply: ActionHandler } {
  const local = (signal?: AbortSignal): GitExecFile => (_binary, args, options, callback) => {
    signal?.throwIfAborted();
    executeGit('/usr/bin/git', ['--no-replace-objects', '-c', 'protocol.allow=never', '-c', 'protocol.https.allow=never',
      '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', ...args],
      { ...options, env: { ...managedGitEnvironment(undefined), GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_GRAFT_FILE: '/dev/null' }, signal }, callback);
  };
  const command = (execute: GitExecFile, cwd: string, args: readonly string[]) => new Promise<string>((resolve, reject) =>
    execute('git', args, { cwd }, (error, stdout) => error ? reject(error) : resolve(stdout)));
  const inputs = async (root: string, intent: ReturnType<typeof remoteGitIntent>, signal?: AbortSignal) => {
    const cwd = await resolveWorkspaceDirectory(root, intent.cwd ?? 'repo'), execute = local(signal);
    const binding = await observeManagedGitRepository(root, cwd, async (args, directory) => ({ stdout: await command(execute, directory, args) }));
    const remote = await requireMatchingRemote(execute, cwd, intent.repoUrl, binding.gitArguments);
    const input: ManagedFetchInput = {
      root, cwd, repoUrl: intent.repoUrl, remote, executeGit: execute, localDocker,
      readCredential: async () => { throw new Error('Credential-free workload required'); }
    };
    return { cwd, execute, binding, input };
  };
  return {
    prepare: async (input, context) => {
      const row = fields(input, ['action', 'intent', ...(localDocker ? ['baselines'] : [])]);
      const action = remoteGitAction(row.action), intent = remoteGitIntent(row.intent);
      if (row.baselines !== undefined && action !== 'git_push') throw new Error('Push preparation required');
      const baselines = row.baselines === undefined ? undefined : pushBaselines(row.baselines);
      const source = await inputs(context.env.rootDir, intent, context.env.abortSignal);
      const observation = await observeManagedFetch(source.input);
      const preparation: RemoteGitPreparation = { action, intent, remote: source.input.remote, ...observation };
      if (action === 'git_push') {
        const symbolicHead = async () => {
          const args = [...source.binding.gitArguments, 'symbolic-ref', '--quiet', ...(localDocker ? [] : ['--short']), 'HEAD'];
          const ref = (await command(source.execute, source.cwd, args)).trim();
          return localDocker ? localBranchName(ref) : ref;
        };
        const branch = intent.branch ?? await symbolicHead();
        assertBranch(branch);
        const oid = (await command(source.execute, source.cwd, [...source.binding.gitArguments, 'rev-parse', '--verify', '--end-of-options', `refs/heads/${branch}^{commit}`])).trim();
        if (!/^[a-f0-9]{40}$/.test(oid)) throw new Error('Selected branch is unavailable');
        const scratch = await mkdtemp(path.join(tmpdir(), 'gaia-local-git-bundle-'));
        try {
          const file = path.join(scratch, 'source.bundle');
          // A named ref anchors the bundle. Raw OIDs include the missing graphs without writing refs.
          const revisions = baselines ? [`refs/heads/${branch}`, ...baselines] : ['--all'];
          await command(source.execute, source.cwd, [...source.binding.gitArguments, 'bundle', 'create', file, ...revisions]);
          const metadata = await stat(file);
          if (!metadata.isFile() || (!localDocker && metadata.size > MAX_GIT_BUNDLE_BYTES)) throw new Error('Push bundle exceeds limit');
          const contents = localDocker ? await stagePushBundle(file) : gitBundle(await readFile(file));
          if (JSON.stringify(await observeManagedFetch(source.input)) !== JSON.stringify(observation)) throw new Error('Repository changed during snapshot');
          if ((await command(source.execute, source.cwd, [...source.binding.gitArguments, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`])).trim() !== oid) throw new Error('Selected branch changed during snapshot');
          Object.assign(preparation, { branch, oid, contents });
        } finally { await rm(scratch, { recursive: true, force: true }); }
      }
      context.sendResp({ id: context.messageId, action: context.action, success: true, payload: preparation });
    },
    apply: async (input, context) => {
      const delivery = fetchDelivery(input, localDocker), source = await inputs(context.env.rootDir, delivery.preparation.intent, context.env.abortSignal);
      if (source.input.remote !== delivery.preparation.remote) throw new Error('Original remote changed');
      const scratch = await mkdtemp(path.join(tmpdir(), 'gaia-local-git-fetch-'));
      let mutationEntered = false;
      try {
        const file = path.join(scratch, 'remote.bundle');
        if (localDocker) await receiveBundle(delivery.contents, file, 'supervisor');
        else await writeFile(file, bundleBytes(delivery.contents), { mode: 0o600, flag: 'wx' });
        const result = await importManagedFetch(source.input, delivery.preparation, delivery.branch, delivery.oid, file, () => {
          context.env.abortSignal?.throwIfAborted();
          mutationEntered = true;
        }, delivery.fetchedHeads);
        context.sendResp({ id: context.messageId, action: context.action, success: true, payload: { ...result, success: true } });
      } catch {
        // Git diagnostics can contain private paths. The caller needs to know whether a write may have started.
        context.sendResp({
          id: context.messageId, action: context.action, success: false,
          error: mutationEntered ? GIT_REMOTE_UNKNOWN : 'Isolated fetch was refused before mutation'
        });
      } finally { await rm(scratch, { recursive: true, force: true }); }
    },
  };
}
