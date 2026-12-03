import { loadSupervisorConfiguration } from './SupervisorConfiguration.js';
import { IsolatedSupervisor } from './IsolatedSupervisor.js';

async function main(): Promise<void> {
  if (process.platform !== 'linux' || process.env.GAIA_ISOLATED_SUPERVISOR !== 'true') throw new Error('Isolated supervisor requires explicit Linux configuration');
  const config = await loadSupervisorConfiguration('/workspace-state');
  const supervisor = new IsolatedSupervisor(config, { workspace: '/workspace', state: '/workspace-state', socket: '/run/gaia-action/action.sock' });
  const stop = async (): Promise<void> => {
    try {
      await supervisor.stop();
    } catch {
      console.error('Isolated supervisor shutdown failed');
      process.exitCode = 1;
    }
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  await supervisor.start();
}
void main().catch(() => {
  console.error('Isolated supervisor startup failed');
  process.exitCode = 1;
});
