export const ASSURANCE_LEVELS = ['baseline', 'elevated', 'phishing_resistant'] as const;

export type AssuranceLevel = typeof ASSURANCE_LEVELS[number];

export type KnownAssuranceAction =
  | 'account_deletion'
  | 'account_email_change'
  | 'duplicate_resolution'
  | 'api_key_creation'
  | 'identity_linking'
  | 'password_change'
  | 'totp_disable'
  | 'totp_recovery_codes_regeneration'
  | 'admin_account_access_recovery_approval'
  | 'admin_role_change'
  | 'admin_credential_management'
  | 'admin_user_deletion'
  | 'admin_allowlist_write';

export type AssuranceAction = KnownAssuranceAction | (string & Record<never, never>);

export type AssuranceMethod =
  | 'apiKey'
  | 'bearer'
  | 'password'
  | 'federated'
  | 'passkey'
  | 'totp'
  | 'backup_code'
  | string;

export const ASSURANCE_PRINCIPAL_CLASSES = ['end_user', 'admin_user', 'service_account'] as const;

export type AssurancePrincipalClass = typeof ASSURANCE_PRINCIPAL_CLASSES[number];

export const deriveAssurancePrincipalClass = (input?: { role?: string; type?: string }): AssurancePrincipalClass | undefined => {
  if (!input) {
    return undefined;
  }

  if (input.type === 'service') {
    return 'service_account';
  }

  if (input.role === 'admin' || input.role === 'owner') {
    return 'admin_user';
  }

  if (input.role === 'user') {
    return 'end_user';
  }

  return undefined;
};

export interface AssuranceRequirement {
  action: AssuranceAction;
  requiredLevel: AssuranceLevel;
  allowApiKey: boolean;
  apiKeyAllowedPrincipalClasses?: AssurancePrincipalClass[];
  apiKeyAllowedRoles?: string[];
  allowTotp?: boolean;
  maxAgeMinutes?: number;
}

export interface AssuranceContext {
  userId?: string;
  principalClass?: AssurancePrincipalClass;
  role?: string;
  userType?: string;
  authType?: 'apiKey' | 'bearer';
  authIssuedAt?: Date;
  sessionLevel?: AssuranceLevel;
  satisfiedMethods?: AssuranceMethod[];
  satisfiedLevels?: AssuranceLevel[];
}

export interface AssuranceEvaluationResult {
  satisfied: boolean;
  enabled: boolean;
  action: AssuranceAction;
  requiredLevel: AssuranceLevel;
  currentLevel: AssuranceLevel;
  methods: AssuranceMethod[];
  reason: AssuranceEvaluationReason;
}

export type AssuranceEvaluationReason =
  | 'disabled'
  | 'met'
  | 'missing_auth'
  | 'api_key_disallowed'
  | 'principal_disallowed'
  | 'totp_disallowed'
  | 'auth_too_old'
  | 'insufficient_level';

export interface AssuranceChallengeDetails {
  action: AssuranceAction;
  requiredLevel: AssuranceLevel;
  currentLevel: AssuranceLevel;
  reason: AssuranceEvaluationReason;
  maxAgeMinutes: number;
}
