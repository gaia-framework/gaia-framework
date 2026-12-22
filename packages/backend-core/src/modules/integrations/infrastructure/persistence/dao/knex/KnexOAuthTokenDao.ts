import { injectable, inject } from "inversify";
import type { Knex } from "knex";
import { OAuthTokenDao } from "../OAuthTokenDao.js";
import { v4 as uuidv4 } from "uuid";
import { OAuthToken, type OAuthRefreshUpdate } from "../../../../../../shared/domain/models/OAuthToken.js";
import { AppError } from "../../../../../../shared/types/errorTypes.js";
import { ConfigService } from "@gaia-framework/config";
import { decrypt, encrypt } from "../../../../../../shared/utils/crypto.js";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";

@injectable()
export class KnexOAuthTokenDao implements OAuthTokenDao {
  private readonly knexClient: Knex;

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.KnexClient) knexClient: Knex,
  ) {
    this.knexClient = knexClient;
  }

  private getEncryptionKey(): Buffer {
    return Buffer.from(this.configService.getString('integrations.oauthTokenEncryptionKey'), 'hex');
  }

  async getTokens(userId: string, provider: string, providerAccountId?: string): Promise<OAuthToken[]> {
    let query = this.knexClient<OAuthToken>("oauth_tokens")
      .where({ userId, provider });
    if (providerAccountId) query = query.andWhere({ providerAccountId });

    const results = await query;
    if (!results || results.length === 0) return [];

    return this.toUserCredentials(results);
  }

  async storeTokens(token: Omit<OAuthToken, 'id' | 'createdAt' | 'updatedAt'>, replaceGrant?: boolean): Promise<OAuthToken> {
    const id = uuidv4();
    const now = new Date();
    const key = this.getEncryptionKey();
    const encryptedAccessToken = token.accessToken
      ? JSON.stringify(encrypt(token.accessToken, key))
      : undefined;
    const encryptedRefreshToken = token.refreshToken
      ? JSON.stringify(encrypt(token.refreshToken, key))
      : undefined;
    const data = {
      ...token,
      accessToken: encryptedAccessToken,
      refreshToken: encryptedRefreshToken,
      scopes: token.scopes ? JSON.stringify(token.scopes) : undefined,
      id,
      createdAt: now,
      updatedAt: now,
      metadata: token.metadata ? JSON.stringify(token.metadata) : undefined,
    };
    const rows = await this.knexClient('oauth_tokens')
      .insert(data)
      .onConflict(['userId', 'provider', 'providerAccountId', "authType"])
      .merge({
        providerAccountUsername: data.providerAccountUsername,
        accessToken: data.accessToken ?? (replaceGrant ? null : undefined),
        refreshToken: data.refreshToken ?? (replaceGrant ? null : undefined),
        expiresAt: data.expiresAt ?? (replaceGrant ? null : undefined),
        scopes: data.scopes ?? (replaceGrant ? null : undefined),
        isPrimary: data.isPrimary,
        metadata: data.metadata,
        credentialVersion: this.knexClient.raw('COALESCE("oauth_tokens"."credentialVersion", 0) + 1'),
        refreshLeaseToken: null,
        refreshLeaseExpiresAt: null,
        updatedAt: now,
      })
      .returning('*');

    return this.toDomain(rows[0]);
  }

  async storeTokensIfAbsent(
    token: Omit<OAuthToken, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<{ credential: OAuthToken; created: boolean }> {
    const id = uuidv4();
    const now = new Date();
    const key = this.getEncryptionKey();
    const data = {
      ...token,
      accessToken: token.accessToken ? JSON.stringify(encrypt(token.accessToken, key)) : undefined,
      refreshToken: token.refreshToken ? JSON.stringify(encrypt(token.refreshToken, key)) : undefined,
      scopes: token.scopes ? JSON.stringify(token.scopes) : undefined,
      id,
      createdAt: now,
      updatedAt: now,
      metadata: token.metadata ? JSON.stringify(token.metadata) : undefined,
    };
    const rows = await this.knexClient('oauth_tokens')
      .insert(data)
      .onConflict(['userId', 'provider', 'providerAccountId', 'authType'])
      .ignore()
      .returning('*');
    if (rows[0]) return { credential: this.toDomain(rows[0]), created: true };

    const existing = await this.knexClient('oauth_tokens').where({
      userId: token.userId,
      provider: token.provider,
      providerAccountId: token.providerAccountId,
      authType: token.authType,
    }).first();
    if (!existing) throw new Error("OAuth credential insert conflict could not be resolved");
    return { credential: this.toDomain(existing), created: false };
  }

  async findAllByUser(userId: string, provider?: string): Promise<OAuthToken[]> {
    let query = this.knexClient('oauth_tokens').where({ userId });
    if (provider) {
      query = query.andWhere({ provider });
    }
    const results = await query;
    return this.toUserCredentials(results);
  }

  async findById(id: string): Promise<OAuthToken | null> {
    const row = await this.knexClient('oauth_tokens').where({ id }).first();
    return row ? this.toDomain(row) : null;
  }

  async claimRefresh(
    id: string,
    expectedVersion: number,
    leaseToken: string,
    leaseExpiresAt: Date,
    now: Date,
  ): Promise<OAuthToken | null> {
    const rows = await this.knexClient('oauth_tokens')
      .where({ id, credentialVersion: expectedVersion })
      .andWhere(builder => builder.whereNull('refreshLeaseToken').orWhere('refreshLeaseExpiresAt', '<=', now))
      .update({
        refreshLeaseToken: leaseToken,
        refreshLeaseExpiresAt: leaseExpiresAt,
        updatedAt: now,
      })
      .returning('*');
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async renewRefresh(
    id: string,
    expectedVersion: number,
    leaseToken: string,
    leaseExpiresAt: Date,
    now: Date,
  ): Promise<boolean> {
    const updated = await this.knexClient('oauth_tokens')
      .where({ id, credentialVersion: expectedVersion, refreshLeaseToken: leaseToken })
      .andWhere('refreshLeaseExpiresAt', '>', now)
      .update({ refreshLeaseExpiresAt: leaseExpiresAt, updatedAt: now });
    return updated === 1;
  }

  async completeRefresh(
    id: string,
    expectedVersion: number,
    leaseToken: string,
    tokens: OAuthRefreshUpdate,
    now: Date,
  ): Promise<OAuthToken | null> {
    const key = this.getEncryptionKey();
    const updates = {
      ...(tokens.accessToken === undefined ? {} : { accessToken: JSON.stringify(encrypt(tokens.accessToken, key)) }),
      ...(tokens.refreshToken === undefined ? {} : { refreshToken: JSON.stringify(encrypt(tokens.refreshToken, key)) }),
      ...(tokens.expiresAt === undefined ? {} : { expiresAt: tokens.expiresAt }),
      ...(tokens.scopes === undefined ? {} : { scopes: JSON.stringify(tokens.scopes) }),
      ...(tokens.metadata === undefined ? {} : { metadata: JSON.stringify(tokens.metadata) }),
      refreshLeaseToken: null,
      refreshLeaseExpiresAt: null,
      credentialVersion: expectedVersion + 1,
      updatedAt: now,
    };
    const rows = await this.knexClient('oauth_tokens')
      .where({ id, credentialVersion: expectedVersion, refreshLeaseToken: leaseToken })
      .andWhere('refreshLeaseExpiresAt', '>', now)
      .update(updates)
      .returning('*');
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async rejectRefresh(
    id: string,
    expectedVersion: number,
    leaseToken: string,
    metadata: Record<string, any>,
    now: Date,
  ): Promise<OAuthToken | null> {
    const rows = await this.knexClient('oauth_tokens')
      .where({ id, credentialVersion: expectedVersion, refreshLeaseToken: leaseToken })
      .andWhere('refreshLeaseExpiresAt', '>', now)
      .update({
        metadata: JSON.stringify(metadata),
        refreshLeaseToken: null,
        refreshLeaseExpiresAt: null,
        credentialVersion: expectedVersion + 1,
        updatedAt: now,
      })
      .returning('*');
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async markReconnectRequired(
    id: string,
    expectedVersion: number,
    metadata: Record<string, any>,
    now: Date,
  ): Promise<OAuthToken | null> {
    const rows = await this.knexClient('oauth_tokens')
      .where({ id, credentialVersion: expectedVersion })
      .whereNull('refreshLeaseToken')
      .update({
        metadata: JSON.stringify(metadata),
        credentialVersion: expectedVersion + 1,
        updatedAt: now,
      })
      .returning('*');
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async updateMetadata(
    id: string,
    expectedVersion: number,
    metadata: Record<string, any>,
    now: Date,
  ): Promise<OAuthToken | null> {
    const rows = await this.knexClient('oauth_tokens')
      .where({ id, credentialVersion: expectedVersion })
      .whereNull('refreshLeaseToken')
      .update({
        metadata: JSON.stringify(metadata),
        credentialVersion: expectedVersion + 1,
        updatedAt: now,
      })
      .returning('*');
    return rows[0] ? this.toDomain(rows[0]) : null;
  }

  async releaseRefresh(id: string, leaseToken: string): Promise<void> {
    await this.knexClient('oauth_tokens')
      .where({ id, refreshLeaseToken: leaseToken })
      .update({ refreshLeaseToken: null, refreshLeaseExpiresAt: null, updatedAt: new Date() });
  }

  async deleteTokens(userId: string, provider: string, providerAccountId: string): Promise<void> {
    await this.knexClient('oauth_tokens').where({ userId, provider, providerAccountId }).del();
  }

  async deleteCredential(userId: string, credentialId: string): Promise<void> {
    await this.knexClient('oauth_tokens').where({ id: credentialId, userId }).del();
  }

  async deleteTokensByProviderAccountId(provider: string, providerAccountId: string): Promise<void> {
    await this.knexClient('oauth_tokens').where({ provider, providerAccountId }).del();
  }

  async deleteTokensByProviderAccountIdOrUsername(
    provider: string,
    providerAccountId?: string,
    providerAccountUsername?: string,
    authType?: string
  ): Promise<void> {
    if (!providerAccountId && !providerAccountUsername) {
      throw new Error(
        "Must provide at least providerAccountId or providerAccountUsername to delete tokens."
      );
    }

    await this.knexClient('oauth_tokens')
      .where({ provider })
      .modify(function (qb) {
        if (authType) {
          qb.andWhere({ authType });
        }
        qb.andWhere(function () {
          if (providerAccountId && providerAccountUsername) {
            this.where({ providerAccountId }).orWhere({ providerAccountUsername });
          } else if (providerAccountId) {
            this.where({ providerAccountId });
          } else if (providerAccountUsername) {
            this.where({ providerAccountUsername });
          }
        });
      })
      .del();
  }

  async setPrimaryAccount(userId: string, provider: string, providerAccountId: string): Promise<void> {
    if (provider === "github") {
      return this.setPrimaryGitHubAccount(userId, providerAccountId);
    }

    await this.knexClient('oauth_tokens')
      .where({ userId, provider })
      .update({
        isPrimary: this.knexClient.raw(
          'CASE WHEN "providerAccountId" = ? THEN TRUE ELSE FALSE END',
          [providerAccountId]
        )
      });
  }

  private async setPrimaryGitHubAccount(userId: string, providerAccountId: string): Promise<void> {
    const owner = { userId, provider: "github" };

    await this.knexClient.transaction(async trx => {
      // The same GitHub user ID can identify both a personal connection and an App authorization.
      const rows = await trx<OAuthToken>("oauth_tokens")
        .where(owner)
        .select("id", "providerAccountId", "authType")
        .orderBy("id")
        .forUpdate();
      const candidates = rows.filter(row =>
        row.providerAccountId === providerAccountId && isGitHubAccount(row.authType)
      );
      const [target] = candidates;

      if (!target) {
        throw new AppError(404, "Account not found for this user and provider.", { code: "account_not_found" });
      }
      if (candidates.length > 1) {
        throw new AppError(400, "This ID matches multiple GitHub connections.", { code: "ambiguous_account" });
      }

      await trx("oauth_tokens")
        .where(owner)
        .update({ isPrimary: trx.raw('"id" = ?', [target.id]) });
    });
  }

  async updateMetadataByProviderAccountId(
    provider: string,
    providerAccountId: string,
    metadata: Record<string, any>
  ): Promise<void> {
    await this.knexClient.transaction(async trx => {
      const rows = await trx('oauth_tokens')
        .where({ provider, providerAccountId })
        .select('id', 'metadata', 'credentialVersion')
        .forUpdate();
      for (const row of rows) {
        const current = parseMetadata(row.metadata);
        const credentialVersion = Number(row.credentialVersion ?? 0);
        await trx('oauth_tokens')
          .where({ id: row.id, credentialVersion })
          .update({
            metadata: JSON.stringify({ ...current, ...metadata }),
            refreshLeaseToken: null,
            refreshLeaseExpiresAt: null,
            credentialVersion: credentialVersion + 1,
            updatedAt: new Date(),
          });
      }
    });
  }

  async updateProviderAccountUsername(
    provider: string,
    providerAccountId: string,
    providerAccountUsername: string
  ): Promise<void> {
    await this.knexClient('oauth_tokens')
      .where({ provider, providerAccountId })
      .update({
        providerAccountUsername,
        updatedAt: new Date()
      });
  }

  private parseScopes(scopes: unknown): string[] | undefined {
    if (!scopes) return undefined;
    if (Array.isArray(scopes)) return scopes as string[];
    if (typeof scopes === "string") return JSON.parse(scopes);
    return undefined;
  }

  private toUserCredentials(rows: readonly OAuthToken[]): OAuthToken[] {
    const credentials = rows.map(row => this.toDomain(row));
    const githubPrimaries = credentials.filter(token => token.provider === "github" && token.isPrimary);

    // Legacy ID collisions could mark both a user and an installation primary. Never choose by row order.
    if (githubPrimaries.length > 1) {
      for (const token of githubPrimaries) token.isPrimary = false;
    }

    return credentials;
  }

  private toDomain(row: any): OAuthToken {
    const key = this.getEncryptionKey();

    return {
      ...row,
      // Ignore primary flags on legacy GitHub App user grants, even before the next selection.
      isPrimary: Boolean(row.isPrimary) && (row.provider !== "github" || isGitHubAccount(row.authType)),
      accessToken: row.accessToken ? decrypt(JSON.parse(row.accessToken), key) : undefined,
      refreshToken: row.refreshToken ? decrypt(JSON.parse(row.refreshToken), key) : undefined,
      expiresAt: row.expiresAt ? new Date(row.expiresAt) : undefined,
      scopes: this.parseScopes(row.scopes),
      metadata: typeof row.metadata === "string" ? JSON.parse(row.metadata) : (row.metadata ?? {}),
      credentialVersion: Number(row.credentialVersion ?? 0),
      refreshLeaseToken: row.refreshLeaseToken ?? null,
      refreshLeaseExpiresAt: row.refreshLeaseExpiresAt ? new Date(row.refreshLeaseExpiresAt) : null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}

function isGitHubAccount(authType: OAuthToken["authType"]): boolean {
  return authType === "oauth" || authType === "app_installation";
}

function parseMetadata(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}
