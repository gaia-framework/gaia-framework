export interface ConversationContextLeaseRepository {
  acquire(id: string, conversationId: string, userId: string, expiresAt: number): Promise<void>;
  renew(id: string, now: number, expiresAt: number): Promise<boolean>;
  release(id: string): Promise<void>;
}
