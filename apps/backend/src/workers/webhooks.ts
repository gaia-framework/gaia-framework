import '../config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

try {
  await initializeGaiaTelemetry();
  const { startWebhookWorker } = await import('@gaia-framework/backend-core');
  await startWebhookWorker();
} catch (error) {
  console.error('Fatal: failed to start webhook worker', error);
  process.exit(1);
}