import '../config/env.js';
import { initializeGaiaTelemetry } from '@gaia-framework/backend-core/instrumentation';

await initializeGaiaTelemetry();

const { startConnectedDeviceMqttGatewayWorker } = await import('@gaia-framework/backend-core');

await startConnectedDeviceMqttGatewayWorker();
