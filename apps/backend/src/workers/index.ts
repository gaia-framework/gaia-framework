import '../config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startCombinedWorkers } = await import('@gaia-framework/backend-core');
const { interactiveAnswerTools } = await import('../interactiveAnswers.js');

await startCombinedWorkers({ tools: interactiveAnswerTools() });
