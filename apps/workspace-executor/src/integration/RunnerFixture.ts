import { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run('docker', args, { windowsHide: true, timeout: 20_000 })).stdout.trim();

interface Options {
  name: string; image?: string; workspace: string; state?: string;
  runId: string; token: string; httpUrl: string; websocketUrl: string;
}

/** Host tests exercise transport on every OS. Image tests exercise both production entrypoints. */
export async function launchRunner(options: Options) {
  const { image, name, workspace, state, runId, token, httpUrl, websocketUrl } = options;
  if (!image) {
    const child = fork(new URL('./HostRunnerFixture.js', import.meta.url), [], { windowsHide: true });
    child.send(options);
    return async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exit = once(child, 'exit');
      child.kill('SIGKILL');
      await exit;
    };
  }

  const sockets = 'gaia-action-test-' + randomUUID(), git = 'gaia-git-test-' + randomUUID();
  const containerIds: string[] = [], volumes: string[] = [];
  const stop = async () => {
    while (containerIds.length) await docker('rm', '--force', containerIds.pop()!);
    while (volumes.length) await docker('volume', 'rm', volumes.pop()!);
  };
  try {
    for (const volume of [sockets, git]) {
      await docker('volume', 'create', '--label', 'gaia.runner-test=' + name, volume);
      volumes.push(volume);
    }
    const files = `type=${state ? 'volume' : 'bind'},source=${workspace},target=/workspace`;
    const actionMount = `type=volume,source=${sockets},target=/run/gaia-action`;
    const gitMount = `type=volume,source=${git},target=/run/gaia-git`;
    containerIds.push(await docker('run', '--detach', '--name', name + '-workload',
      '--mount', files, '--mount', actionMount, '--mount', gitMount + ',readonly',
      '-e', 'GAIA_ISOLATED_WORKLOAD=true', '-e', 'GAIA_LOCAL_DOCKER=true',
      '-e', 'GAIA_WORKSPACE_ID=' + runId, '-e', 'GAIA_WORKSPACE_GENERATION=1', image));
    const environment = {
      GAIA_LOCAL_DOCKER: 'true', RUN_ID: runId, RUN_TOKEN: token,
      BACKEND_HTTP_URL: httpUrl, BACKEND_WS_URL: websocketUrl,
      RUN_TOKEN_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString(),
      ...(state && { RUN_GENERATION: '1', RUN_REFRESH_TOKEN: 'fixture-refresh', WORKSPACE_STATE_DIR: '/workspace-state' })
    };
    containerIds.push(await docker('run', '--detach', '--name', name,
      '--add-host', 'host.docker.internal:host-gateway', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
      '--mount', files + ',readonly', '--mount', actionMount + ',readonly', '--mount', gitMount,
      ...(state ? ['--mount', `type=volume,source=${state},target=/workspace-state`] : []),
      ...Object.entries(environment).flatMap(([key, value]) => ['--env', `${key}=${value}`]), '--workdir', '/app',
      image, 'node', '/app/apps/workspace-executor/dist/isolated/local/main.js'));
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}
