import crypto from "node:crypto";
import { inject, injectable } from "inversify";
import type { Request, Response } from "express";
import CoreTypes from "../../../../../../core/infrastructure/di/types.js";
import type { ConfigService } from "@gaia-framework/config";
import AuthTypes from "../../../di/types.js";
import type { AuthorizationSessionService } from "../../../../application/services/sessions/AuthorizationSessionService.js";

@injectable()
export class BrowserSessionCookieService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
    @inject(AuthTypes.AuthorizationSessionService) private readonly sessions: AuthorizationSessionService,
  ) {}

  set(res: Response, accessToken: string, refreshToken: string): void {
    const options = this.options();
    res.cookie(this.accessName(), accessToken, { ...options, maxAge: this.accessLifetimeMs });
    res.cookie(this.refreshName(), refreshToken, { ...options, maxAge: this.refreshAbsoluteLifetimeMs });
  }

  async replace(req: Request, res: Response, accessToken: string, refreshToken: string): Promise<void> {
    const previousRefreshToken = this.refresh(req);
    if (previousRefreshToken && previousRefreshToken !== refreshToken) {
      try {
        await this.sessions.revokeByRefreshToken(previousRefreshToken, 'browser_session_replaced');
      } catch (error) {
        await this.sessions.revokeByRefreshToken(refreshToken, 'browser_session_replacement_failed').catch(() => undefined);
        throw error;
      }
    }
    this.set(res, accessToken, refreshToken);
  }

  clear(res: Response): void {
    const options = this.options();
    res.clearCookie(this.accessName(), options);
    res.clearCookie(this.refreshName(), options);
  }

  access(req: Request): string | undefined {
    return req.cookies?.[this.accessName()];
  }

  refresh(req: Request): string | undefined {
    return req.cookies?.[this.refreshName()];
  }

  createCsrfToken(sessionId: string, expiresAt?: Date): string {
    const effectiveExpiry = expiresAt ?? new Date(Date.now() + this.accessLifetimeMs);
    const payload = Buffer.from(JSON.stringify({ sid: sessionId, exp: Math.floor(effectiveExpiry.getTime() / 1000) })).toString('base64url');
    const signature = this.sign(payload);
    return `${payload}.${signature}`;
  }

  validateCsrfToken(token: string, sessionId: string): boolean {
    const [payload, signature] = token.split('.');
    if (!payload || !signature || !this.safeEqual(signature, this.sign(payload))) return false;
    try {
      const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { sid?: string; exp?: number };
      return decoded.sid === sessionId && typeof decoded.exp === 'number' && decoded.exp > Math.floor(Date.now() / 1000);
    } catch {
      return false;
    }
  }

  private options() {
    const production = this.config.getString('nodeEnv') === 'production';
    return { httpOnly: true, secure: production, sameSite: 'lax' as const, path: '/' };
  }

  private get accessLifetimeMs(): number {
    return (this.config.getOptionalNumber('auth.accessTokens.lifetimeSeconds') ?? 900) * 1000;
  }

  private get refreshAbsoluteLifetimeMs(): number {
    return (this.config.getOptionalNumber('auth.refreshTokens.absoluteLifetimeDays') ?? 90) * 24 * 60 * 60 * 1000;
  }

  private accessName(): string { return this.config.getString('nodeEnv') === 'production' ? '__Host-gaia_access' : 'gaia_access'; }
  private refreshName(): string { return this.config.getString('nodeEnv') === 'production' ? '__Host-gaia_refresh' : 'gaia_refresh'; }
  private sign(value: string): string { return crypto.createHmac('sha256', this.config.getString('auth.csrfHmacKey')).update(value).digest('base64url'); }
  private safeEqual(left: string, right: string): boolean {
    const a = Buffer.from(left); const b = Buffer.from(right);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
}
