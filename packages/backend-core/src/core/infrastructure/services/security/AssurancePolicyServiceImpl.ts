import { inject, injectable } from 'inversify';
import { ConfigService } from '@gaia-framework/config';
import { AssuranceAction, AssuranceLevel, AssurancePrincipalClass, AssuranceRequirement } from '../../../domain/models/Assurance.js';
import { AssurancePolicyService } from '../../../domain/ports/services/assurance/AssurancePolicyService.js';
import CoreTypes from '../../di/types.js';

type ConfigActionKey = 'accountDeletion' | 'duplicateResolution' | 'apiKeyCreation' | 'identityLinking' | 'accountEmailChange' | 'passwordChange' | 'totpDisable' | 'totpRecoveryCodesRegeneration' | 'adminAccountAccessRecoveryApproval' | 'adminRoleChange' | 'adminCredentialManagement' | 'adminUserDeletion' | 'adminAllowlistWrite';

const ACTION_CONFIG_KEYS: Record<string, ConfigActionKey> = {
  account_deletion: 'accountDeletion',
  duplicate_resolution: 'duplicateResolution',
  api_key_creation: 'apiKeyCreation',
  identity_linking: 'identityLinking',
  account_email_change: 'accountEmailChange',
  password_change: 'passwordChange',
  totp_disable: 'totpDisable',
  totp_recovery_codes_regeneration: 'totpRecoveryCodesRegeneration',
  admin_account_access_recovery_approval: 'adminAccountAccessRecoveryApproval',
  admin_role_change: 'adminRoleChange',
  admin_credential_management: 'adminCredentialManagement',
  admin_user_deletion: 'adminUserDeletion',
  admin_allowlist_write: 'adminAllowlistWrite',
};

@injectable()
export class AssurancePolicyServiceImpl implements AssurancePolicyService {
  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
  ) {}

  isEnabled(): boolean {
    return this.configService.getOptionalBoolean('auth.assurance.enabled') ?? false;
  }

  getRecentAuthMaxAgeMinutes(): number {
    return this.configService.getOptionalNumber('auth.assurance.recentAuthMaxAgeMinutes') ?? 15;
  }

  getRequirement(action: AssuranceAction): AssuranceRequirement {
    const configKey = ACTION_CONFIG_KEYS[action];
    const defaultLevel: AssuranceLevel = (
      action === 'admin_account_access_recovery_approval'
      || action === 'admin_role_change'
      || action === 'admin_credential_management'
      || action === 'admin_user_deletion'
      || action === 'admin_allowlist_write'
    ) ? 'phishing_resistant' : 'elevated';
    const basePath = configKey ? `auth.assurance.actions.${configKey}` : undefined;
    const configuredLevel = basePath
      ? this.configService.getOptional<AssuranceLevel>(`${basePath}.requiredLevel`)
      : undefined;
    const configuredAllowApiKey = basePath
      ? this.configService.getOptionalBoolean(`${basePath}.allowApiKey`)
      : undefined;
    const configuredPrincipalClasses = basePath
      ? this.configService.getOptionalStringArray(`${basePath}.apiKeyAllowedPrincipalClasses`) as AssurancePrincipalClass[] | undefined
      : undefined;
    const configuredRoles = basePath
      ? this.configService.getOptionalStringArray(`${basePath}.apiKeyAllowedRoles`)
      : undefined;
    const configuredAllowTotp = basePath
      ? this.configService.getOptionalBoolean(`${basePath}.allowTotp`)
      : undefined;
    const credentialManagement = action === 'admin_credential_management';

    return {
      action,
      requiredLevel: configuredLevel ?? defaultLevel,
      allowApiKey: credentialManagement ? false : configuredAllowApiKey ?? false,
      apiKeyAllowedPrincipalClasses: credentialManagement ? [] : configuredPrincipalClasses ?? [],
      apiKeyAllowedRoles: credentialManagement ? [] : configuredRoles ?? [],
      allowTotp: configuredAllowTotp ?? false,
      maxAgeMinutes: this.getRecentAuthMaxAgeMinutes(),
    };
  }

  listProtectedActions(): AssuranceRequirement[] {
    return (Object.keys(ACTION_CONFIG_KEYS) as AssuranceAction[]).map(action => this.getRequirement(action));
  }
}
