/** Starts a standalone media process with configuration, telemetry and managed shutdown. */
export async function startVoiceMediaWorker(): Promise<void> {
  await import('../../../config/env.js');

  const { createVoiceMediaWorkerConfigService } = await import('../../../config/VoiceMediaWorkerConfiguration.js');
  const { initializeGaiaTelemetry, shutdownGaiaTelemetry } = await import('../../telemetry/instrumentation.js');
  const config = createVoiceMediaWorkerConfigService();

  await initializeGaiaTelemetry(config);

  try {
    const { runVoiceMediaProcess } = await import('./runVoiceMediaProcess.js');
    await runVoiceMediaProcess(config);
  } catch (error) {
    await shutdownGaiaTelemetry();
    throw error;
  }
}
