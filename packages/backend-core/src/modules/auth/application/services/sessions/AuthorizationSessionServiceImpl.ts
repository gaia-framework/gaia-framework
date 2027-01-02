import crypto from "node:crypto";
import { inject, injectable } from "inversify";
import { v4 as uuidv4 } from "uuid";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import type { SecurityEventService } from "../../../../../core/domain/ports/services/security/SecurityEventService.js";
import type { ConfigService } from "@gaia-framework/config";
import type { TokenService } from "../../../../../shared/interfaces/TokenService.js";
import { SharedTypes } from "../../../../../shared/di/types.js";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import UserTypes from "../../../../user/infrastructure/di/types.js";
import type { UserService } from "../../../../user/domain/services/UserService.js";
import AuthTypes from "../../../infrastructure/di/types.js";
import {
  hasValidAuthenticationProvenance,
  type AuthorizationSession,
  type AuthorizationSessionSummary,
  type AuthorizationTokenResponse,
} from "../../../domain/models/AuthorizationSession.js";
import type { AuthorizationSessionRepository, StoredRefreshTokenInput } from "../../../domain/ports/repositories/AuthorizationSessionRepository.js";
import type { AuthorizationSessionService, CreateAuthorizationSessionInput } from "./AuthorizationSessionService.js";
import type { AuthorizationSessionStatusPort } from "./AuthorizationSessionStatusPort.js";

const REFRESH_TOKEN_PATTERN = /^grt_([A-Za-z0-9_-]{20,32})\.([A-Za-z0-9_-]{40,64})$/;
const CLIENT_LABELS: Readonly<Record<string, string>> = Object.freeze({
  "gaia-web": "GAIA Web",
  "gaia-admin-web": "GAIA Admin",
  "gaia-android": "GAIA for Android",
  "gaia-ios": "GAIA for iOS",
  "gaia-winui": "GAIA for Windows",
  "gaia-cli": "GAIA CLI",
  "gaia-admin-cli": "GAIA Admin CLI",
});

@injectable()
export class AuthorizationSessionServiceImpl implements AuthorizationSessionService {
  constructor(
    @inject(AuthTypes.AuthorizationSessionRepository) private readonly sessions: AuthorizationSessionRepository,
    @inject(SharedTypes.TokenService) private readonly tokens: TokenService,
    @inject(UserTypes.UserService) private readonly users: UserService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(CoreTypes.SecurityEventService) private readonly securityEvents: SecurityEventService,
    @inject(AuthTypes.AuthorizationSessionStatusPort) private readonly sessionStatus: AuthorizationSessionStatusPort,
  ) {}

