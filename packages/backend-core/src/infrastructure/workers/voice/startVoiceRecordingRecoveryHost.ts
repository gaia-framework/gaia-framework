import type { VoiceRecordingService } from '../../../core/domain/ports/speech/VoiceRecordingService.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import type { WorkerHostHandle } from '../../../shared/runtime/workers/WorkerHostHandle.js';

/** API-local media work, in both profiles. A distributed task worker does not own this instance's spool. */
export function startVoiceRecordingRecoveryHost(
  recordings: VoiceRecordingService,
  logger: LoggerService,
  intervalMs = 15_000
): WorkerHostHandle {
  const controller = new AbortController();
  let pending: Promise<void> | undefined;

  const recover = () => {
    if (pending || controller.signal.aborted)
      return;

    pending = recordings.recover(Date.now(), controller.signal).then(result => {
      if (!controller.signal.aborted && result.failed)
        logger.warn('Local voice recording recovery deferred', { failed: result.failed });
    }).catch(error => {
      if (!controller.signal.aborted)
        logger.warn('Local voice recording recovery failed', {
          errorType: error instanceof Error ? error.name : 'unknown',
        });
    }).finally(() => {
      pending = undefined;
    });
  };

  const timer = setInterval(recover, intervalMs);
  timer.unref();
  recover();

  return {
    stop: async () => {
      controller.abort();
      clearInterval(timer);

      await pending;
    }
  };
}
