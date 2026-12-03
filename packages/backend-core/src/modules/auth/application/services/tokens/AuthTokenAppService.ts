import { AuthToken, AuthTokenType } from "../../../domain/models/AuthToken.js";

import type { DatabaseTransactionContext } from "../../../../../shared/persistence/DatabaseUnitOfWork.js";

export interface AuthTokenAppService {
  create(token: Omit<AuthToken, 'id' | 'createdAt'>): Promise<AuthToken>;
  findByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined>;
  findAnyByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined>;
  findActiveByUserId(userId: string, type?: AuthTokenType): Promise<AuthToken[]>;
  markUsed(
    id: string,
    consumedIp?: string,
    consumedUserAgent?: string,
    transaction?: DatabaseTransactionContext,
  ): Promise<void>;
  markRevoked(id: string): Promise<void>;
  deleteExpired(): Promise<number>;
}
