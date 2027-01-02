import crypto from "node:crypto";
import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import type { DatabaseTransactionContext } from '../../../../../shared/persistence/DatabaseUnitOfWork.js';
import { getKnexTransaction } from '../../../../../shared/persistence/knex/KnexDatabaseUnitOfWork.js';
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type { AssuranceLevel, AssuranceMethod } from "../../../../../core/domain/models/Assurance.js";
import {
  AUTHENTICATION_PROVIDERS,
  hasValidAuthenticationProvenance,
  type AuthenticationProvider,
  type AuthorizationSession,
  type MicrosoftAuthenticationAccountType,
} from "../../../domain/models/AuthorizationSession.js";
import type {
  AuthorizationSessionRepository,
  RefreshRotationResult,
  StoredRefreshTokenInput,
} from "../../../domain/ports/repositories/AuthorizationSessionRepository.js";
import AuthTypes from '../../di/types.js';
import type { MicrosoftIdentityGateway } from '../../../application/ports/MicrosoftIdentityGateway.js';

interface SessionRow {
  id: string;
  userId: string;
  clientId: string;
  scope: string;
  assuranceLevel: AssuranceLevel;
  authenticationMethods: string;
  authenticationProvider?: AuthenticationProvider | null;
  authenticationAccountType?: MicrosoftAuthenticationAccountType | null;
  authenticationTenantId?: string | null;
  authenticatedAt: Date | string;
  authSessionVersion: number;
  idleExpiresAt: Date | string;
  absoluteExpiresAt: Date | string;
  lastRefreshedAt: Date | string;
  lastUsedAt: Date | string;
  revokedAt?: Date | string | null;
  revocationReason?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

@injectable()
export class KnexAuthorizationSessionRepository implements AuthorizationSessionRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knex: Knex,
    @inject(AuthTypes.MicrosoftIdentityGateway) private readonly microsoftIdentityGateway: MicrosoftIdentityGateway,
  ) {}

  async create(session: AuthorizationSession, refreshToken: StoredRefreshTokenInput): Promise<void> {
    if (!hasValidAuthenticationProvenance(session)) {
      throw new Error('Authorization session authentication provenance is invalid.');
    }
    await this.knex.transaction(async trx => {
      await trx("auth_sessions").insert(this.toSessionRow(session));
      await trx("auth_refresh_tokens").insert(refreshToken);
    });
  }

  async findRefreshTokenMetadata(selector: string): Promise<{ sessionId: string; generation: number } | null> {
    const row = await this.knex("auth_refresh_tokens").select("sessionId", "generation").where({ selector }).first();
    return row ? { sessionId: row.sessionId as string, generation: Number(row.generation) } : null;
  }

  async rotate(input: {
    selector: string;
    secretHash: string;
    expectedClientId: string;
    replacement: StoredRefreshTokenInput;
    idleLifetimeMs: number;
    now: Date;
  }): Promise<RefreshRotationResult> {
    return this.knex.transaction(async trx => {
      const token = await trx("auth_refresh_tokens").where({ selector: input.selector }).forUpdate().first();
      if (!token || !this.hashesMatch(token.secretHash, input.secretHash)) return { status: "invalid" };

      const sessionRow = await trx("auth_sessions").where({ id: token.sessionId }).forUpdate().first() as SessionRow | undefined;
      if (!sessionRow) return { status: "invalid" };

      if (token.consumedAt) {
        await this.revokeFamily(trx, sessionRow.id, "refresh_token_reuse", input.now);
        return { status: "replayed", sessionId: sessionRow.id, userId: sessionRow.userId };
      }

      const user = await trx("users").where({ id: sessionRow.userId }).forUpdate().first();
      const session = this.fromSessionRow(sessionRow);
      if (!user
        || user.status !== "active"
        || session.revokedAt
        || session.clientId !== input.expectedClientId
        || session.authSessionVersion !== Number(user.authSessionVersion ?? 0)
        || token.revokedAt
        || new Date(token.expiresAt) <= input.now
        || session.idleExpiresAt <= input.now
        || session.absoluteExpiresAt <= input.now
        || !this.microsoftIdentityGateway.isSessionAllowed(session)) {
        return { status: "invalid" };
      }

      const idleExpiresAt = new Date(Math.min(
        input.now.getTime() + input.idleLifetimeMs,
        session.absoluteExpiresAt.getTime(),
      ));
      input.replacement.expiresAt = idleExpiresAt;
      input.replacement.parentTokenId = token.id;
      await trx("auth_refresh_tokens").insert(input.replacement);
      const consumed = await trx("auth_refresh_tokens")
        .where({ id: token.id })
        .whereNull("consumedAt")
        .update({ consumedAt: input.now, replacementTokenId: input.replacement.id, updatedAt: input.now });
      if (consumed !== 1) {
        await this.revokeFamily(trx, session.id, "refresh_token_reuse", input.now);
        return { status: "replayed", sessionId: session.id, userId: session.userId };
      }

      await trx("auth_sessions").where({ id: session.id }).update({
        idleExpiresAt,
        lastRefreshedAt: input.now,
        lastUsedAt: input.now,
        updatedAt: input.now,
      });
      return {
        status: "rotated",
        session: { ...session, idleExpiresAt, lastRefreshedAt: input.now, lastUsedAt: input.now, updatedAt: input.now },
      };
    });
  }

  async findActive(sessionId: string, userId: string, authSessionVersion: number, now: Date): Promise<AuthorizationSession | null> {
    const row = await this.knex("auth_sessions")
      .where({ id: sessionId, userId, authSessionVersion })
      .whereNull("revokedAt")
      .andWhere("idleExpiresAt", ">", now)
      .andWhere("absoluteExpiresAt", ">", now)
      .first() as SessionRow | undefined;
    return row ? this.fromSessionRow(row) : null;
  }

  async findById(sessionId: string): Promise<AuthorizationSession | null> {
    const row = await this.knex("auth_sessions").where({ id: sessionId }).first() as SessionRow | undefined;
    return row ? this.fromSessionRow(row) : null;
  }

  async listForUser(userId: string, now: Date): Promise<AuthorizationSession[]> {
    const rows = await this.knex("auth_sessions")
      .where({ userId })
      .whereNull("revokedAt")
      .andWhere("idleExpiresAt", ">", now)
      .andWhere("absoluteExpiresAt", ">", now)
      .orderBy("lastUsedAt", "desc") as SessionRow[];
    return rows.map(row => this.fromSessionRow(row));
  }

  async revokeSession(sessionId: string, userId: string, reason: string, now: Date): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const changed = await trx("auth_sessions").where({ id: sessionId, userId })
        .where(q => q.whereNull("revokedAt").orWhere("revocationReason", "browser_session_replaced"))
        .update({ revokedAt: now, revocationReason: reason, updatedAt: now });
      if (changed) await trx("auth_refresh_tokens").where({ sessionId }).whereNull("revokedAt").update({ revokedAt: now, updatedAt: now });
      return changed === 1;
    });
  }

  async revokeOtherSessions(userId: string, currentSessionId: string, reason: string, now: Date): Promise<number> {
    return this.revokeMatching(userId, reason, now, query => query.whereNot("id", currentSessionId));
  }

  async revokeAllForUser(userId: string, reason: string, now: Date): Promise<number> {
    return this.revokeMatching(userId, reason, now, query => query);
  }

  async revokeAllForUserAndIncrementVersion(userId: string, reason: string, now: Date): Promise<number> {
    return this.knex.transaction(async trx => {
      const userUpdated = await trx('users').where({ id: userId, status: 'active' }).update({
        authSessionVersion: trx.raw('COALESCE("authSessionVersion", 0) + 1'), updatedAt: now,
      });
      if (userUpdated !== 1) return 0;
      const ids = (await trx('auth_sessions').select('id').where({ userId }).whereNull('revokedAt'))
        .map((row: { id: string }) => row.id);
      if (ids.length > 0) {
        await trx('auth_refresh_tokens').whereIn('sessionId', ids).whereNull('revokedAt').update({ revokedAt: now, updatedAt: now });
        await trx('auth_sessions').whereIn('id', ids).update({ revokedAt: now, revocationReason: reason, updatedAt: now });
      }
      return ids.length;
    });
  }

  async revokeByRefreshSelector(selector: string, secretHash: string, reason: string, now: Date): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const token = await trx("auth_refresh_tokens").where({ selector }).forUpdate().first();
      if (!token || !this.hashesMatch(token.secretHash, secretHash)) return false;
      await this.revokeFamily(trx, token.sessionId, reason, now);
      return true;
    });
  }

  async retainOnlySessionInTransaction(
    userId: string,
    sessionId: string | null,
    reason: string,
    now: Date,
    transaction: DatabaseTransactionContext,
  ): Promise<{ retained: boolean; revokedSessionIds: string[] }> {
    const trx = getKnexTransaction(transaction);
    const origins = await trx('auth_sessions')
      .select('id', 'revokedAt', 'idleExpiresAt', 'absoluteExpiresAt')
      .where({ userId })
      .where(q => q.whereNull('revokedAt').orWhere('revocationReason', 'browser_session_replaced'))
      .forUpdate() as SessionRow[];
    // Expired or replaced sessions cannot be retained, but may still be the
    // revocation lineage of a remembered installation.
    const retained = Boolean(sessionId && origins.some(row => row.id === sessionId && !row.revokedAt &&
      new Date(row.idleExpiresAt) > now && new Date(row.absoluteExpiresAt) > now));
    const revokedSessionIds = origins
      .filter(row => !retained || row.id !== sessionId)
      .map(row => row.id);
    if (revokedSessionIds.length > 0) {
      await trx('auth_sessions').whereIn('id', revokedSessionIds).update({
        revokedAt: now,
        revocationReason: reason,
        updatedAt: now,
      });
      await trx('auth_refresh_tokens').whereIn('sessionId', revokedSessionIds).whereNull('revokedAt').update({
        revokedAt: now,
        updatedAt: now,
      });
    }
    return { retained, revokedSessionIds };
  }

  private async revokeMatching(
    userId: string,
    reason: string,
    now: Date,
    refine: (query: Knex.QueryBuilder) => Knex.QueryBuilder,
  ): Promise<number> {
    return this.knex.transaction(async trx => {
      // Include replaced browser sessions so sign-out also ends their linked devices.
      const query = refine(trx("auth_sessions").where({ userId })
        .where(q => q.whereNull("revokedAt").orWhere("revocationReason", "browser_session_replaced")));
      const rows = await query.clone().select("id");
      if (rows.length === 0) return 0;
      const ids = rows.map((row: { id: string }) => row.id);
      await trx("auth_sessions").whereIn("id", ids).update({ revokedAt: now, revocationReason: reason, updatedAt: now });
      await trx("auth_refresh_tokens").whereIn("sessionId", ids).whereNull("revokedAt").update({ revokedAt: now, updatedAt: now });
      return ids.length;
    });
  }

  private async revokeFamily(trx: Knex.Transaction, sessionId: string, reason: string, now: Date): Promise<void> {
    await trx("auth_sessions").where({ id: sessionId })
      .where(q => q.whereNull("revokedAt").orWhere("revocationReason", "browser_session_replaced"))
      .update({ revokedAt: now, revocationReason: reason, updatedAt: now });
    await trx("auth_refresh_tokens").where({ sessionId }).whereNull("revokedAt").update({ revokedAt: now, updatedAt: now });
  }

  private hashesMatch(stored: string, supplied: string): boolean {
    const left = Buffer.from(stored, "hex");
    const right = Buffer.from(supplied, "hex");
    return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
  }

  private toSessionRow(session: AuthorizationSession) {
    return {
      id: session.id,
      userId: session.userId,
      clientId: session.clientId,
      scope: session.scopes.join(" "),
      assuranceLevel: session.assuranceLevel,
      authenticationMethods: JSON.stringify(session.authenticationMethods),
      authenticationProvider: session.authenticationProvider ?? null,
      authenticationAccountType: session.authenticationAccountType ?? null,
      authenticationTenantId: session.authenticationTenantId ?? null,
      authenticatedAt: session.authenticatedAt,
      authSessionVersion: session.authSessionVersion,
      idleExpiresAt: session.idleExpiresAt,
      absoluteExpiresAt: session.absoluteExpiresAt,
      lastRefreshedAt: session.lastRefreshedAt,
      lastUsedAt: session.lastUsedAt,
      revokedAt: session.revokedAt ?? null,
      revocationReason: session.revocationReason ?? null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    };
  }

  private fromSessionRow(row: SessionRow): AuthorizationSession {
    const authenticationProvider = this.optionalEnum(
      row.authenticationProvider,
      'authenticationProvider',
      AUTHENTICATION_PROVIDERS,
    );
    const authenticationAccountType = this.optionalEnum(
      row.authenticationAccountType,
      'authenticationAccountType',
      ['organization', 'personal'] as const,
    );
    const authenticationTenantId = this.optionalString(
      row.authenticationTenantId,
      'authenticationTenantId',
    );
    const session: AuthorizationSession = {
      ...row,
      scopes: row.scope.split(/\s+/).filter(Boolean),
      authenticationMethods: this.parseMethods(row.authenticationMethods),
      authenticationProvider,
      authenticationAccountType,
      authenticationTenantId,
      authenticatedAt: new Date(row.authenticatedAt),
      idleExpiresAt: new Date(row.idleExpiresAt),
      absoluteExpiresAt: new Date(row.absoluteExpiresAt),
      lastRefreshedAt: new Date(row.lastRefreshedAt),
      lastUsedAt: new Date(row.lastUsedAt),
      revokedAt: row.revokedAt ? new Date(row.revokedAt) : undefined,
      revocationReason: row.revocationReason ?? undefined,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
    if (!hasValidAuthenticationProvenance(session)) {
      throw new Error('Malformed authorization session record: authentication provenance is invalid');
    }
    return session;
  }

  private optionalString(value: unknown, field: string): string | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string' || !value) {
      throw new Error(`Malformed authorization session record: ${field} is invalid`);
    }
    return value;
  }

  private optionalEnum<T extends string>(
    value: unknown,
    field: string,
    allowedValues: readonly T[],
  ): T | undefined {
    const parsed = this.optionalString(value, field);
    if (parsed === undefined) return undefined;
    if (!allowedValues.includes(parsed as T)) {
      throw new Error(`Malformed authorization session record: ${field} is invalid`);
    }
    return parsed as T;
  }

  private parseMethods(value: string): AssuranceMethod[] {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter((item): item is AssuranceMethod => typeof item === "string") : [];
    } catch {
      return [];
    }
  }
}
