import crypto from "node:crypto";
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { ConfigService } from "@gaia-framework/config";
import { SlackAuthService, SlackIdentity } from "./SlackAuthService.js";

type SlackTokenResponse = {
  ok?: boolean;
  access_token?: string;
  id_token?: string;
  error?: string;
};

type SlackUserInfoResponse = {
  ok?: boolean;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  [key: string]: unknown;
};

@injectable()
export class SlackAuthServiceImpl implements SlackAuthService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  generateLinkAuthorizationUrl(linkToken: string, redirectUri?: string): string {
    const clientId = this.configService.getString('auth.providers.slack.clientId');
    const callbackUrl = this.configService.getString('auth.providers.slack.callbackUrl');
    const scopes = this.configService.getStringArray('auth.providers.slack.scopes').join(' ');
    const nonce = crypto.randomUUID();
    const state = Buffer.from(JSON.stringify({ linkToken, redirectUri, nonce })).toString('base64url');

    const url = new URL('https://slack.com/openid/connect/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', callbackUrl);
    url.searchParams.set('scope', scopes || 'openid profile email');
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    return url.toString();
  }

  async exchangeCodeForIdentity(code: string, expectedNonce?: string): Promise<SlackIdentity> {
    const callbackUrl = this.configService.getString('auth.providers.slack.callbackUrl');
    const clientId = this.configService.getString('auth.providers.slack.clientId');
    const clientSecret = this.configService.getString('auth.providers.slack.clientSecret');

    const tokenResponse = await fetch('https://slack.com/api/openid.connect.token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: callbackUrl,
        client_id: clientId,
        client_secret: clientSecret,
      }),
    });

    const tokenJson = await tokenResponse.json() as SlackTokenResponse;
    if (!tokenResponse.ok || tokenJson.ok === false || !tokenJson.access_token) {
      throw new Error(tokenJson.error || 'Failed to exchange Slack authorization code');
    }

    if (expectedNonce) {
      const returnedNonce = this.getIdTokenNonce(tokenJson.id_token);
      if (!returnedNonce || returnedNonce !== expectedNonce) {
        throw new Error('Invalid Slack authorization response');
      }
    }

    const userInfoResponse = await fetch('https://slack.com/api/openid.connect.userInfo', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`,
      },
    });

    const userInfoJson = await userInfoResponse.json() as SlackUserInfoResponse;
    const slackUserId = this.getStringClaim(userInfoJson, 'https://slack.com/user_id') || userInfoJson.sub;

    if (!userInfoResponse.ok || userInfoJson.ok === false || !slackUserId) {
      throw new Error((userInfoJson as { error?: string }).error || 'Failed to fetch Slack identity');
    }

    return {
      id: slackUserId,
      teamId: this.getStringClaim(userInfoJson, 'https://slack.com/team_id'),
      name: userInfoJson.name,
      email: userInfoJson.email,
      emailVerified: userInfoJson.email_verified,
    };
  }

  private getIdTokenNonce(idToken?: string): string | undefined {
    if (!idToken) {
      return undefined;
    }

    const parts = idToken.split('.');
    if (parts.length < 2) {
      return undefined;
    }

    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { nonce?: string };
      return payload.nonce;
    } catch {
      return undefined;
    }
  }

  private getStringClaim(payload: Record<string, unknown>, claim: string): string | undefined {
    const value = payload[claim];
    return typeof value === 'string' ? value : undefined;
  }
}