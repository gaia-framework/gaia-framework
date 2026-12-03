import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import {
  AUTHENTICATION_PROVIDERS,
  hasValidAuthenticationProvenance,
} from "../../../domain/models/AuthorizationSession.js";
import type { OAuthAuthorizationCodeRecord, OAuthAuthorizationCodeRepository } from "../../../domain/ports/repositories/OAuthAuthorizationCodeRepository.js";

@injectable()
export class KnexOAuthAuthorizationCodeRepository implements OAuthAuthorizationCodeRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly knex: Knex) {}

  async create(record: OAuthAuthorizationCodeRecord): Promise<void> {
    if (!hasValidAuthenticationProvenance(record)) {
      throw new Error('OAuth authorization code authentication provenance is invalid.');
    }
    await this.knex("oauth_authorization_codes").insert({
      id: record.id,
      userId: record.userId,
      sourceSessionId: record.sourceSessionId,
      codeHash: record.codeHash,
      clientId: record.clientId,
      redirectUri: record.redirectUri,
      codeChallenge: record.codeChallenge,
      codeChallengeMethod: record.codeChallengeMethod,
      scope: record.scopes.join(" "),
      assuranceLevel: record.assuranceLevel,
      authenticationMethods: JSON.stringify(record.authenticationMethods),
      authenticationProvider: record.authenticationProvider ?? null,
      authenticationAccountType: record.authenticationAccountType ?? null,
      authenticationTenantId: record.authenticationTenantId ?? null,
      authenticatedAt: record.authenticatedAt,
      expiresAt: record.expiresAt,
      consumedAt: record.consumedAt ?? null,
      createdAt: record.createdAt,
    });
  }

  async findByHash(codeHash: string): Promise<OAuthAuthorizationCodeRecord | undefined> {
    const row = await this.knex("oauth_authorization_codes").where({ codeHash }).first();
    return row ? this.map(row as Record<string, unknown>) : undefined;
  }

  async consume(id: string, consumedAt: Date): Promise<boolean> {
    return await this.knex("oauth_authorization_codes")
      .where({ id })
      .whereNull("consumedAt")
      .where("expiresAt", ">", consumedAt)
      .whereExists(
        this.knex('auth_sessions as source_session')
          .join('users as source_user', 'source_user.id', 'source_session.userId')
          .select(this.knex.raw('1'))
          .whereRaw('?? = ??', ['source_session.id', 'oauth_authorization_codes.sourceSessionId'])
          .whereRaw('?? = ??', ['source_session.userId', 'oauth_authorization_codes.userId'])
          .whereNull('source_session.revokedAt')
          .where('source_session.idleExpiresAt', '>', consumedAt)
          .where('source_session.absoluteExpiresAt', '>', consumedAt)
          .where('source_user.status', 'active')
          .whereRaw('?? = ??', ['source_user.authSessionVersion', 'source_session.authSessionVersion']),
      )
      .update({ consumedAt }) === 1;
  }

  private map(row: Record<string, unknown>): OAuthAuthorizationCodeRecord {
    const record: OAuthAuthorizationCodeRecord = {
      id: String(row.id), userId: String(row.userId),
      sourceSessionId: this.requiredString(row, "sourceSessionId"),
      codeHash: String(row.codeHash), clientId: String(row.clientId), redirectUri: String(row.redirectUri),
      codeChallenge: String(row.codeChallenge), codeChallengeMethod: "S256",
      scopes: String(row.scope).split(" ").filter(Boolean),
      assuranceLevel: String(row.assuranceLevel) as OAuthAuthorizationCodeRecord["assuranceLevel"],
      authenticationMethods: JSON.parse(String(row.authenticationMethods)) as OAuthAuthorizationCodeRecord["authenticationMethods"],
      authenticationProvider: this.optionalEnum(
        row,
        'authenticationProvider',
        AUTHENTICATION_PROVIDERS,
      ),
      authenticationAccountType: this.optionalEnum(
        row,
        'authenticationAccountType',
        ['organization', 'personal'] as const,
      ),
      authenticationTenantId: this.optionalString(row, 'authenticationTenantId'),
      authenticatedAt: new Date(row.authenticatedAt as string | Date), expiresAt: new Date(row.expiresAt as string | Date),
      consumedAt: row.consumedAt ? new Date(row.consumedAt as string | Date) : undefined,
      createdAt: new Date(row.createdAt as string | Date),
    };
    if (!hasValidAuthenticationProvenance(record)) {
      throw new Error('Malformed OAuth authorization code record: authentication provenance is invalid');
    }
    return record;
  }

  private requiredString(row: Record<string, unknown>, field: string): string {
    const value = row[field];
    if (typeof value !== "string" || !value) {
      throw new Error(`Malformed OAuth authorization code record: ${field} is missing`);
    }
    return value;
  }

  private optionalString(row: Record<string, unknown>, field: string): string | undefined {
    const value = row[field];
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || !value) {
      throw new Error(`Malformed OAuth authorization code record: ${field} is invalid`);
    }
    return value;
  }

  private optionalEnum<T extends string>(
    row: Record<string, unknown>,
    field: string,
    allowedValues: readonly T[],
  ): T | undefined {
    const value = this.optionalString(row, field);
    if (value === undefined) return undefined;
    if (!allowedValues.includes(value as T)) {
      throw new Error(`Malformed OAuth authorization code record: ${field} is invalid`);
    }
    return value as T;
  }
}
