import { inject, injectable } from 'inversify';
import { OAuth2Client } from 'google-auth-library';
import type { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { AppError } from '../../../../shared/types/errorTypes.js';
import type { GoogleIdentityGateway, VerifiedGoogleIdentity } from '../../application/ports/GoogleIdentityGateway.js';

@injectable()
export class GoogleIdentityGatewayImpl implements GoogleIdentityGateway {
  private readonly client: OAuth2Client;

  constructor(@inject(CoreTypes.ConfigService) private readonly configService: ConfigService) {
    this.client = new OAuth2Client();
  }

  async verifyCredential(credential: string, expectedNonce?: string): Promise<VerifiedGoogleIdentity> {
    try {
      const clientId = this.configService.getString('auth.providers.google.clientId');
      const ticket = await this.client.verifyIdToken({
        idToken: credential,
        audience: clientId,
      });
      const payload = ticket.getPayload();
      if (!payload
        || (payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com')
        || payload.aud !== clientId
        || !payload.sub
        || payload.sub.length > 255
        || !payload.email
        || payload.email.length > 320
        || payload.email_verified !== true) {
        throw new Error('required claims are missing');
      }
      if (expectedNonce && payload.nonce !== expectedNonce) {
        throw new Error('nonce does not match');
      }
      const issuedAt = payload.iat ?? 0;
      if (!expectedNonce && (issuedAt <= 0 || Math.abs(Date.now() / 1000 - issuedAt) > 5 * 60)) {
        throw new Error('native credential is not fresh');
      }

      const allowedHostedDomains = this.configService.getStringArray('auth.providers.google.allowedHostedDomains')
        .map(value => value.trim().toLowerCase())
        .filter(Boolean);
      const hostedDomain = payload.hd?.trim().toLowerCase();
      if (allowedHostedDomains.length > 0 && (!hostedDomain || !allowedHostedDomains.includes(hostedDomain))) {
        throw new AppError(403, 'This Google account is not allowed for this GAIA deployment.', {
          code: 'google_hosted_domain_not_allowed',
        });
      }

      const email = payload.email.trim().toLowerCase();
      const name = payload.name?.trim();
      if (!email || (name && name.length > 200)) {
        throw new Error('identity claims exceed allowed bounds');
      }
      return {
        subject: payload.sub,
        email,
        name: name || undefined,
        hostedDomain,
        recoveryEmailAuthoritative: Boolean(hostedDomain)
          || email.endsWith('@gmail.com')
          || email.endsWith('@googlemail.com'),
      };
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(401, 'Google authentication failed.', { code: 'google_authentication_failed' });
    }
  }
}
