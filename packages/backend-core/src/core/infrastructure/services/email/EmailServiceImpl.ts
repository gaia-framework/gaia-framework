import { apiPathPrefix, withoutTrailingSlashes } from '../../../../config/apiPathPrefix.js';
import nodemailer from 'nodemailer';
import { inject, injectable } from 'inversify';
import { EmailService } from '../../../domain/ports/services/EmailService.js';
import SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import CoreTypes from '../../di/types.js';
import { LoggerService } from '../../../../main.js';
import { ConfigService } from '@gaia-framework/config';

/**
 * Service for sending emails.
 * 
 * @class EmailService
 */
@injectable()
export class EmailServiceImpl implements EmailService {
  private readonly transporter;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    // False for TLS
    const secure = this.configService.getBoolean('email.secure') ?? (this.configService.getNumber('email.port') === 465);
    const transportOptions: SMTPTransport.Options = {
      host: this.configService.getString('email.host'),
      port: this.configService.getNumber('email.port') || 587,
      secure: secure, // true for 465, false for other ports, unless explicitly set
      auth: {
        user: this.configService.getString('email.user'),
        pass: this.configService.getString('email.password'),
      },
      tls: {
        rejectUnauthorized: this.configService.getString('nodeEnv') === 'production' || false, // Only reject unauthorized in production
      },
    };

