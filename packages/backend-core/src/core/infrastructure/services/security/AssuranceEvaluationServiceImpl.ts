import { inject, injectable } from 'inversify';
import {
  AssuranceAction,
  AssuranceContext,
  AssuranceEvaluationResult,
  AssuranceLevel,
  AssuranceMethod,
} from '../../../domain/models/Assurance.js';
import { MetricsService } from '../../../domain/ports/metrics/MetricsService.js';
import { AssuranceEvaluationService } from '../../../domain/ports/services/assurance/AssuranceEvaluationService.js';
import { AssurancePolicyService } from '../../../domain/ports/services/assurance/AssurancePolicyService.js';
import CoreTypes from '../../di/types.js';

const ASSURANCE_ORDER: Record<AssuranceLevel, number> = {
  baseline: 0,
  elevated: 1,
  phishing_resistant: 2,
};

const TOTP_ONLY_METHODS = new Set<AssuranceMethod>(['totp', 'backup_code', 'bearer', 'apiKey']);

@injectable()
export class AssuranceEvaluationServiceImpl implements AssuranceEvaluationService {
  constructor(
    @inject(CoreTypes.AssurancePolicyService) private readonly policyService: AssurancePolicyService,
    @inject(CoreTypes.MetricsService) private readonly metricsService: MetricsService,
  ) {}

  evaluate(action: AssuranceAction, context: AssuranceContext, purpose: 'enforce' | 'preview' = 'enforce'): AssuranceEvaluationResult {
    const result = this.evaluatePolicy(action, context);
    if (purpose === 'enforce') this.recordResult(action, context, result);
    return result;
  }

  private evaluatePolicy(action: AssuranceAction, context: AssuranceContext): AssuranceEvaluationResult {
    const requirement = this.policyService.getRequirement(action);
    const methods = this.getMethods(context);
    const apiKeyAuthentication = this.isApiKeyAuthentication(context, methods);

    if (
      action === 'admin_credential_management'
      && apiKeyAuthentication
    ) {
      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel: 'baseline',
        methods,
        reason: 'api_key_disallowed',
      };
    }

    if (!this.policyService.isEnabled()) {
      return {
        satisfied: true,
        enabled: false,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel: 'baseline',
        methods,
        reason: 'disabled',
      };
    }

    if (methods.length === 0) {
      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel: 'baseline',
        methods,
        reason: 'missing_auth',
      };
    }

    const apiKeyDenialReason = this.getApiKeyDenialReason(context, requirement, methods);
    if (apiKeyDenialReason) {
      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel: 'baseline',
        methods,
        reason: apiKeyDenialReason,
      };
    }

    const hasTotpEvidence = methods.includes('totp') || methods.includes('backup_code');
    const hasIndependentNonTotpProof = methods.some((method) => !TOTP_ONLY_METHODS.has(method));

    if (hasTotpEvidence && requirement.allowTotp === false && !hasIndependentNonTotpProof) {
      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel: 'baseline',
        methods,
        reason: 'totp_disallowed',
      };
    }

    const currentLevel = this.resolveCurrentLevel(context);
    if (ASSURANCE_ORDER[currentLevel] >= ASSURANCE_ORDER[requirement.requiredLevel]) {
      return {
        satisfied: true,
        enabled: true,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel,
        methods,
        reason: 'met',
      };
    }

    if (requirement.requiredLevel === 'elevated' && context.authType === 'bearer' && !this.isFreshEnough(context.authIssuedAt, requirement.maxAgeMinutes)) {
      return {
        satisfied: false,
        enabled: true,
        action,
        requiredLevel: requirement.requiredLevel,
        currentLevel,
        methods,
        reason: 'auth_too_old',
      };
    }

    return {
      satisfied: false,
      enabled: true,
      action,
      requiredLevel: requirement.requiredLevel,
      currentLevel,
      methods,
      reason: 'insufficient_level',
    };
  }

  private recordResult(
    action: AssuranceAction,
    context: AssuranceContext,
    result: AssuranceEvaluationResult,
  ): void {
    const attributes = {
      action,
      result: result.satisfied ? 'satisfied' : 'denied',
      reason: result.reason,
      required_level: result.requiredLevel,
      current_level: result.currentLevel,
      auth_type: context.authType ?? 'none',
      principal_class: context.principalClass ?? 'unknown',
      role: context.role ?? 'unknown',
      user_type: context.userType ?? 'unknown',
      enabled: result.enabled,
    };

    this.metricsService.incrementCounter('auth_assurance_evaluations_total', 1, attributes);
    if (!result.satisfied && result.enabled) {
      this.metricsService.incrementCounter('auth_assurance_denials_total', 1, attributes);
    }
  }

  private resolveCurrentLevel(context: AssuranceContext): AssuranceLevel {
    const explicitLevels = context.satisfiedLevels ?? [];
    const explicitLevel = explicitLevels.length > 0
      ? explicitLevels.reduce<AssuranceLevel>((highest, level) => (
        ASSURANCE_ORDER[level] > ASSURANCE_ORDER[highest] ? level : highest
      ), 'baseline')
      : undefined;

    const currentLevel = explicitLevel ?? context.sessionLevel ?? 'baseline';

    if (
      ASSURANCE_ORDER[currentLevel] < ASSURANCE_ORDER.elevated
      && context.authType === 'bearer'
      && this.isFreshEnough(context.authIssuedAt, this.policyService.getRecentAuthMaxAgeMinutes())
    ) {
      return 'elevated';
    }

    return currentLevel;
  }

  private getMethods(context: AssuranceContext): AssuranceMethod[] {
    const methods = new Set<AssuranceMethod>(context.satisfiedMethods ?? []);
    if (context.authType) {
      methods.add(context.authType);
    }
    return [...methods];
  }

  private isApiKeyAuthentication(context: AssuranceContext, methods: AssuranceMethod[]): boolean {
    return context.authType === 'apiKey' || methods.includes('apiKey');
  }

  private getApiKeyDenialReason(
    context: AssuranceContext,
    requirement: ReturnType<AssurancePolicyService['getRequirement']>,
    methods: AssuranceMethod[],
  ): 'api_key_disallowed' | 'principal_disallowed' | undefined {
    if (!this.isApiKeyAuthentication(context, methods)) return undefined;
    if (!requirement.allowApiKey) return 'api_key_disallowed';

    const allowedPrincipalClasses = requirement.apiKeyAllowedPrincipalClasses ?? [];
    const allowedRoles = requirement.apiKeyAllowedRoles ?? [];
    const principalClassAllowed = allowedPrincipalClasses.length === 0
      || (context.principalClass !== undefined && allowedPrincipalClasses.includes(context.principalClass));
    const roleAllowed = allowedRoles.length === 0
      || (typeof context.role === 'string' && allowedRoles.includes(context.role));
    return principalClassAllowed && roleAllowed ? undefined : 'principal_disallowed';
  }

  private isFreshEnough(issuedAt: Date | undefined, maxAgeMinutes: number | undefined): boolean {
    if (!issuedAt || !maxAgeMinutes || maxAgeMinutes <= 0) {
      return false;
    }

    return (Date.now() - issuedAt.getTime()) <= (maxAgeMinutes * 60 * 1000);
  }
}
