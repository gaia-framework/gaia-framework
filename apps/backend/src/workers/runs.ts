import '../config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startRunsWorker, codeWorkerTool, codeWorkerBrowserTool, codeWorkerDebugTool, distributedChatTools } =
  await import('@gaia-framework/backend-core');
const { interactiveAnswerTools } = await import('../interactiveAnswers.js');

const tools = [...interactiveAnswerTools()];
if (process.env.GAIA_CODE_WORKER_PORT) {
  if (process.env.GAIA_DEPLOYMENT_MODE !== 'distributed')
    throw new Error('Code worker requires distributed mode');
  tools.push(codeWorkerTool(), codeWorkerBrowserTool(), codeWorkerDebugTool());
  if (process.env.GAIA_CODE_CHAT_DELEGATION === 'true') tools.push(...distributedChatTools());
}
await startRunsWorker({ tools });
