import type { ActionHandler } from '@gaia-framework/action-executor-core';
import { createGitActions } from '../../../actions/index.js';
import { executeGitFile, type GitExecFile } from '../../../utils/index.js';
import { copyAuthorizedLocalCommit, ISOLATED_GIT_COMMIT_UNKNOWN } from '../../protocol/ManagedGitCommit.js';

/** Local worktree effects only. There is no backend/provider credential or network Git action here. */
export function managedGitCommitAction(executeGit: GitExecFile = executeGitFile): ActionHandler {
  return async (input, context) => {
    const payload = copyAuthorizedLocalCommit(input);
    let mutationEntered = false;
    const localGit: GitExecFile = (binary, args, options, callback) => {
      context.env.abortSignal?.throwIfAborted();
      const command = localCommand(args);
      if (binary !== 'git' || !['rev-parse', 'remote', 'commit'].includes(command)) throw new Error('Local Git command required');
      if (command === 'commit') mutationEntered = true;
      executeGit(binary, ['-c', 'protocol.allow=never', '-c', 'protocol.https.allow=never', '-c', 'gc.auto=0', ...args],
        { ...options, signal: context.env.abortSignal }, callback);
    };
    const commit = createGitActions(localGit, async () => payload.policy).gitCommit;
    await commit(payload.request, {
      ...context, sendResp: response => context.sendResp({
        ...response, action: context.action,
        ...(!response.success && mutationEntered ? { error: ISOLATED_GIT_COMMIT_UNKNOWN } : {})
      })
    });
  };
}

function localCommand(args: readonly string[]): string {
  for (let index = 0; index < args.length; index++) {
    const value = args[index]!;
    if (value === '-c') {
      index++;
      continue;
    }
    if (!value.startsWith('-')) return value;
  }
  throw new Error('Local Git command required');
}
