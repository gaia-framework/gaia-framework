import crypto from "node:crypto";
import { inject, injectable } from "inversify";
import { createRemoteJWKSet, jwtVerify, JWTPayload } from "jose";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { TelegramAuthService, TelegramIdentity } from "./TelegramAuthService.js";

type TelegramTokenResponse = {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  id_token?: string;
  error?: string;
  error_description?: string;
};

type TelegramIdTokenClaims = JWTPayload & {
  id?: string | number;
  name?: string;
  preferred_username?: string;
  picture?: string;
  phone_number?: string;
};

const TELEGRAM_JWKS = createRemoteJWKSet(new URL('https://oauth.telegram.org/.well-known/jwks.json'));

@injectable()
export class TelegramAuthServiceImpl implements TelegramAuthService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  generateLinkAuthorizationUrl(linkToken: string, redirectUri?: string): string {
    const clientId = this.configService.getString('auth.providers.telegram.clientId');
    const callbackUrl = this.configService.getString('auth.providers.telegram.callbackUrl');
    const scopes = this.configService.getStringArray('auth.providers.telegram.scopes').join(' ');
    const nonce = crypto.randomUUID();
    const state = Buffer.from(JSON.stringify({ linkToken, redirectUri, nonce })).toString('base64url');

    const url = new URL('https://oauth.telegram.org/auth');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', callbackUrl);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scopes || 'openid profile');
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    return url.toString();
  }

  async exchangeCodeForIdentity(code: string, expectedNonce?: string): Promise<TelegramIdentity> {
    const callbackUrl = this.configService.getString('auth.providers.telegram.callbackUrl');
    const clientId = this.configService.getString('auth.providers.telegram.clientId');
    const clientSecret = this.configService.getString('auth.providers.telegram.clientSecret');

    const tokenResponse = await fetch('https://oauth.telegram.org/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: callbackUrl,
        client_id: clientId,
      }),
    });

    const tokenJson = await tokenResponse.json() as TelegramTokenResponse;
    if (!tokenResponse.ok || !tokenJson.id_token) {
      throw new Error(tokenJson.error_description || tokenJson.error || 'Failed to exchange Telegram authorization code');
    }

    const { payload } = await jwtVerify(tokenJson.id_token, TELEGRAM_JWKS, {
      issuer: 'https://oauth.telegram.org',
      audience: clientId,
    });

    const claims = payload as TelegramIdTokenClaims;
    if (expectedNonce && claims.nonce !== expectedNonce) {
      throw new Error('Invalid Telegram authorization response');
    }

    const telegramUserId = this.getIdentityId(claims);
    if (!telegramUserId) {
      throw new Error('Failed to fetch Telegram identity');
    }

    return {
      id: telegramUserId,
      username: this.getStringClaim(claims.preferred_username),
      name: this.getStringClaim(claims.name),
      picture: this.getStringClaim(claims.picture),
      phoneNumber: this.getStringClaim(claims.phone_number),
    };
  }

  private getIdentityId(payload: TelegramIdTokenClaims): string | undefined {
    const id = payload.id;
    if (typeof id === 'string' && id) {
      return id;
    }

    if (typeof id === 'number') {
      return String(id);
    }

    return this.getStringClaim(payload.sub);
  }

  private getStringClaim(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() ? value : undefined;
  }
}