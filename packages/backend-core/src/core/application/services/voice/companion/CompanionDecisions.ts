import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { Direction, DirectionRequest } from '../../../../domain/models/voice/CompanionDirection.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { CompanionDirector } from './CompanionDirector.js';
import { CompanionScopeChanged } from './CompanionPersonality.js';

/** One process-local budget per owner, shared by voice and Run decisions. */
@injectable()
export class CompanionDecisions {
  private readonly inFlight = new Set<string>();
  private readonly recent = new Map<string, number[]>();

  constructor(
    @inject(CoreTypes.CompanionDirector) private readonly director: Pick<CompanionDirector, 'decide'>
  ) {}

  async decide(input: DirectionRequest, signal: AbortSignal, userId: string, conversationId: string): Promise<Direction> {
    signal.throwIfAborted();
    this.admit(userId, input.surface === 'chat');
    try {
      const decision = await this.director.decide(input, signal, userId, conversationId);
      signal.throwIfAborted();
      if (decision) return decision;
    } catch (error) {
      if (error instanceof CompanionScopeChanged) throw error;
      // Provider errors can contain request details. Do not log or expose them.
    } finally {
      this.inFlight.delete(userId);
    }
    throw new AppError(503, 'Voice companion unavailable.');
  }

  private admit(userId: string, chat: boolean): void {
    const now = Date.now();
    const attempts = (this.recent.get(userId) ?? []).filter(time => now - time < 60_000);
    if (this.inFlight.has(userId) || this.inFlight.size >= 8 || attempts.length >= 30
      || now - (attempts.at(-1) ?? -Infinity) < 400)
      throw new AppError(429, `${chat ? 'Companion' : 'Voice companion'} is busy. Please wait before trying again.`);

    this.inFlight.add(userId);
    attempts.push(now);
    this.recent.set(userId, attempts);
    // Retain only timestamps, including cancelled requests that may have incurred usage.
    setTimeout(() => {
      if (this.recent.get(userId) === attempts) this.recent.delete(userId);
    }, 60_000).unref();
  }
}