  async create(input: CreateAuthorizationSessionInput): Promise<AuthorizationTokenResponse> {
    this.validateAuthenticationProvenance(input);
    const user = await this.users.findByUserId(input.userId);
    if (user?.status !== "active" || user.type !== "user") {
      throw new AppError(401, "The account is not available.", { code: "invalid_grant" });
    }
    const now = new Date();
    const idleExpiresAt = new Date(now.getTime() + this.idleLifetimeMs);
    const absoluteExpiresAt = new Date(now.getTime() + this.absoluteLifetimeMs);
    const session: AuthorizationSession = {
      id: uuidv4(),
      userId: user.id,
      clientId: input.clientId,
      scopes: this.normalizeScopes(input.scopes),
      assuranceLevel: input.assuranceLevel,
      authenticationMethods: [...new Set(input.authenticationMethods)],
      authenticationProvider: input.authenticationProvider,
      authenticationAccountType: input.authenticationAccountType,
      authenticationTenantId: input.authenticationTenantId,
      authenticatedAt: input.authenticatedAt,
      authSessionVersion: Number(user.authSessionVersion ?? 0),
      idleExpiresAt,
      absoluteExpiresAt,
      lastRefreshedAt: now,
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    const refresh = this.createRefreshToken(session.id, 0, idleExpiresAt, now);
    await this.sessions.create(session, refresh.record);
    await this.record("authorization_session_created", user.id, input, { clientId: input.clientId });
    return this.issueResponse(session, refresh.raw);
  }

  async rotate(refreshToken: string, clientId: string, context: { ip?: string; userAgent?: string } = {}): Promise<AuthorizationTokenResponse> {
    const parsed = this.parseRefreshToken(refreshToken);
    if (!parsed) throw this.invalidGrant();
    const currentSession = await this.findSessionForSelector(parsed.selector);
    const nextGeneration = currentSession?.generation !== undefined ? currentSession.generation + 1 : 0;
    const replacement = this.createRefreshToken(currentSession?.sessionId ?? uuidv4(), nextGeneration, new Date(), new Date());
    const result = await this.sessions.rotate({
      selector: parsed.selector,
      secretHash: this.hashSecret(parsed.secret),
      expectedClientId: clientId,
      replacement: replacement.record,
      idleLifetimeMs: this.idleLifetimeMs,
      now: new Date(),
    });
    if (result.status === "replayed") {
      await this.sessionStatus.markRevoked([result.sessionId]);
      await this.record("refresh_token_reuse_detected", result.userId, context, { clientId, sessionId: result.sessionId }, "critical", "blocked");
      throw this.invalidGrant();
    }
    if (result.status !== "rotated") throw this.invalidGrant();
    await this.record("authorization_session_refreshed", result.session.userId, context, { clientId, sessionId: result.session.id });
    return this.issueResponse(result.session, replacement.raw);
  }

  async revokeByRefreshToken(refreshToken: string, reason: string, context: { ip?: string; userAgent?: string } = {}): Promise<void> {
    const parsed = this.parseRefreshToken(refreshToken);
    if (!parsed) return;
    const metadata = await this.findSessionForSelector(parsed.selector);
    const revoked = await this.sessions.revokeByRefreshSelector(parsed.selector, this.hashSecret(parsed.secret), reason, new Date());
    if (revoked && metadata) await this.sessionStatus.markRevoked([metadata.sessionId]);
    await this.record("authorization_session_revoked", null, context, { reason });
  }

  async validateActive(sessionId: string, userId: string, authSessionVersion: number): Promise<boolean> {
    return this.sessionStatus.isActive(sessionId, userId, authSessionVersion);
  }

  async getDeviceOrigin(userId: string, sessionId: string, authSessionVersion: number): Promise<AuthorizationSessionSummary | null> {
    const session = await this.sessions.findById(sessionId);
    if (!session || session.userId !== userId || session.authSessionVersion !== authSessionVersion) return null;
    // Idle and absolute expiry only end interactive access. Cookie replacement
    // retires a browser token family without withdrawing separately approved access.
    if (session.revokedAt && session.revocationReason !== 'browser_session_replaced') return null;
    return this.toSummary(session, false);
  }

  async getCurrent(userId: string, sessionId: string, authSessionVersion: number): Promise<AuthorizationSessionSummary | null> {
    const session = await this.sessions.findActive(sessionId, userId, authSessionVersion, new Date());
    return session ? this.toSummary(session, true) : null;
  }

  async list(userId: string, currentSessionId?: string): Promise<AuthorizationSessionSummary[]> {
    return (await this.sessions.listForUser(userId, new Date())).map(session => this.toSummary(session, session.id === currentSessionId));
  }

  async revoke(userId: string, sessionId: string, reason: string): Promise<boolean> {
    const revoked = await this.sessions.revokeSession(sessionId, userId, reason, new Date());
    if (revoked) await this.sessionStatus.markRevoked([sessionId]);
    if (revoked) await this.record('authorization_session_revoked', userId, {}, { reason, sessionId });
    return revoked;
  }

  async revokeOthers(userId: string, currentSessionId: string, reason: string): Promise<number> {
    const sessionIds = (await this.sessions.listForUser(userId, new Date()))
      .map(session => session.id)
      .filter(sessionId => sessionId !== currentSessionId);
    const revoked = await this.sessions.revokeOtherSessions(userId, currentSessionId, reason, new Date());
    if (revoked > 0) await this.sessionStatus.markRevoked(sessionIds);
    await this.record('authorization_sessions_revoked', userId, {}, { reason, mode: 'others', revoked });
    return revoked;
  }

  async revokeAll(userId: string, reason: string): Promise<number> {
    const sessionIds = (await this.sessions.listForUser(userId, new Date())).map(session => session.id);
    const revoked = await this.sessions.revokeAllForUserAndIncrementVersion(userId, reason, new Date());
    if (revoked > 0) await this.sessionStatus.markRevoked(sessionIds);
    await this.record('authorization_sessions_revoked', userId, {}, { reason, mode: 'all', revoked }, 'warning');
    return revoked;
  }

  async revokeAllSessionsForUser(userId: string, reason: string): Promise<number> {
    const sessionIds = (await this.sessions.listForUser(userId, new Date())).map(session => session.id);
    const revoked = await this.sessions.revokeAllForUser(userId, reason, new Date());
    if (revoked > 0) await this.sessionStatus.markRevoked(sessionIds);
    await this.record('authorization_sessions_revoked', userId, {}, { reason, mode: 'all_without_version_change', revoked }, 'warning');
    return revoked;
  }

  private issueResponse(session: AuthorizationSession, refreshToken: string): AuthorizationTokenResponse {
    const access = this.tokens.generateBearerToken({
      sub: session.userId,
      sid: session.id,
      azp: session.clientId,
      scope: session.scopes.join(" "),
      auth_time: Math.floor(session.authenticatedAt.getTime() / 1000),
      amr: session.authenticationMethods,
      acr: session.assuranceLevel,
      gaiaAssuranceLevel: session.assuranceLevel,
      gaiaSessionVersion: session.authSessionVersion,
      token_use: "access",
    });
    return {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: this.accessLifetimeSeconds,
      refresh_token: refreshToken,
      scope: session.scopes.join(" "),
      session: this.toSummary(session, true),
    };
  }

  private createRefreshToken(sessionId: string, generation: number, expiresAt: Date, now: Date): { raw: string; record: StoredRefreshTokenInput } {
    const selector = crypto.randomBytes(16).toString("base64url");
    const secret = crypto.randomBytes(32).toString("base64url");
    const effectiveExpiry = expiresAt > now ? expiresAt : new Date(now.getTime() + this.idleLifetimeMs);
    return {
      raw: `grt_${selector}.${secret}`,
      record: {
        id: uuidv4(),
        sessionId,
        selector,
        secretHash: this.hashSecret(secret),
        generation,
        expiresAt: effectiveExpiry,
        createdAt: now,
        updatedAt: now,
      },
    };
  }

  private async findSessionForSelector(selector: string): Promise<{ sessionId: string; generation: number } | null> {
    return this.sessions.findRefreshTokenMetadata(selector);
  }

  private parseRefreshToken(value: string): { selector: string; secret: string } | null {
    const match = REFRESH_TOKEN_PATTERN.exec(value);
    return match ? { selector: match[1], secret: match[2] } : null;
  }

  private hashSecret(secret: string): string {
    return crypto.createHmac("sha256", this.config.getString("auth.refreshTokens.hmacKey")).update(secret).digest("hex");
  }

  private normalizeScopes(scopes: string[]): string[] {
    return [...new Set(scopes.map(scope => scope.trim()).filter(Boolean))]
      .sort((left, right) => left.localeCompare(right));
  }

  private validateAuthenticationProvenance(input: CreateAuthorizationSessionInput): void {
    if (hasValidAuthenticationProvenance(input)) return;
    throw new AppError(500, 'Authentication session provenance is invalid.', {
      code: 'invalid_authentication_provenance',
    });
  }

  private toSummary(session: AuthorizationSession, current: boolean): AuthorizationSessionSummary {
    return {
      id: session.id,
      clientId: session.clientId,
      clientLabel: CLIENT_LABELS[session.clientId] ?? "GAIA client",
      scopes: [...session.scopes],
      assuranceLevel: session.assuranceLevel,
      authenticationProvider: session.authenticationProvider,
      authenticationAccountType: session.authenticationAccountType,
      authenticationTenantId: session.authenticationTenantId,
      createdAt: session.createdAt.toISOString(),
      lastUsedAt: session.lastUsedAt.toISOString(),
      expiresAt: session.absoluteExpiresAt.toISOString(),
      current,
    };
  }

  private get accessLifetimeSeconds(): number {
    return this.config.getOptionalNumber("auth.accessTokens.lifetimeSeconds") ?? 900;
  }

  private get idleLifetimeMs(): number {
    return (this.config.getOptionalNumber("auth.refreshTokens.idleLifetimeDays") ?? 30) * 24 * 60 * 60 * 1000;
  }

  private get absoluteLifetimeMs(): number {
    return (this.config.getOptionalNumber("auth.refreshTokens.absoluteLifetimeDays") ?? 90) * 24 * 60 * 60 * 1000;
  }

  private invalidGrant(): AppError {
    return new AppError(400, "The refresh grant is invalid or no longer active.", { code: "invalid_grant" });
  }

  private async record(
    eventType: string,
    userId: string | null,
    context: { ip?: string; userAgent?: string },
    metadata: Record<string, unknown>,
    severity: "info" | "warning" | "critical" = "info",
    outcome: "success" | "failure" | "blocked" | "alerted" = "success",
  ): Promise<void> {
    await this.securityEvents.record({
      userId,
      eventType,
      severity,
      outcome,
      ip: context.ip ?? null,
      userAgent: context.userAgent ?? null,
      metadata,
    });
  }
}
