import type { DatabaseTransactionContext } from '../../../persistence/DatabaseUnitOfWork.js';

export interface AuthorizationSessionInvalidationPort {
  revokeAllSessionsForUser(userId: string, reason: string): Promise<number>;
  retainOnlySession(userId: string, sessionId: string | null, reason: string): Promise<{ retained: boolean; revoked: number }>;
  retainOnlySessionInTransaction(
    userId: string,
    sessionId: string | null,
    reason: string,
    transaction: DatabaseTransactionContext,
  ): Promise<{ retained: boolean; revokedSessionIds: string[] }>;
  publishRetainedSessionRevocation(
    userId: string,
    reason: string,
    result: { retained: boolean; revokedSessionIds: string[] },
  ): Promise<void>;
}
