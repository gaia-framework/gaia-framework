import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { OAuthTempStateDao } from "../OAuthTempStateDao.js";
import { OAuthTempState } from "../../../../../../shared/domain/models/OAuthTempState.js";
import { OAuthTokenTempStateOptions } from "../../../../../../shared/interfaces/OauthTokenStore.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";

@injectable()
export class KnexOAuthTempStateDao implements OAuthTempStateDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async createTempState(
    userId: string,
    state: string,
    opts: OAuthTokenTempStateOptions
  ): Promise<void> {
    await this.knexClient('oauth_temp_states').insert({
      state,
      userId,
      challenge: opts.challenge,
      codeVerifier: opts.codeVerifier,
      redirectUri: opts.redirectUri,
      expiresAt: opts.expiresAt,
      ip: opts.ip,
      txnId: opts.txnId,
      userAgent: opts.userAgent,
      createdAt: new Date(),
      type: opts.type,
      ...(opts.continuation
        ? { continuation: JSON.stringify(opts.continuation) }
        : {}),
    });
  }

  async getTempState(state: string): Promise<OAuthTempState | null> {
    const row = await this.knexClient('oauth_temp_states').where({ state }).first();
    return row ? {
      state: row.state,
      userId: row.userId,
      challenge: row.challenge,
      codeVerifier: row.codeVerifier,
      redirectUri: row.redirectUri,
      expiresAt: row.expiresAt,
      txnId: row.txnId,
      ip: row.ip,
      userAgent: row.userAgent,
      createdAt: row.createdAt,
      type: row.type,
      continuation: parseContinuation(row.continuation),
    } : null;
  }

  async consumeTempState(state: string): Promise<OAuthTempState | null> {
    return this.knexClient.transaction(async trx => {
      const row = await trx('oauth_temp_states')
        .where({ state })
        .andWhere('expiresAt', '>', Date.now())
        .first();
      if (!row) return null;
      const deleted = await trx('oauth_temp_states')
        .where({ state })
        .andWhere('expiresAt', '>', Date.now())
        .delete();
      return deleted === 1 ? {
      state: row.state,
      userId: row.userId,
      challenge: row.challenge,
      codeVerifier: row.codeVerifier,
      redirectUri: row.redirectUri,
      expiresAt: row.expiresAt,
      txnId: row.txnId,
      ip: row.ip,
      userAgent: row.userAgent,
      createdAt: row.createdAt,
      type: row.type,
      continuation: parseContinuation(row.continuation),
      } : null;
    });
  }

  async updateTempState(state: string, updates: Partial<OAuthTempState>): Promise<void> {
    await this.knexClient('oauth_temp_states').where({ state }).update({
      ...updates,
      ...(updates.continuation !== undefined
        ? { continuation: JSON.stringify(updates.continuation) }
        : {}),
    });
  }

  pruneExpiredMcpStates(now: Date, limit: number): Promise<number> {
    const expired = this.knexClient("oauth_temp_states").select("state")
      // Match the partial index predicate so the sweep only visits MCP records.
      .whereRaw("substr(state, 1, 4) = 'mcp-'").andWhere("expiresAt", "<=", now.getTime())
      .orderBy("expiresAt").limit(limit);
    return this.knexClient("oauth_temp_states").whereIn("state", expired)
      .andWhere("expiresAt", "<=", now.getTime()).delete();
  }

  async deleteTempState(state: string): Promise<void> {
    await this.knexClient('oauth_temp_states').where({ state }).del();
  }
}

function parseContinuation(value: unknown): Record<string, unknown> | undefined {
  if (!value) return undefined;
  if (typeof value === "string") return JSON.parse(value) as Record<string, unknown>;
  return value as Record<string, unknown>;
}
