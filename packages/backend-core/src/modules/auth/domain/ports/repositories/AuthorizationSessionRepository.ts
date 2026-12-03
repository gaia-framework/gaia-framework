import type { AuthorizationSession } from "../../models/AuthorizationSession.js";
import type { DatabaseTransactionContext } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';

export interface StoredRefreshTokenInput {
  id: string;
  sessionId: string;
  selector: string;
  secretHash: string;
  generation: number;
  parentTokenId?: string;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export type RefreshRotationResult =
  | { status: "rotated"; session: AuthorizationSession }
  | { status: "replayed"; sessionId: string; userId: string }
  | { status: "invalid" };

export interface AuthorizationSessionRepository {
  create(session: AuthorizationSession, refreshToken: StoredRefreshTokenInput): Promise<void>;
  findRefreshTokenMetadata(selector: string): Promise<{ sessionId: string; generation: number } | null>;
  rotate(input: {
    selector: string;
    secretHash: string;
    expectedClientId: string;
    replacement: StoredRefreshTokenInput;
    idleLifetimeMs: number;
    now: Date;
  }): Promise<RefreshRotationResult>;
  findActive(sessionId: string, userId: string, authSessionVersion: number, now: Date): Promise<AuthorizationSession | null>;
  findById(sessionId: string): Promise<AuthorizationSession | null>;
  listForUser(userId: string, now: Date): Promise<AuthorizationSession[]>;
  revokeSession(sessionId: string, userId: string, reason: string, now: Date): Promise<boolean>;
  revokeOtherSessions(userId: string, currentSessionId: string, reason: string, now: Date): Promise<number>;
  revokeAllForUser(userId: string, reason: string, now: Date): Promise<number>;
  revokeAllForUserAndIncrementVersion(userId: string, reason: string, now: Date): Promise<number>;
  revokeByRefreshSelector(selector: string, secretHash: string, reason: string, now: Date): Promise<boolean>;
  retainOnlySessionInTransaction(
    userId: string,
    sessionId: string | null,
    reason: string,
    now: Date,
    transaction: DatabaseTransactionContext,
  ): Promise<{ retained: boolean; revokedSessionIds: string[] }>;
}
