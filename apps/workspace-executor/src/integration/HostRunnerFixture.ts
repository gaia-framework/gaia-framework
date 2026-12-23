import { join } from 'node:path';
import { publishArtifacts } from '../actions/publishArtifacts.js';
import { createWorkloadActions } from '../isolated/workload/createWorkloadActions.js';
import { RunnerConnection } from '../runtime/RunnerConnection.js';
import { CommandJournal } from '../runtime/CommandJournal.js';
import { WorkspaceCommandDispatcher } from '../runtime/WorkspaceCommandDispatcher.js';
import type { launchRunner } from './RunnerFixture.js';

// Portable child process for transport and persistence tests only. Local Docker always uses the paired entrypoints.
if (process.send) process.once('message', async (options: Parameters<typeof launchRunner>[0]) => {
  const { workspace, state, httpUrl, websocketUrl, runId, token } = options;
  if (new URL(httpUrl).hostname !== '127.0.0.1' || new URL(websocketUrl).hostname !== '127.0.0.1') {
    throw new Error('Runner test callbacks must be loopback');
  }
  const environment = { rootDir: workspace, backendHttpUrl: httpUrl, runToken: token, runId };
  const actions = createWorkloadActions(false);
  actions.registerAction('publish_artifacts', publishArtifacts);
  const dispatcher = new WorkspaceCommandDispatcher(actions, environment, state ? new CommandJournal(join(state, 'commands')) : undefined);
  await dispatcher.restoreWorkingDirectory();
  const connection = new RunnerConnection({ websocketUrl, httpUrl, runId, token, environment,
    execute: request => dispatcher.execute(request), generation: state ? 1 : undefined });
  process.once('disconnect', () => { connection.stop(); dispatcher.abortAll(); });
  connection.start();
});
