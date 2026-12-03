import path from 'node:path';
import {
  ActionExecutorCore,
  type ActionEnvironment,
  getOperatingSystem,
  getCurrentWorkingDirectory,
  guiScreenshot,
  guiType,
  writeFile,
  readFile,
  deleteFile,
  moveFile,
  listFiles,
  tree,
  execCommand,
  changeDirectory,
  guiClick,
  guiScroll,
  guiDisplayInfo,
  guiDoubleClick,
  guiDrag,
  guiKeypress,
  guiMove,
  guiWait,
} from '@gaia-framework/action-executor-core';
import { gitClone, gitCommit, gitConfig, gitPush, gitFetch, publishArtifacts } from './actions/index.js';
import { CommandJournal } from './runtime/CommandJournal.js';
import { RunnerConnection } from './runtime/RunnerConnection.js';
import { WorkspaceCommandDispatcher } from './runtime/WorkspaceCommandDispatcher.js';

const core = new ActionExecutorCore();

const WORKSPACE_DIR: string = process.env.WORKSPACE_DIR || '/workspace';
const BACKEND_WS_URL: string = process.env.BACKEND_WS_URL || '';
const BACKEND_HTTP_URL: string = process.env.BACKEND_HTTP_URL || '';

const RUN_ID: string = process.env.RUN_ID || '';
const RUN_TOKEN: string = process.env.RUN_TOKEN || '';

async function main() {
  registerActions();

  if (!RUN_ID || !RUN_TOKEN || !BACKEND_WS_URL || !BACKEND_HTTP_URL) {
    console.error('Workspace runner configuration is incomplete');
    process.exit(1);
  }

  const environment: ActionEnvironment = {
    rootDir: WORKSPACE_DIR,
    backendHttpUrl: BACKEND_HTTP_URL,
    runToken: RUN_TOKEN,
    runId: RUN_ID,
  };
  const generation = process.env.RUN_GENERATION === undefined ? undefined : Number(process.env.RUN_GENERATION);
  const refreshToken = process.env.RUN_REFRESH_TOKEN;
  const durable = generation !== undefined || refreshToken !== undefined;

  assertDurableConfiguration(durable, generation, refreshToken);

  const journal = durable
    ? new CommandJournal(path.join(process.env.WORKSPACE_STATE_DIR!, 'commands'))
    : undefined;
  const dispatcher = new WorkspaceCommandDispatcher(core, environment, journal);
  await dispatcher.restoreWorkingDirectory();

  const connection = new RunnerConnection({
    websocketUrl: BACKEND_WS_URL,
    httpUrl: BACKEND_HTTP_URL,
    runId: RUN_ID,
    token: RUN_TOKEN,
    generation,
    refreshToken,
    expiresAt: process.env.RUN_TOKEN_EXPIRES_AT,
    environment,
    execute: request => dispatcher.execute(request),
    onFatal: () => dispatcher.abortAll(),
  });

  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      connection.stop();
      dispatcher.abortAll();
    });
  }

  connection.start();
}

function assertDurableConfiguration(durable: boolean, generation: number | undefined, refreshToken: string | undefined): void {
  if (durable && (!Number.isInteger(generation) || generation! < 1 || !refreshToken
    || !process.env.WORKSPACE_STATE_DIR || !Number.isFinite(Date.parse(process.env.RUN_TOKEN_EXPIRES_AT ?? '')))) {
    throw new Error('Durable workspace configuration is incomplete');
  }
}

function registerActions() {
  // File system actions
  core.registerAction('write_file', writeFile);
  core.registerAction('read_file', readFile);
  core.registerAction('delete_file', deleteFile);
  core.registerAction('move_file', moveFile);
  core.registerAction('list_files', listFiles);
  core.registerAction('tree', tree);
  core.registerAction('get_current_working_directory', getCurrentWorkingDirectory);
  core.registerAction('get_operating_system', getOperatingSystem);
  core.registerAction('exec', execCommand);
  core.registerAction('cd', changeDirectory);

  // GUI actions
  core.registerAction('gui_click', guiClick);
  core.registerAction('gui_type', guiType);
  core.registerAction('gui_screenshot', guiScreenshot);
  core.registerAction('gui_display_info', guiDisplayInfo);
  core.registerAction('gui_double_click', guiDoubleClick);
  core.registerAction('gui_drag', guiDrag);
  core.registerAction('gui_move', guiMove);
  core.registerAction('gui_keypress', guiKeypress);
  core.registerAction('gui_wait', guiWait);
  core.registerAction('gui_scroll', guiScroll);

  // Register custom actions
  core.registerAction('git_clone', gitClone);
  core.registerAction('git_push', gitPush);
  core.registerAction('git_fetch', gitFetch);
  core.registerAction('git_commit', gitCommit);
  core.registerAction('git_config', gitConfig);
  core.registerAction('publish_artifacts', publishArtifacts);
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