    this.transporter = nodemailer.createTransport(transportOptions);
  }

  isDeliveryEnabled(): boolean {
    return this.configService.getBoolean('email.enabled');
  }

  async sendEmail(to: string, subject: string, html: string): Promise<void> {
    if (!this.configService.getBoolean("email.enabled")) {
      return;
    }

    this.loggerService.debug('Sending outbound email', { subject });

    try {
      await this.transporter.sendMail({
        from: `GAIA Framework ${this.configService.getString('email.user')}`,
        to,
        subject,
        html
      });
      this.loggerService.info('Outbound email sent', { subject });
    } catch (error) {
      this.loggerService.error('Outbound email delivery failed', {
        subject,
        failureCategory: error instanceof Error ? error.name : 'unknown',
      });
      throw error;
    }
  }

  async sendConfirmationEmail(email: string, token: string): Promise<void> {
    this.requireDelivery();
    const apiBaseUrl = withoutTrailingSlashes(this.configService.getString('apiBaseUrl'));
    const apiBasePath = apiPathPrefix(this.configService.getString('apiBasePath'));
    const url = `${apiBaseUrl}${apiBasePath}/auth/confirm?token=${token}`;
    const html = `Click <a href="${url}">here</a> to confirm your email.`;
    await this.sendEmail(email, 'Confirm your email', html);
  }

  async sendAccountEmailChangeConfirmationEmail(
    email: string,
    token: string,
    expiresAt: Date,
    name?: string,
  ): Promise<void> {
    this.requireDelivery();
    const frontendBaseUrl = this.configService.getString('frontendBaseUrl');
    const confirmationUrl = `${frontendBaseUrl}/confirm-account-email?token=${encodeURIComponent(token)}`;
    const appName = this.configService.getString('appName');
    const formattedExpiry = new Intl.DateTimeFormat(undefined, {
      year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).format(expiresAt);
    const html = `
      <p>Hi${name ? ` ${this.escapeHtmlText(name)}` : ''},</p>
      <p>A request was made to use this address as the canonical email for your ${appName} account.</p>
      <p><a href="${confirmationUrl}">Confirm this account email</a> before <strong>${formattedExpiry}</strong>.</p>
      <p>Your current account email remains unchanged until this link is confirmed.</p>
      <p>If you did not request this change, you can ignore this message.</p>
    `;
    await this.sendEmail(email, `Confirm your new ${appName} account email`, html);
  }

  async sendAccountEmailChangedEmail(
    email: string,
    details: { recipient: 'old' | 'new'; name?: string },
  ): Promise<void> {
    this.requireDelivery();
    const appName = this.configService.getString('appName');
    const intro = details.recipient === 'old'
      ? `The canonical email for your ${appName} account was changed. This address is no longer the account contact email.`
      : `This address is now the canonical email for your ${appName} account.`;
    const alert = details.recipient === 'old'
      ? 'If you did not authorize this change, begin account recovery immediately.'
      : 'If you did not authorize this change, review your account security and recovery settings immediately.';
    const html = this.renderSecurityEmail({
      name: details.name,
      appName,
      eyebrow: 'Account identity update',
      title: 'Account email changed',
      intro,
      closing: 'Other linked sign-in identities were not changed.',
      alert,
    });
    await this.sendEmail(email, `${appName} account email changed`, html);
  }

  async sendPasswordResetEmail(email: string, token: string): Promise<void> {
    this.requireDelivery();
    const frontendBaseUrl = this.configService.getString('frontendBaseUrl');
    const resetUrl = `${frontendBaseUrl}/reset-password?token=${token}`;
    const appName = this.configService.getString('appName');
    const html = `
      <p>You requested a password reset for your ${appName} account.</p>
      <p>Click <a href="${resetUrl}">here</a> to reset your password.</p>
      <p>If you did not request this, you can safely ignore this email.</p>
    `;
    await this.sendEmail(email, 'Password Reset Request', html);
  }

  async sendWelcomeEmail(email: string, name?: string): Promise<void> {
    const appName = this.configService.getString('appName');
    const html = `
      <p>Hi${name ? ` ${this.escapeHtmlText(name)}` : ''},</p>
      <p>Welcome to ${appName}!</p>
      <p>Your account is now active. You can start using the platform and access features right away.</p>
    `;
    await this.sendEmail(email, `Welcome to ${appName}!`, html);
  }

  async sendLinkedIdentityEmail(email: string, provider: string, name?: string): Promise<void> {
    const appName = this.configService.getString('appName');
    const providerLabel = this.getProviderLabel(provider);
    const html = `
      <p>Hi${name ? ` ${this.escapeHtmlText(name)}` : ''},</p>
      <p>Your ${providerLabel} account was successfully linked to your ${appName} account.</p>
      <p>If you made this change, no action is needed.</p>
      <p>If you did not authorize this, review your linked identities and account security settings immediately.</p>
    `;

    await this.sendEmail(email, `${providerLabel} account linked`, html);
  }

  async sendPasskeyEnrolledEmail(
    email: string,
    details: { name?: string; label: string; deviceType?: string; backedUp?: boolean },
  ): Promise<void> {
    const appName = this.configService.getString('appName');
    const descriptor = this.getPasskeyDescriptor(details.label, details.deviceType);
    const detailParagraphs = typeof details.backedUp === 'boolean'
      ? [`Backup status: <strong>${details.backedUp ? 'synced or backed up' : 'not reported as backed up'}</strong>.`]
      : [];
    const html = this.renderSecurityEmail({
      name: details.name,
      appName,
      eyebrow: 'Security update',
      title: 'Passkey added',
      intro: `${descriptor} was added to your ${appName} account.`,
      detailParagraphs,
      closing: 'If you made this change, no action is needed.',
      alert: 'If you did not add this passkey, remove it from your account security settings and review recent sign-in activity immediately.',
    });

    await this.sendEmail(email, `${details.label} added to your account`, html);
  }

  async sendPasskeyRevokedEmail(
    email: string,
    details: { name?: string; label: string; deviceType?: string },
  ): Promise<void> {
    const appName = this.configService.getString('appName');
    const descriptor = this.getPasskeyDescriptor(details.label, details.deviceType);
    const html = this.renderSecurityEmail({
      name: details.name,
      appName,
      eyebrow: 'Security update',
      title: 'Passkey removed',
      intro: `${descriptor} was removed from your ${appName} account.`,
      closing: 'If you made this change, no action is needed.',
      alert: 'If you did not remove this passkey, secure your account and review your credential settings immediately.',
    });

    await this.sendEmail(email, `${details.label} removed from your account`, html);
  }

  async sendTotpEnrolledEmail(
    email: string,
    details: { name?: string; recoveryCodeCount: number },
  ): Promise<void> {
    const appName = this.configService.getString('appName');
    const detailParagraphs = details.recoveryCodeCount > 0
      ? [`<strong>${details.recoveryCodeCount}</strong> recovery code${details.recoveryCodeCount === 1 ? '' : 's'} were generated for backup sign-in during setup.`]
      : [];
    const html = this.renderSecurityEmail({
      name: details.name,
      appName,
      eyebrow: 'Security update',
      title: 'Authenticator app enabled',
      intro: `Authenticator app verification was enabled for your ${appName} account.`,
      detailParagraphs,
      closing: 'If you made this change, no action is needed.',
      alert: 'If you did not enable authenticator app verification, disable it from your account security settings immediately.',
    });

    await this.sendEmail(email, 'Authenticator app enabled', html);
  }

  async sendTotpDisabledEmail(
    email: string,
    details: { name?: string; recoveryCodesRevoked?: boolean; challengesRevoked?: boolean },
  ): Promise<void> {
    const appName = this.configService.getString('appName');
    const revokedDetails = [
      details.recoveryCodesRevoked ? 'existing recovery codes were revoked' : null,
      details.challengesRevoked ? 'pending authenticator challenges were cancelled' : null,
    ].filter((entry): entry is string => !!entry);
    const detailParagraphs = revokedDetails.length > 0
      ? [`As part of this change, ${revokedDetails.join(' and ')}.`]
      : [];
    const html = this.renderSecurityEmail({
      name: details.name,
      appName,
      eyebrow: 'Security update',
      title: 'Authenticator app disabled',
      intro: `Authenticator app verification was disabled for your ${appName} account.`,
      detailParagraphs,
      closing: 'If you made this change, no action is needed.',
      alert: 'If you did not disable authenticator app verification, secure your account immediately and re-enable your preferred sign-in protections.',
    });

    await this.sendEmail(email, 'Authenticator app disabled', html);
  }

  async sendTotpRecoveryCodesRegeneratedEmail(
    email: string,
    details: { name?: string; recoveryCodeCount: number },
  ): Promise<void> {
    const appName = this.configService.getString('appName');
    const html = this.renderSecurityEmail({
      name: details.name,
      appName,
      eyebrow: 'Security update',
      title: 'Recovery codes regenerated',
      intro: `Authenticator recovery codes were regenerated for your ${appName} account.`,
      detailParagraphs: [
        `Your previous recovery codes were replaced with <strong>${details.recoveryCodeCount}</strong> new recovery code${details.recoveryCodeCount === 1 ? '' : 's'}.`,
      ],
      closing: 'Store the new recovery codes somewhere safe and update any offline copies you keep for emergencies.',
      alert: 'If you did not regenerate your recovery codes, secure your account immediately and review your recent credential activity.',
    });

    await this.sendEmail(email, 'Authenticator recovery codes regenerated', html);
  }

  async sendAccountDeletionScheduledEmail(email: string, token: string, scheduledFor: Date, name?: string): Promise<void> {
    this.requireDelivery();
    const frontendBaseUrl = this.configService.getString('frontendBaseUrl');
    const recoveryUrl = `${frontendBaseUrl}/recover-account?token=${token}`;
    const appName = this.configService.getString('appName');
    const formattedDate = new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(scheduledFor);

    const html = `
      <p>Hi${name ? ` ${this.escapeHtmlText(name)}` : ''},</p>
      <p>Your ${appName} account has been scheduled for deletion.</p>
      <p>You can recover it any time before <strong>${formattedDate}</strong>.</p>
      <p>Click <a href="${recoveryUrl}">here</a> to recover your account.</p>
      <p>If you requested this deletion, no action is needed.</p>
    `;

    await this.sendEmail(email, `${appName} account scheduled for deletion`, html);
  }

  async sendAccountRecoveredEmail(email: string, name?: string): Promise<void> {
    const appName = this.configService.getString('appName');
    const html = `
      <p>Hi${name ? ` ${this.escapeHtmlText(name)}` : ''},</p>
      <p>Your ${appName} account has been recovered successfully.</p>
      <p>You can sign in again and continue where you left off.</p>
    `;

    await this.sendEmail(email, `${appName} account recovered`, html);
  }

  async sendAccountAccessRecoveryRequestedEmail(
    email: string,
    token: string,
    details: { availableAt: Date; requiresAdminApproval: boolean; recoveryType: string; name?: string },
  ): Promise<void> {
    this.requireDelivery();
    const frontendBaseUrl = this.configService.getString('frontendBaseUrl');
    const recoveryUrl = `${frontendBaseUrl}/recover-account?mode=access&token=${token}`;
    const appName = this.configService.getString('appName');
    const formattedDate = new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(details.availableAt);

    const reviewCopy = details.requiresAdminApproval
      ? `<p>After you verify your email, this request will also require privileged approval before access can be restored.</p>`
      : `<p>After you verify your email, recovery can complete once the protection delay passes.</p>`;

    const html = `
      <p>Hi${details.name ? ` ${this.escapeHtmlText(details.name)}` : ''},</p>
      <p>A ${details.recoveryType.replaceAll("_", ' ')} access-recovery request was started for your ${appName} account.</p>
      <p>You can continue this recovery flow after <strong>${formattedDate}</strong>.</p>
      ${reviewCopy}
      <p>Open <a href="${recoveryUrl}">this secure recovery link</a> to verify the request, monitor its status, and complete the recovery when it becomes ready.</p>
      <p>If this was not you, do not continue the flow. You can ignore the email or open the link and cancel the request.</p>
    `;

    await this.sendEmail(email, `${appName} account access recovery requested`, html);
  }

  async sendAccountAccessRecoveryCompletedEmail(email: string, name?: string): Promise<void> {
    const appName = this.configService.getString('appName');
    const html = `
      <p>Hi${name ? ` ${this.escapeHtmlText(name)}` : ''},</p>
      <p>Your ${appName} account access recovery has completed successfully.</p>
      <p>Existing sessions and strong authenticators were revoked as part of the recovery. Sign in again with your current email and the new password you set during recovery.</p>
    `;

    await this.sendEmail(email, `${appName} account access recovered`, html);
  }

  async sendAccountAccessRecoveryDecisionEmail(
    email: string,
    details: { approved: boolean; token?: string; availableAt?: Date; recoveryType: string; name?: string; reason?: string | null },
  ): Promise<void> {
    if (details.approved && details.token) this.requireDelivery();
    const frontendBaseUrl = this.configService.getString('frontendBaseUrl');
    const appName = this.configService.getString('appName');
    const formattedDate = details.availableAt
      ? new Intl.DateTimeFormat(undefined, {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      }).format(details.availableAt)
      : null;
    const recoveryUrl = details.token
      ? `${frontendBaseUrl}/recover-account?mode=access&token=${details.token}`
      : null;

    const decisionCopy = details.approved
      ? `<p>Your ${details.recoveryType.replaceAll("_", ' ')} account-recovery request has been approved.${formattedDate ? ` Recovery is available after <strong>${formattedDate}</strong>.` : ''}</p>
         ${recoveryUrl ? `<p>Use <a href="${recoveryUrl}">this fresh recovery link</a> to continue the flow securely.</p>` : ''}`
      : `<p>Your ${details.recoveryType.replaceAll("_", ' ')} account-recovery request was rejected.${details.reason ? ` Reason: <strong>${details.reason}</strong>.` : ''}</p>`;

    const html = `
      <p>Hi${details.name ? ` ${this.escapeHtmlText(details.name)}` : ''},</p>
      ${decisionCopy}
    `;

    await this.sendEmail(email, `${appName} account access recovery ${details.approved ? 'approved' : 'rejected'}`, html);
  }

  async sendSuspiciousRecoveryAttemptEmail(
    email: string,
    details: { attemptCount: number; windowMinutes: number; name?: string; occurredAt?: Date }
  ): Promise<void> {
    const appName = this.configService.getString('appName');
    const occurredAt = new Intl.DateTimeFormat(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(details.occurredAt ?? new Date());

    const html = `
      <p>Hi${details.name ? ` ${this.escapeHtmlText(details.name)}` : ''},</p>
      <p>We detected repeated failed account recovery attempts for your ${appName} account.</p>
      <p><strong>${details.attemptCount}</strong> failed attempts were seen within the last <strong>${details.windowMinutes} minutes</strong>.</p>
      <p>Most recent attempt: <strong>${occurredAt}</strong>.</p>
      <p>If this was not you, review your account security immediately and keep the recovery email private.</p>
    `;

    await this.sendEmail(email, `${appName} suspicious recovery activity detected`, html);
  }

  private escapeHtmlText(value: string): string {
    const entities: Readonly<Record<string, string>> = {
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    };
    return value.replace(/[&<>"']/g, character => entities[character]);
  }

  private requireDelivery(): void {
    if (!this.isDeliveryEnabled()) {
      throw new Error('Outbound email delivery is disabled.');
    }
  }

  private getPasskeyDescriptor(label: string, deviceType?: string): string {
    if (label && label !== 'Passkey') {
      return `Passkey "${this.escapeHtmlText(label)}"`;
    }

    if (deviceType === 'multiDevice') {
      return 'A synced passkey';
    }

    if (deviceType === 'singleDevice') {
      return 'A device-bound passkey';
    }

    return 'A passkey';
  }

  private renderSecurityEmail(input: {
    name?: string;
    appName: string;
    eyebrow: string;
    title: string;
    intro: string;
    detailParagraphs?: string[];
    closing: string;
    alert: string;
  }): string {
    const details = (input.detailParagraphs ?? [])
      .map((paragraph) => `<p style="margin: 0 0 12px; color: #334155; font-size: 14px; line-height: 1.6;">${paragraph}</p>`)
      .join('');

    return `
      <div style="margin: 0; padding: 24px; background: #f8fafc; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a;">
        <div style="max-width: 560px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 16px; overflow: hidden; box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);">
          <div style="padding: 28px 32px 20px; background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); color: #f8fafc;">
            <p style="margin: 0 0 8px; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.72;">${input.eyebrow}</p>
            <h1 style="margin: 0; font-size: 24px; line-height: 1.25; font-weight: 700;">${input.title}</h1>
          </div>
          <div style="padding: 28px 32px 32px;">
            <p style="margin: 0 0 16px; color: #0f172a; font-size: 15px; line-height: 1.7;">Hi${input.name ? ` ${this.escapeHtmlText(input.name)}` : ''},</p>
            <p style="margin: 0 0 12px; color: #334155; font-size: 14px; line-height: 1.6;">${input.intro}</p>
            ${details}
            <p style="margin: 16px 0 0; color: #334155; font-size: 14px; line-height: 1.6;">${input.closing}</p>
            <div style="margin-top: 20px; padding: 16px 18px; border-radius: 12px; background: #fff7ed; border: 1px solid #fdba74;">
              <p style="margin: 0; color: #9a3412; font-size: 14px; line-height: 1.6;"><strong>Review this change</strong><br/>${input.alert}</p>
            </div>
            <p style="margin: 20px 0 0; color: #64748b; font-size: 12px; line-height: 1.6;">This message was sent by ${input.appName} because a sign-in credential or recovery factor on your account changed.</p>
          </div>
        </div>
      </div>
    `;
  }

  private getProviderLabel(provider: string): string {
    const normalizedProvider = provider.trim().toLowerCase();
    if (normalizedProvider === 'msentra') {
      return 'Microsoft';
    }

    if (normalizedProvider === 'discord') {
      return 'Discord';
    }

    if (normalizedProvider === 'apple') {
      return 'Apple';
    }

    return normalizedProvider.charAt(0).toUpperCase() + normalizedProvider.slice(1);
  }
}
