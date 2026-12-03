import '../config/env.js';

const { startVoiceMediaWorker } = await import('@gaia-framework/backend-core');

await startVoiceMediaWorker();
