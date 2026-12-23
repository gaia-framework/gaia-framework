import { localGitCloneAction } from '../local/LocalGitClone.js';
import { ActionExecutorCore, type ActionHandler, getOperatingSystem, getCurrentWorkingDirectory,
  writeFile, readFile, deleteFile, moveFile, listFiles, tree, execCommand, changeDirectory } from '@gaia-framework/action-executor-core';
import { PrivateX11Actions } from './display/PrivateX11Actions.js';
import type { PrivateDisplayProcess } from './display/PrivateGuiProcesses.js';
import { isolatedGitCloneAction } from './git/ManagedGitCloneAction.js';
import { ISOLATED_CLONE } from '../protocol/ManagedGitClone.js';
import { managedGitCommitAction } from './git/ManagedGitCommitAction.js';
import { ISOLATED_GIT_COMMIT_ACTION } from '../protocol/ManagedGitCommit.js';
import { managedGitRemoteActions } from './git/ManagedGitRemoteAction.js';
import { GIT_REMOTE_PREPARE, GIT_FETCH_APPLY } from '../protocol/ManagedGitRemote.js';

/** Backend authority stays outside; managed local commit receives only supervisor-resolved public policy. */
export function createWorkloadActions(gui: false | 'local-docker'): ActionExecutorCore;
export function createWorkloadActions(gui: boolean, unavailable: () => void, processes?: PrivateDisplayProcess): ActionExecutorCore;
export function createWorkloadActions(gui: boolean | 'local-docker', unavailable?: () => void, processes?: PrivateDisplayProcess): ActionExecutorCore {
  const localDocker = gui === 'local-docker';
  if (gui === true && !unavailable) throw new Error('Private GUI requires workload failure composition');
  const core = new ActionExecutorCore();
  const actions: Record<string, ActionHandler> = { write_file: writeFile, read_file: readFile,
    delete_file: deleteFile, move_file: moveFile, list_files: listFiles, tree, exec: execCommand,
    cd: changeDirectory, get_operating_system: getOperatingSystem, get_current_working_directory: getCurrentWorkingDirectory };
  if (gui === true) Object.assign(actions, new PrivateX11Actions(unavailable!, processes).handlers());
  actions[ISOLATED_CLONE] = localDocker ? localGitCloneAction : isolatedGitCloneAction;
  actions[ISOLATED_GIT_COMMIT_ACTION] = managedGitCommitAction();
  const remote = managedGitRemoteActions(undefined, localDocker);
  actions[GIT_REMOTE_PREPARE] = remote.prepare;
  actions[GIT_FETCH_APPLY] = remote.apply;
  for (const [name, handler] of Object.entries(actions)) core.registerAction(name, handler);

  return core;
}
