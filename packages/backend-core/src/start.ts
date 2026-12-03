import 'reflect-metadata';
import './config/env.js';

import { initializeGaiaTelemetry } from './instrumentation.js';

await initializeGaiaTelemetry();

const { startGaiaBackend } = await import('./main.js');

startGaiaBackend().catch((err) => {
  console.error('Fatal error during backend startup:', err);
  process.exit(1);
});