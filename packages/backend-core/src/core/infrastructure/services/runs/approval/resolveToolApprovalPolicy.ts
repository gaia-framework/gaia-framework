import type { ConfigService } from '@gaia-framework/config';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';
import type { ToolApprovalPolicy } from '../../../../domain/services/runs/RunApprovalService.js';
import type { ToolRegistry } from '../../../ai/tools/registry/ToolRegistry.js';

export function toolApprovalsEnabled(config: ConfigService): boolean {
  return config.getOptional<boolean>('toolApprovals.enabled') ?? true;
}

export function configuredToolApprovalPolicy(
  config: ConfigService,
  toolName: string,
  declared: ToolApprovalPolicy | undefined,
): ToolApprovalPolicy | undefined {
  if (declared?.mandatory) return { ...declared, mode: 'always' };
  if (!toolApprovalsEnabled(config)) return undefined;

  return config.getOptional<ToolApprovalPolicy>(`toolApprovals.functions.${toolName}`) ?? declared;
}

export function resolveToolApprovalPolicy(
  config: ConfigService,
  registry: ToolRegistry,
  toolName: string,
  args?: unknown,
  scope?: ContextScope,
): ToolApprovalPolicy | undefined {
  const declared = registry.getApprovalPolicyForFunction(toolName);
  if (!declared?.mandatory && declared?.mandatoryWhen?.(args, scope)) {
    return { ...declared, mode: 'always', mandatory: true };
  }

  return configuredToolApprovalPolicy(config, toolName, declared);
}
