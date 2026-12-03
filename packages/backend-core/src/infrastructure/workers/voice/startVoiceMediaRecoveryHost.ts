import type { VoiceRecordingService } from '../../../core/domain/ports/speech/VoiceRecordingService.js';
import type { VoiceMessageClipRecovery } from '../../../core/application/services/voice/recordings/VoiceMessageClipRecovery.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';

/** The media process recovers its own persistent spool before deriving message clips. */
export function startVoiceMediaRecoveryHost(
  recordings: VoiceRecordingService,
  clips: VoiceMessageClipRecovery,
  logger: LoggerService,
  intervalMs = 15000
): WorkerHostHandle {
  const controller = new AbortController();
  let running: Promise<void> | undefined;

  const run = () => {
    if (controller.signal.aborted || running)
      return;

    running = (async () => {
      const result = await recordings.recover(Date.now(), controller.signal);
      controller.signal.throwIfAborted();

      await clips.recover(Date.now(), controller.signal);

      if (result.failed)
        logger.warn('Voice media recovery deferred', { failed: result.failed });
    })().catch(error => {
      if (!controller.signal.aborted)
        logger.warn('Voice media recovery deferred', { errorType: error instanceof Error ? error.name : 'unknown' });
    }).finally(() => {
      running = undefined;
    });
  };

  const timer = setInterval(run, intervalMs);
  timer.unref();
  run();

  return {
    stop: async () => {
      controller.abort();
      clearInterval(timer);

      await running;
    }
  };
}
