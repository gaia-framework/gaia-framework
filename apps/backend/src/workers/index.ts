import '../config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startCombinedWorkers } = await import('@gaia-framework/backend-core');

await startCombinedWorkers();