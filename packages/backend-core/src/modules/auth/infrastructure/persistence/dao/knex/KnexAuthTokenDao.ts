import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { AuthToken, AuthTokenType } from "../../../../domain/models/AuthToken.js";
import { AuthTokenDao } from "../AuthTokenDao.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import { v4 as uuidv4 } from "uuid";
import type { DatabaseTransactionContext } from "../../../../../../shared/persistence/DatabaseUnitOfWork.js";
import { getKnexTransaction } from "../../../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js";

@injectable()
export class KnexAuthTokenDao implements AuthTokenDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async create(token: Omit<AuthToken, 'id' | 'createdAt'>): Promise<AuthToken> {
    const id = uuidv4();
    const [created] = await this.knexClient("auth_tokens")
      .insert({
        ...token,
        metadata: token.metadata ? JSON.stringify(token.metadata) : null,
        id,
        createdAt: new Date()
      })
      .returning("*");
    return this.toDomain(created);
  }

  async findByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined> {
    const row = await this.knexClient("auth_tokens")
      .where({ tokenHash, type })
      .andWhere("usedAt", null)
      .andWhere("revokedAt", null)
      .andWhere("expiresAt", ">", new Date())
      .first();
    return row ? this.toDomain(row) : undefined;
  }

  async findAnyByTokenHash(tokenHash: Buffer, type: AuthTokenType): Promise<AuthToken | undefined> {
    const row = await this.knexClient("auth_tokens")
      .where({ tokenHash, type })
      .first();
    return row ? this.toDomain(row) : undefined;
  }

  async findActiveByUserId(userId: string, type?: AuthTokenType): Promise<AuthToken[]> {
    const query = this.knexClient("auth_tokens")
      .where({ userId })
      .andWhere("usedAt", null)
      .andWhere("revokedAt", null)
      .andWhere("expiresAt", ">", new Date());
    if (type) query.andWhere({ type });
    const rows = await query;
    return rows.map((row) => this.toDomain(row));
  }

  async markUsed(
    id: string,
    consumedIp?: string,
    consumedUserAgent?: string,
    transaction?: DatabaseTransactionContext,
  ): Promise<boolean> {
    const query = transaction ? getKnexTransaction(transaction) : this.knexClient;
    const updated = await query<AuthToken>("auth_tokens")
      .where({ id })
      .whereNull("usedAt")
      .whereNull("revokedAt")
      .andWhere("expiresAt", ">", new Date())
      .update({
        usedAt: new Date(),
        consumedIp: consumedIp ?? null,
        consumedUserAgent: consumedUserAgent ?? null,
      });
    return updated === 1;
  }

  async markRevoked(id: string): Promise<void> {
    await this.knexClient<AuthToken>("auth_tokens")
      .where({ id })
      .update({ revokedAt: new Date() });
  }

  async deleteExpired(): Promise<number> {
    const result = await this.knexClient<AuthToken>("auth_tokens")
      .where("expiresAt", "<", new Date())
      .del();
    return result;
  }

  private toDomain(row: any): AuthToken {
    return {
      ...row,
      createdAt: new Date(row.createdAt),
      expiresAt: new Date(row.expiresAt),
      usedAt: row.usedAt == null ? null : new Date(row.usedAt),
      revokedAt: row.revokedAt == null ? null : new Date(row.revokedAt),
      metadata: row.metadata
        ? typeof row.metadata === 'string'
          ? JSON.parse(row.metadata)
          : row.metadata
        : null,
    };
  }
}
