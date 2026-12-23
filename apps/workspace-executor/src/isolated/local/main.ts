import { lstat, realpath } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { IsolatedSupervisor } from '../supervisor/IsolatedSupervisor.js';
import { localSupervisorConfiguration } from './LocalSupervisorConfiguration.js';
import { LocalVncServer } from './LocalVncServer.js';

async function waitForWorkload(socket: string, signal: AbortSignal): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt++) {
    signal.throwIfAborted();
    const file = await lstat(socket).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (file) {
      if (!file.isSocket() || await realpath(socket) !== socket) throw new Error('Invalid workload socket');
      return;
    }
    await sleep(100, undefined, { signal });
  }
  throw new Error('Local Docker workload did not start');
}

async function main(): Promise<void> {
  if (process.platform !== 'linux') throw new Error('Local Docker execution requires Linux');
  const config = localSupervisorConfiguration(process.env);
  const paths = { workspace: '/workspace', state: '/workspace-state', socket: '/run/gaia-action/action.sock' };
  const controller = new AbortController();
  const desktop = process.env.GAIA_DISPLAY_BACKEND === 'x11' ? new LocalVncServer() : undefined;
  const supervisor = new IsolatedSupervisor(config, paths, () => desktop?.stop());
  const stop = () => {
    controller.abort();
    desktop?.stop();
    void supervisor.stop().catch(() => { process.exitCode = 1; });
  };
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, stop);
  try {
    await waitForWorkload(paths.socket, controller.signal);
    await desktop?.start(process.env.VNC_PASSWORD, controller.signal, () => {
      process.exitCode = 1;
      stop();
    });
    controller.signal.throwIfAborted();
    await supervisor.start();
  } catch (error) {
    stop();
    throw error;
  }
}

void main().catch(() => {
  console.error('Local Docker supervisor startup failed');
  process.exitCode = 1;
});
