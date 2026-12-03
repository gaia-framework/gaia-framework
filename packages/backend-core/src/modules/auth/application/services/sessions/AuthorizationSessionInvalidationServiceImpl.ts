import { inject, injectable } from "inversify";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type { SecurityEventService } from "../../../../../core/domain/ports/services/security/SecurityEventService.js";
import type { AuthorizationSessionInvalidationPort } from "../../../../../shared/application/services/authorization/AuthorizationSessionInvalidationPort.js";
import AuthTypes from "../../../infrastructure/di/types.js";
import type { AuthorizationSessionRepository } from "../../../domain/ports/repositories/AuthorizationSessionRepository.js";
import type { AuthorizationSessionStatusPort } from "./AuthorizationSessionStatusPort.js";
import type { DatabaseTransactionContext } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';

@injectable()
export class AuthorizationSessionInvalidationServiceImpl implements AuthorizationSessionInvalidationPort {
  constructor(
    @inject(AuthTypes.AuthorizationSessionRepository) private readonly sessions: AuthorizationSessionRepository,
    @inject(CoreTypes.SecurityEventService) private readonly securityEvents: SecurityEventService,
    @inject(AuthTypes.AuthorizationSessionStatusPort) private readonly sessionStatus: AuthorizationSessionStatusPort,
  ) {}

  async revokeAllSessionsForUser(userId: string, reason: string): Promise<number> {
    const sessionIds = (await this.sessions.listForUser(userId, new Date())).map(session => session.id);
    const revoked = await this.sessions.revokeAllForUser(userId, reason, new Date());
    if (revoked > 0) await this.sessionStatus.markRevoked(sessionIds);
    await this.securityEvents.record({
      userId,
      eventType: "authorization_sessions_revoked",
      severity: "warning",
      outcome: "success",
      ip: null,
      userAgent: null,
      metadata: { reason, mode: "all_without_version_change", revoked },
    });
    return revoked;
  }

  async retainOnlySession(
    userId: string,
    sessionId: string | null,
    reason: string,
  ): Promise<{ retained: boolean; revoked: number }> {
    const activeSessions = await this.sessions.listForUser(userId, new Date());
    const retained = Boolean(sessionId && activeSessions.some(session => session.id === sessionId));
    const revokedIds = activeSessions.filter(session => !retained || session.id !== sessionId).map(session => session.id);
    const revoked = retained && sessionId
      ? await this.sessions.revokeOtherSessions(userId, sessionId, reason, new Date())
      : await this.sessions.revokeAllForUser(userId, reason, new Date());
    if (revokedIds.length > 0) await this.sessionStatus.markRevoked(revokedIds);
    await this.securityEvents.record({
      userId,
      eventType: 'authorization_sessions_revoked',
      severity: 'warning',
      outcome: 'success',
      ip: null,
      userAgent: null,
      metadata: { reason, mode: retained ? 'others' : 'all_without_version_change', revoked },
    });
    return { retained, revoked };
  }

  retainOnlySessionInTransaction(
    userId: string,
    sessionId: string | null,
    reason: string,
    transaction: DatabaseTransactionContext,
  ): Promise<{ retained: boolean; revokedSessionIds: string[] }> {
    return this.sessions.retainOnlySessionInTransaction(userId, sessionId, reason, new Date(), transaction);
  }

  async publishRetainedSessionRevocation(
    userId: string,
    reason: string,
    result: { retained: boolean; revokedSessionIds: string[] },
  ): Promise<void> {
    if (result.revokedSessionIds.length > 0) await this.sessionStatus.markRevoked(result.revokedSessionIds);
    await this.securityEvents.record({
      userId,
      eventType: 'authorization_sessions_revoked',
      severity: 'warning',
      outcome: 'success',
      ip: null,
      userAgent: null,
      metadata: {
        reason,
        mode: result.retained ? 'others' : 'all_without_version_change',
        revoked: result.revokedSessionIds.length,
      },
    });
  }
}
