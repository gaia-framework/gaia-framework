import { posix, win32 } from 'node:path';
import type { ConfigService } from '@gaia-framework/config';
import { z } from 'zod';
import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import { kubernetesSandboxConfigurationError } from '../shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';

const dnsLabel = z.string().min(1).max(63).regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
const resourceName = z.string().max(253).refine(value => value.split('.').every(part => dnsLabel.safeParse(part).success));
const certificateOrTokenFile = z.string().min(1).refine(value => posix.isAbsolute(value) || win32.isAbsolute(value));
const immutableImage = z.string().max(512).regex(/^[a-z0-9][a-z0-9.:_/-]*@sha256:[a-f0-9]{64}$/);
const labelName = /^[a-zA-Z0-9](?:[a-zA-Z0-9_.-]{0,61}[a-zA-Z0-9])?$/;
const admission = z.object({
  maxActive: z.number().int().min(0).max(4096).nullable().default(8),
  maxActivePerOwner: z.number().int().min(0).max(4096).nullable().default(2),
  maxQueued: z.number().int().min(0).max(4096).default(32),
  maxQueuedPerOwner: z.number().int().min(0).max(4096).default(8),
}).strict();
const labelKey = z.string().refine(value => {
  const parts = value.split('/');
  return parts.length === 1 ? labelName.test(value)
    : parts.length === 2 && resourceName.safeParse(parts[0]).success && labelName.test(parts[1]);
});

/** Pooled Computers always use durable Runs. Only API and Run worker hosts consume the continuation key. */
export function validatePooledRunConfiguration(config: ConfigService): void {
  const profiles = config.getOptional<Record<string, { provider: string; enabled?: boolean }>>('workspace-execution.profiles');
  if (!Object.values(profiles ?? {}).some(profile => profile.provider === 'kubernetes' && profile.enabled !== false)) return;

  const key = config.getOptionalString('toolApprovals.providerContinuationEncryptionKey');
  if (!key || !/^[a-fA-F0-9]{64}$/.test(key)) {
    throw new Error('Kubernetes workspaces require a stable 64-character hexadecimal toolApprovals.providerContinuationEncryptionKey for durable Runs.');
  }
}

export const WorkspaceKubernetesProfileSchema = z.object({
  apiServer: z.url().refine(value => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && value.replace(/\/$/, '') === url.origin;
  }, 'Use the HTTPS origin of the execution cluster').transform(value => new URL(value).origin),
  namespace: dnsLabel,
  caFile: certificateOrTokenFile,
  tokenFile: certificateOrTokenFile,
  storageClassName: resourceName,
  storageSizeGiB: z.coerce.number().int().min(1).max(16_384),
  accessMode: z.enum(['ReadWriteOnce', 'ReadWriteOncePod']),
  architecture: z.enum(['linux/amd64', 'linux/arm64']).default('linux/amd64'),
  supervisorImage: immutableImage,
  workloadImage: immutableImage,
  workloadSeccompProfile: z.string().max(253).regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.json$/),
  maxShellOutputBytes: z.number().int().min(1).max(1_048_576).optional(),
  cpuMillis: z.coerce.number().int().min(100).max(64_000),
  memoryBytes: z.coerce.number().int().min(134_217_728).max(274_877_906_944),
  admission: admission.prefault({}),
  runtimeClassName: resourceName.optional(),
  sandbox: z.object({
    supervisorPolicySha256: z.string(),
    workloadPolicySha256: z.string(),
    maxProcesses: z.number(),
  }).strict().optional(),
  nodeSelector: z.record(labelKey, z.string().refine(value => value === '' || labelName.test(value)))
    .transform(entries => Object.fromEntries(Object.keys(entries).sort(compareOrdinalStrings).map(key => [key, entries[key]]))).optional(),
  imagePullSecretName: resourceName.optional(),
  callbackCaConfigMap: resourceName.optional(),
}).strict().superRefine((profile, context) => {
  const sandboxError = kubernetesSandboxConfigurationError(profile);
  if (sandboxError) context.addIssue({ code: 'custom', path: ['sandbox'], message: sandboxError });
  const os = profile.nodeSelector?.['kubernetes.io/os'];
  const arch = profile.nodeSelector?.['kubernetes.io/arch'];
  if ((os !== undefined && os !== 'linux') || (arch !== undefined && 'linux/' + arch !== profile.architecture)) {
    context.addIssue({ code: 'custom', path: ['nodeSelector'], message: 'The node selector must match the configured Linux architecture' });
  }
});
