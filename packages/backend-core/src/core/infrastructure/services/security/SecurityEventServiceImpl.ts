import { inject, injectable } from 'inversify';
import { SecurityEvent, SecurityEventCountFilters } from '../../../domain/models/SecurityEvent.js';
import { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { SecurityEventRepository } from '../../../domain/ports/repositories/security/SecurityEventRepository.js';
import { SecurityEventService } from '../../../domain/ports/services/security/SecurityEventService.js';
import CoreTypes from '../../di/types.js';

@injectable()
export class SecurityEventServiceImpl implements SecurityEventService {
  constructor(
    @inject(CoreTypes.SecurityEventRepository) private readonly repository: SecurityEventRepository,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
  ) {}

  async record(event: Omit<SecurityEvent, 'id' | 'createdAt'>): Promise<SecurityEvent> {
    const created = await this.repository.create(event);
    this.recordMetrics(created);
    return created;
  }

  async countRecent(filters: SecurityEventCountFilters): Promise<number> {
    return this.repository.countRecent(filters);
  }

  private recordMetrics(event: SecurityEvent): void {
    const sharedAttributes = this.buildSharedAttributes(event);
    this.metricsService.incrementCounter('auth_security_events_total', 1, sharedAttributes);

    const factorAttributes = this.toFactorAttributes(event, sharedAttributes);
    if (factorAttributes) {
      this.metricsService.incrementCounter('auth_factor_events_total', 1, factorAttributes);
      if (factorAttributes.factor === 'backup_code' && factorAttributes.result === 'success') {
        this.metricsService.incrementCounter('auth_backup_code_usage_total', 1, {
          flow: factorAttributes.operation,
          role: factorAttributes.role,
          user_type: factorAttributes.user_type,
          primary_auth_method: factorAttributes.primary_auth_method,
        });
      }
    }

    const recoveryAttributes = this.toRecoveryAttributes(event, sharedAttributes);
    if (recoveryAttributes) {
      this.metricsService.incrementCounter('auth_recovery_events_total', 1, recoveryAttributes);
    }

    const adminActionAttributes = this.toAdminActionAttributes(event, sharedAttributes);
    if (adminActionAttributes) {
      this.metricsService.incrementCounter('auth_admin_actions_total', 1, adminActionAttributes);
    }
  }

  private buildSharedAttributes(event: SecurityEvent): Record<string, string | boolean> {
    return {
      event_type: event.eventType,
      outcome: event.outcome,
      severity: event.severity,
      flow: this.getMetadataString(event, 'flow'),
      method: this.getMetadataString(event, 'method'),
      action_type: this.getMetadataString(event, 'actionType') || this.getMetadataString(event, 'action'),
      recovery_type: this.getMetadataString(event, 'recoveryType'),
      primary_auth_method: this.getMetadataString(event, 'primaryAuthMethod'),
      role: this.getMetadataString(event, 'role'),
      user_type: this.getMetadataString(event, 'userType'),
      reason: this.getMetadataString(event, 'reason'),
      privileged: this.getMetadataBoolean(event, 'privileged'),
    };
  }

  private toFactorAttributes(
    event: SecurityEvent,
    sharedAttributes: Record<string, string | boolean>,
  ): Record<string, string | boolean> | null {
    switch (event.eventType) {
      case 'passkey_enrolled':
        return { ...sharedAttributes, factor: 'passkey', operation: 'enrollment', result: 'success' };
      case 'passkey_enrollment_failed':
        return { ...sharedAttributes, factor: 'passkey', operation: 'enrollment', result: 'failure' };
      case 'passkey_login_succeeded':
        return { ...sharedAttributes, factor: 'passkey', operation: 'login', result: 'success' };
      case 'passkey_login_failed':
        return { ...sharedAttributes, factor: 'passkey', operation: 'login', result: 'failure' };
      case 'passkey_step_up_succeeded':
        return { ...sharedAttributes, factor: 'passkey', operation: 'step_up', result: 'success' };
      case 'passkey_step_up_failed':
        return { ...sharedAttributes, factor: 'passkey', operation: 'step_up', result: 'failure' };
      case 'totp_enrolled':
        return { ...sharedAttributes, factor: 'totp', operation: 'enrollment', result: 'success' };
      case 'totp_disabled':
        return { ...sharedAttributes, factor: 'totp', operation: 'disable', result: 'success' };
      case 'totp_recovery_codes_regenerated':
        return { ...sharedAttributes, factor: 'backup_code', operation: 'regeneration', result: 'success' };
      case 'totp_login_succeeded':
      case 'totp_step_up_succeeded': {
        const operation = event.eventType === 'totp_login_succeeded' ? 'login' : 'step_up';
        const method = this.getMetadataString(event, 'method');
        return {
          ...sharedAttributes,
          factor: method === 'backup_code' ? 'backup_code' : 'totp',
          operation,
          result: 'success',
        };
      }
      case 'totp_verification_failed':
        return { ...sharedAttributes, factor: 'totp', operation: this.getMetadataString(event, 'flow'), result: 'failure' };
      case 'totp_verification_blocked':
        return { ...sharedAttributes, factor: 'totp', operation: this.getMetadataString(event, 'flow'), result: 'blocked' };
      default:
        return null;
    }
  }

  private toRecoveryAttributes(
    event: SecurityEvent,
    sharedAttributes: Record<string, string | boolean>,
  ): Record<string, string | boolean> | null {
    const mapped = this.mapRecoveryEvent(event.eventType);
    if (!mapped) {
      return null;
    }

    return {
      ...sharedAttributes,
      recovery_kind: mapped.recoveryKind,
      event: mapped.event,
      result: mapped.result,
    };
  }

  private toAdminActionAttributes(
    event: SecurityEvent,
    sharedAttributes: Record<string, string | boolean>,
  ): Record<string, string | boolean> | null {
    switch (event.eventType) {
      case 'account_access_recovery_admin_approved':
        return { ...sharedAttributes, action: 'account_access_recovery_approval', decision: 'approved' };
      case 'account_access_recovery_admin_rejected':
        return { ...sharedAttributes, action: 'account_access_recovery_approval', decision: 'rejected' };
      default:
        return null;
    }
  }

  private mapRecoveryEvent(eventType: string): { recoveryKind: string; event: string; result: string } | null {
    const deletionRecoveryEvents: Record<string, string> = {
      account_recovery_succeeded: 'completed',
      account_recovery_failed: 'failed',
      account_recovery_email_resent: 'email_resent',
      account_recovery_email_resend_suppressed: 'resend_suppressed',
      account_recovery_suspicious_alert_sent: 'suspicious_alert',
      account_recovery_rate_limited: 'rate_limited',
      account_recovery_issue_rate_limited: 'issue_rate_limited',
    };
    const accessRecoveryEvents: Record<string, string> = {
      account_access_recovery_requested: 'requested',
      account_access_recovery_request_suppressed: 'request_suppressed',
      account_access_recovery_email_verified: 'email_verified',
      account_access_recovery_completed: 'completed',
      account_access_recovery_canceled: 'canceled',
      account_access_recovery_admin_approved: 'admin_approved',
      account_access_recovery_admin_rejected: 'admin_rejected',
      account_access_recovery_failed: 'failed',
      account_access_recovery_suspicious_alert_sent: 'suspicious_alert',
      account_access_recovery_blocked_by_lock: 'blocked_by_lock',
      account_access_recovery_lock_expired: 'lock_expired',
      account_access_recovery_locked: 'locked',
      account_access_recovery_rate_limited: 'request_rate_limited',
      account_access_recovery_complete_rate_limited: 'complete_rate_limited',
    };

    if (deletionRecoveryEvents[eventType]) {
      return {
        recoveryKind: 'deletion_recovery',
        event: deletionRecoveryEvents[eventType],
        result: eventType.includes('failed') ? 'failure' : eventType.includes('suppressed') || eventType.includes('limited') ? 'blocked' : 'success',
      };
    }

    if (accessRecoveryEvents[eventType]) {
      return {
        recoveryKind: 'access_recovery',
        event: accessRecoveryEvents[eventType],
        result: eventType.includes('failed') ? 'failure' : eventType.includes('suppressed') || eventType.includes('limited') || eventType.includes('blocked') || eventType.endsWith('_locked') ? 'blocked' : 'success',
      };
    }

    return null;
  }

  private getMetadataString(event: SecurityEvent, key: string): string {
    const value = event.metadata?.[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    return 'unknown';
  }

  private getMetadataBoolean(event: SecurityEvent, key: string): boolean {
    return event.metadata?.[key] === true;
  }
}