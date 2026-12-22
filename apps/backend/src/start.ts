import './config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startGaiaBackend } = await import('@gaia-framework/backend-core');
const { interactiveAnswerTools } = await import('./interactiveAnswers.js');

await startGaiaBackend({ tools: interactiveAnswerTools() }).catch((err) => {
  console.error('Fatal error during backend startup:', err);
  process.exit(1);
});
