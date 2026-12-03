import crypto from 'node:crypto';
import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import CoreTypes from '../../di/types.js';
import { TurnstileChallengeDetails, TurnstileVerificationOptions, TurnstileVerificationResult, TurnstileVerificationService } from '../../../domain/ports/services/security/TurnstileVerificationService.js';

@injectable()
export class TurnstileVerificationServiceImpl implements TurnstileVerificationService {
  private static readonly SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  isEnabled(): boolean {
    return this.configService.getOptionalBoolean('auth.turnstile.enabled') ?? false;
  }

  buildChallenge(action: string): TurnstileChallengeDetails | null {
    if (!this.isEnabled()) {
      return null;
    }

    return {
      provider: 'turnstile',
      siteKey: this.configService.getString('auth.turnstile.siteKey'),
      action,
    };
  }

  async verifyToken(token: string, options: TurnstileVerificationOptions = {}): Promise<TurnstileVerificationResult> {
    if (!this.isEnabled()) {
      return { success: false, errorCodes: ['turnstile-disabled'] };
    }

    if (!token || typeof token !== 'string' || token.length > 2048) {
      return { success: false, errorCodes: ['invalid-input-response'] };
    }

    const secretKey = this.configService.getString('auth.turnstile.secretKey');
    const timeoutMs = this.configService.getOptionalNumber('auth.turnstile.timeoutMs') ?? 5000;
    const expectedHostname = options.expectedHostname ?? this.configService.getOptionalString('auth.turnstile.expectedHostname');
    const includeRemoteIp = this.configService.getOptionalBoolean('auth.turnstile.verifyRemoteIp') ?? true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const body = new URLSearchParams();
      body.set('secret', secretKey);
      body.set('response', token);
      body.set('idempotency_key', crypto.randomUUID());

      if (includeRemoteIp && options.remoteIp && options.remoteIp !== 'unknown') {
        body.set('remoteip', options.remoteIp);
      }

      const response = await fetch(TurnstileVerificationServiceImpl.SITEVERIFY_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
        signal: controller.signal,
      });

      if (!response.ok) {
        return { success: false, errorCodes: ['internal-error'] };
      }

      const result = await response.json() as {
        success?: boolean;
        action?: string;
        hostname?: string;
        challenge_ts?: string;
        'error-codes'?: string[];
      };

      if (!result.success) {
        return {
          success: false,
          errorCodes: result['error-codes'] ?? ['invalid-input-response'],
          action: result.action,
          hostname: result.hostname,
          challengeTs: result.challenge_ts,
        };
      }

      if (options.expectedAction && result.action !== options.expectedAction) {
        return {
          success: false,
          errorCodes: ['action-mismatch'],
          action: result.action,
          hostname: result.hostname,
          challengeTs: result.challenge_ts,
        };
      }

      if (expectedHostname && result.hostname !== expectedHostname) {
        return {
          success: false,
          errorCodes: ['hostname-mismatch'],
          action: result.action,
          hostname: result.hostname,
          challengeTs: result.challenge_ts,
        };
      }

      return {
        success: true,
        errorCodes: [],
        action: result.action,
        hostname: result.hostname,
        challengeTs: result.challenge_ts,
      };
    } catch {
      return { success: false, errorCodes: ['internal-error'] };
    } finally {
      clearTimeout(timeoutId);
    }
  }
}