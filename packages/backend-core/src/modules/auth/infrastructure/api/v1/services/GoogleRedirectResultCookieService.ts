import crypto from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Request, Response } from 'express';
import { z } from 'zod';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import type { ConfigService } from '@gaia-framework/config';
import type { TotpLoginChallengeResponse } from '../../../../application/services/auth/AuthAppService.js';

const RESULT_LIFETIME_MS = 5 * 60 * 1000;
const ENCRYPTION_CONTEXT = 'gaia-google-redirect-result:v1';

const TotpChallengeSchema = z.object({
  requiresTotp: z.literal(true),
  challengeToken: z.string().min(32).max(256),
  expiresAt: z.string().datetime(),
  primaryAuthMethod: z.enum(['password', 'federated']),
  backupCodesRemaining: z.number().int().nonnegative().optional(),
}).strict();

const GoogleRedirectResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('success') }).strict(),
  z.object({ kind: z.literal('totp'), challenge: TotpChallengeSchema }).strict(),
  z.object({
    kind: z.literal('error'),
    code: z.string().min(1).max(128),
    message: z.string().min(1).max(512),
  }).strict(),
]);

const EnvelopeSchema = z.object({
  version: z.literal(1),
  expiresAt: z.number().int().positive(),
  result: GoogleRedirectResultSchema,
}).strict();

export type GoogleRedirectResult =
  | { kind: 'success' }
  | { kind: 'totp'; challenge: TotpLoginChallengeResponse }
  | { kind: 'error'; code: string; message: string };

@injectable()
export class GoogleRedirectResultCookieService {
  constructor(@inject(CoreTypes.ConfigService) private readonly config: ConfigService) {}

  set(res: Response, result: GoogleRedirectResult): void {
    const envelope = JSON.stringify({ version: 1, expiresAt: Date.now() + RESULT_LIFETIME_MS, result });
    const initializationVector = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key(), initializationVector);
    cipher.setAAD(Buffer.from(ENCRYPTION_CONTEXT));
    const ciphertext = Buffer.concat([cipher.update(envelope, 'utf8'), cipher.final()]);
    const value = [initializationVector, ciphertext, cipher.getAuthTag()]
      .map(part => part.toString('base64url'))
      .join('.');
    res.cookie(this.name(), value, { ...this.options(), maxAge: RESULT_LIFETIME_MS });
  }

  consume(req: Request, res: Response): GoogleRedirectResult | undefined {
    const value = req.cookies?.[this.name()];
    this.clear(res);
    if (typeof value !== 'string' || value.length > 4096) return undefined;
    try {
      const [encodedIv, encodedCiphertext, encodedTag] = value.split('.');
      if (!encodedIv || !encodedCiphertext || !encodedTag) return undefined;
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key(), Buffer.from(encodedIv, 'base64url'), { authTagLength: 16 });
      decipher.setAAD(Buffer.from(ENCRYPTION_CONTEXT));
      decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8');
      const envelope = EnvelopeSchema.parse(JSON.parse(plaintext));
      return envelope.expiresAt > Date.now() ? envelope.result : undefined;
    } catch {
      return undefined;
    }
  }

  clear(res: Response): void {
    res.clearCookie(this.name(), this.options());
  }

  private key(): Buffer {
    return Buffer.from(crypto.hkdfSync(
      'sha256',
      Buffer.from(this.config.getString('auth.csrfHmacKey')),
      Buffer.alloc(0),
      Buffer.from(ENCRYPTION_CONTEXT),
      32,
    ));
  }

  private options() {
    const production = this.config.getString('nodeEnv') === 'production';
    return { httpOnly: true, secure: production, sameSite: 'lax' as const, path: '/' };
  }

  private name(): string {
    return this.config.getString('nodeEnv') === 'production'
      ? '__Host-gaia_google_redirect_result'
      : 'gaia_google_redirect_result';
  }
}
