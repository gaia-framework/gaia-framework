import { inject, injectable, optional } from "inversify";
import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { RedisClientManager } from "../../../../shared/cache/redis/RedisClientManager.js";
import type { AuthorizationSessionStatusPort } from "../../application/services/sessions/AuthorizationSessionStatusPort.js";
import type { AuthorizationSessionRepository } from "../../domain/ports/repositories/AuthorizationSessionRepository.js";
import AuthTypes from "../di/types.js";
import type { MicrosoftIdentityGateway } from '../../application/ports/MicrosoftIdentityGateway.js';

@injectable()
export class AuthorizationSessionStatusService implements AuthorizationSessionStatusPort {
  private readonly localTombstones = new Map<string, number>();

  constructor(
    @inject(AuthTypes.AuthorizationSessionRepository) private readonly sessions: AuthorizationSessionRepository,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
    @inject(AuthTypes.MicrosoftIdentityGateway) private readonly microsoftIdentityGateway: MicrosoftIdentityGateway,
    @inject(CoreTypes.RedisClientManager) @optional() private readonly redis?: RedisClientManager,
  ) {}

  async isActive(sessionId: string, userId: string, authSessionVersion: number): Promise<boolean> {
    if (this.isLocallyRevoked(sessionId) || await this.isRedisRevoked(sessionId)) return false;
    const session = await this.sessions.findActive(sessionId, userId, authSessionVersion, new Date());
    return Boolean(session && this.microsoftIdentityGateway.isSessionAllowed(session));
  }

  async markRevoked(sessionIds: readonly string[]): Promise<void> {
    const ids = [...new Set(sessionIds.filter(Boolean))];
    if (ids.length === 0) return;
    const ttlSeconds = this.tombstoneLifetimeSeconds;
    const expiresAt = Date.now() + ttlSeconds * 1000;
    for (const sessionId of ids) this.localTombstones.set(sessionId, expiresAt);

    if (!this.redis?.isConnected()) return;
    try {
      const client = this.redis.getClient();
      await Promise.all(ids.map(sessionId => client.set(this.redisKey(sessionId), "1", { EX: ttlSeconds })));
    } catch {
      this.logger.warn("Authorization session revocation cache update failed", { category: "session_cache_unavailable" });
    }
  }

  private isLocallyRevoked(sessionId: string): boolean {
    const expiresAt = this.localTombstones.get(sessionId);
    if (!expiresAt) return false;
    if (expiresAt <= Date.now()) {
      this.localTombstones.delete(sessionId);
      return false;
    }
    return true;
  }

  private async isRedisRevoked(sessionId: string): Promise<boolean> {
    if (!this.redis?.isConnected()) return false;
    try {
      return Boolean(await this.redis.getClient().get(this.redisKey(sessionId)));
    } catch {
      this.logger.warn("Authorization session revocation cache lookup failed", { category: "session_cache_unavailable" });
      return false;
    }
  }

  private redisKey(sessionId: string): string {
    return `auth:session:revoked:${sessionId}`;
  }

  private get tombstoneLifetimeSeconds(): number {
    const accessLifetime = this.config.getOptionalNumber("auth.accessTokens.lifetimeSeconds") ?? 900;
    const clockTolerance = this.config.getOptionalNumber("auth.accessTokens.clockToleranceSeconds") ?? 30;
    return Math.max(60, accessLifetime + clockTolerance);
  }
}
