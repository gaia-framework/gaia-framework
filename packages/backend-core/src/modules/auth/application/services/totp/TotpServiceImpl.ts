import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../../core/infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { TotpEnrollmentDetails, TotpService } from './TotpService.js';

const BACKUP_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

@injectable()
export class TotpServiceImpl implements TotpService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  generateEnrollment(accountName: string): TotpEnrollmentDetails {
    const secret = new OTPAuth.Secret({ size: 20 }).base32;
    const totp = new OTPAuth.TOTP({
      issuer: this.getIssuer(),
      label: accountName,
      algorithm: this.getAlgorithm(),
      digits: this.getDigits(),
      period: this.getPeriodSeconds(),
      secret,
    });

    return {
      secret,
      issuer: this.getIssuer(),
      accountName,
      otpauthUri: totp.toString(),
      algorithm: this.getAlgorithm(),
      digits: this.getDigits(),
      periodSeconds: this.getPeriodSeconds(),
    };
  }

  verifyCode(secret: string, code: string): boolean {
    const totp = new OTPAuth.TOTP({
      issuer: this.getIssuer(),
      algorithm: this.getAlgorithm(),
      digits: this.getDigits(),
      period: this.getPeriodSeconds(),
      secret,
    });

    return totp.validate({ token: this.normalizeCode(code), window: 1 }) !== null;
  }

  encryptSecret(secret: string): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.getEncryptionKey(), iv);
    const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
  }

  decryptSecret(secretEncrypted: string): string {
    const [ivB64, tagB64, payloadB64] = secretEncrypted.split('.');
    if (!ivB64 || !tagB64 || !payloadB64) {
      throw new Error('Invalid TOTP secret payload');
    }

    const decipher = crypto.createDecipheriv('aes-256-gcm', this.getEncryptionKey(), Buffer.from(ivB64, 'base64'), { authTagLength: 16 });
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([decipher.update(Buffer.from(payloadB64, 'base64')), decipher.final()]);
    return decrypted.toString('utf8');
  }

  generateBackupCodes(count: number): string[] {
    return Array.from({ length: count }, () => {
      const chars = Array.from({ length: 8 }, () => BACKUP_CODE_ALPHABET[crypto.randomInt(0, BACKUP_CODE_ALPHABET.length)]);
      return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
    });
  }

  hashBackupCode(code: string): Promise<string> {
    return bcrypt.hash(this.normalizeCode(code), 10);
  }

  verifyBackupCode(code: string, hash: string): Promise<boolean> {
    return bcrypt.compare(this.normalizeCode(code), hash);
  }

  normalizeCode(code: string): string {
    return code.replace(/\s+/g, '').replace(/-/g, '').toUpperCase();
  }

  private getIssuer(): string {
    return this.configService.getOptionalString('auth.totp.issuer') ?? 'GAIA';
  }

  private getAlgorithm(): 'SHA1' | 'SHA256' | 'SHA512' {
    return this.configService.getOptional<'SHA1' | 'SHA256' | 'SHA512'>('auth.totp.algorithm') ?? 'SHA1';
  }

  private getDigits(): number {
    return this.configService.getOptionalNumber('auth.totp.digits') ?? 6;
  }

  private getPeriodSeconds(): number {
    return this.configService.getOptionalNumber('auth.totp.periodSeconds') ?? 30;
  }

  private getEncryptionKey(): Buffer {
    const configured = this.configService.getOptionalString('auth.totp.secretEncryptionKey');
    if (!configured) {
      throw new Error('TOTP secret encryption key is not configured');
    }

    return crypto.createHash('sha256').update(configured, 'utf8').digest();
  }
}
