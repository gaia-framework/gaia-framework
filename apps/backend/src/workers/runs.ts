import '../config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startRunsWorker } = await import('@gaia-framework/backend-core');
const { interactiveAnswerTools } = await import('../interactiveAnswers.js');

await startRunsWorker({ tools: interactiveAnswerTools() });
