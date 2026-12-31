import './config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startGaiaBackend } = await import('@gaia-framework/backend-core');
const { interactiveAnswerTools } = await import('./interactiveAnswers.js');

async function start() {
  const options = { tools: [...interactiveAnswerTools()] };
  const file = process.env.GAIA_CODE_CONFIG;
  if (!file) {
    if (
      process.env.GAIA_DEPLOYMENT_MODE === 'distributed' &&
      process.env.GAIA_CODE_CHAT_DELEGATION === 'true'
    ) {
      const { distributedChatTools } = await import('@gaia-framework/backend-core');
      options.tools.push(...distributedChatTools());
    }
    return startGaiaBackend(options);
  }
  const distributedOwner =
    process.env.GAIA_PROCESS_ROLE === 'api' && process.env.GAIA_DEPLOYMENT_MODE === 'distributed';
  if (!distributedOwner && process.env.GAIA_PROCESS_ROLE !== 'combined')
    throw new Error('Code requires a combined host or a distributed API owner.');
  const { createGaiaBackend, enableCodeSessions } = await import('@gaia-framework/backend-core');
  const builder = createGaiaBackend(options);
  const startAutomation = await enableCodeSessions(builder, file);
  const server = await builder.start();
  startAutomation(server);
  return server;
}

await start().catch((err) => {
  console.error('Fatal error during backend startup:', err);
  process.exit(1);
});
