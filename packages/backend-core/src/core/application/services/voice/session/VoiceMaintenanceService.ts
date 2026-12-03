import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { VoiceDelegationCoordinator } from '../tasks/VoiceDelegationCoordinator.js';
import type { LoggerService } from '../../../../domain/ports/services/LoggerService.js';
import { VoiceStateConflictError } from '../../../../domain/errors/VoiceStateConflictError.js';

@injectable()
export class VoiceMaintenanceService {
  private cursor = '';

  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly sessions: VoiceSessionRepository,
    @inject(CoreTypes.VoiceDelegationCoordinator) private readonly delegations: VoiceDelegationCoordinator,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService
  ) {}

  async recover(now: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const expired = await this.sessions.expire(now);
    const candidates = await this.sessions.recoveryCandidates(now, this.cursor, 10);
    this.cursor = candidates.length === 10 ? candidates.at(-1)!.sessionId : '';
    let tasksReconciled = 0;

    for (const candidate of candidates) {
      signal?.throwIfAborted();

      try {
        if (await this.delegations.recover(candidate))
          tasksReconciled++;
      }
      catch (error) {
        if (!(error instanceof VoiceStateConflictError))
          this.logger.warn('Voice task recovery deferred', {
            sessionId: candidate.sessionId,
            errorType: error instanceof Error ? error.name : 'unknown'
          });
      }
    }

    return { expired, tasksReconciled };
  }
}
