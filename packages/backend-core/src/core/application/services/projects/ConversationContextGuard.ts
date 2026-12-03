import { inject, injectable } from 'inversify';
import type { ConversationContextLeaseRepository } from '../../../domain/ports/repositories/conversations/ConversationContextLeaseRepository.js';
import CoreTypes from '../../../infrastructure/di/types.js';

const LEASE_MS = 30_000;
const SAFETY_MARGIN_MS = 10_000;

export interface ConversationContextLease {
  release(): Promise<void>;
  /** Stop renewal after failed teardown; retain the database fence until its expiry. */
  abandon(): void;
}

/** Holds project membership while a realtime connection retains hydrated context. */
@injectable()
export class ConversationContextGuard {
  constructor(@inject(CoreTypes.ConversationContextLeaseRepository) private readonly leases: ConversationContextLeaseRepository) {}

  async hold(id: string, conversationId: string, userId: string, onLost: () => void): Promise<ConversationContextLease> {
    const startedAt = Date.now();
    await this.leases.acquire(id, conversationId, userId, startedAt + LEASE_MS);
    if (Date.now() >= startedAt + LEASE_MS - SAFETY_MARGIN_MS) {
      await this.leases.release(id);
      throw new Error('Conversation context admission expired. Reconnect to continue.');
    }

    let stopped = false;
    let renewing = false;
    let deadline: ReturnType<typeof setTimeout>;
    let heartbeat: ReturnType<typeof setInterval>;

    const abandon = () => {
      stopped = true;
      clearTimeout(deadline);
      clearInterval(heartbeat);
    };
    const stop = async () => {
      if (stopped) return;
      abandon();
      await this.leases.release(id);
    };
    const lose = () => {
      if (stopped) return;
      // Terminate retained provider context before releasing its move fence.
      try {
        onLost();
        void stop().catch(() => undefined);
      } catch {
        // If teardown fails, retain the database fence until its natural expiry.
        abandon();
      }
    };
    const arm = (renewedAt: number) => {
      clearTimeout(deadline);
      deadline = setTimeout(lose, Math.max(0, renewedAt + LEASE_MS - SAFETY_MARGIN_MS - Date.now()));
      deadline.unref();
    };
    const renew = async () => {
      if (stopped || renewing) return;
      renewing = true;
      const renewedAt = Date.now();
      try {
        const retained = await this.leases.renew(id, renewedAt, renewedAt + LEASE_MS);
        if (stopped) return;
        if (retained) arm(renewedAt);
        else lose();
      } catch {
        lose();
      } finally {
        renewing = false;
      }
    };

    arm(startedAt);
    heartbeat = setInterval(() => void renew(), 5_000);
    heartbeat.unref();
    return { release: stop, abandon };
  }
}
