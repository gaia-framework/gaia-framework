import { inject, injectable, optional } from "inversify";
import type { MetricsService } from "../../../../../core/domain/ports/metrics/MetricsService.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import AuthTypes from "../../../infrastructure/di/types.js";
import { AuthToken, AuthTokenType } from "../../../domain/models/AuthToken.js";
import { AuthTokenRepository } from "../../../domain/ports/repositories/AuthTokenRepository.js";
import { AuthTokenAppService } from "./AuthTokenAppService.js";
import type { DatabaseTransactionContext } from "../../../../../shared/persistence/DatabaseUnitOfWork.js";

@injectable()
export class AuthTokenAppServiceImpl implements AuthTokenAppService {
  @inject(CoreTypes.MetricsService) @optional()
  private readonly metricsService?: MetricsService;

  constructor(
    @inject(AuthTypes.AuthTokenRepository) private readonly repo: AuthTokenRepository
  ) {}

  async create(token: Omit<AuthToken, 'id' | 'createdAt'>): Promise<AuthToken> {
    return this.repo.create(token);
  }

  async findByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined> {
    return this.repo.findByTokenHash(tokenHash, type);
  }

  async findAnyByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined> {
    return this.repo.findAnyByTokenHash(tokenHash, type);
  }

  async findActiveByUserId(userId: string, type?: AuthTokenType): Promise<AuthToken[]> {
    return this.repo.findActiveByUserId(userId, type);
  }

  async markUsed(
    id: string,
    consumedIp?: string,
    consumedUserAgent?: string,
    transaction?: DatabaseTransactionContext,
  ): Promise<void> {
    const marked = transaction
      ? await this.repo.markUsed(id, consumedIp, consumedUserAgent, transaction)
      : await this.repo.markUsed(id, consumedIp, consumedUserAgent);
    if (!marked) {
      this.metricsService?.incrementCounter("auth_artifact_replay_rejections_total");
      throw new Error("Authentication artifact is no longer active");
    }
  }

  async markRevoked(id: string): Promise<void> {
    await this.repo.markRevoked(id);
  }

  async deleteExpired(): Promise<number> {
    return this.repo.deleteExpired();
  }
}
