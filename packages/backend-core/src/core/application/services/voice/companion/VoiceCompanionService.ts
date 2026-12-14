import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { Direction, DirectionRequest } from '../../../../domain/models/voice/CompanionDirection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { CompanionDecisions } from './CompanionDecisions.js';

@injectable()
export class VoiceCompanionService {
  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly sessions: Pick<VoiceSessionRepository, 'find'>,
    @inject(CompanionDecisions) private readonly decisions: CompanionDecisions
  ) {}

  async decide(sessionId: string, userId: string, input: DirectionRequest, signal: AbortSignal): Promise<Direction> {
    const session = await this.sessions.find(sessionId, userId);

    if (!session || session.userId !== userId || session.sessionId !== sessionId)
      throw new AppError(404, 'Voice session not found.');
    if (session.status !== 'active' || !(session.leaseExpiresAt > Date.now()))
      throw new AppError(409, 'An active voice call is required.');

    return this.decisions.decide(input, signal, userId, session.conversationId);
  }
}
